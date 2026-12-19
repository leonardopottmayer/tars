using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Options;
using Pottmayer.Tars.Security.Identity.Provider.Protocol;

namespace Pottmayer.Tars.Security.Identity.Provider.Interactions;

/// <summary>A new interaction and the page the browser goes to.</summary>
public sealed record StartedInteraction(ProviderInteraction Interaction, string RedirectTo);

/// <summary>
/// Login and consent, engine-neutral: the engine starts an interaction when a request needs the user, the
/// application's pages complete it through the interaction endpoints, and the engine picks the result up on resume.
/// Interactions live in the <see cref="IArtifactStore"/>.
/// </summary>
public sealed class InteractionService(
    IArtifactStore artifacts, IConsentStore consents, IClientDirectory clients,
    IOptionsMonitor<IdentityProviderOptions> options, TimeProvider time)
{
    /// <summary>The artifact kind interactions are stored under.</summary>
    public const string ArtifactKind = "interaction";

    /// <summary>The query parameter that carries the interaction's id.</summary>
    public const string Parameter = "interaction";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// Whether the user must see the consent screen: not for a first-party client, always for <c>prompt=consent</c>,
    /// otherwise when a scope was never granted to the client.
    /// </summary>
    public async Task<bool> NeedsConsentAsync(string subject, ProviderClient client, IReadOnlyCollection<string> scopes, bool forceConsent, CancellationToken cancellationToken = default)
    {
        if (client.FirstParty && client.Source == ProviderClientSource.Configured)
            return false;
        if (forceConsent)
            return true;
        var consent = await consents.FindAsync(subject, client.ClientId, cancellationToken);
        return scopes.Any(s => consent is null || !consent.Scopes.Contains(s));
    }

    /// <summary>A new browser key, for a browser that has none yet.</summary>
    public static string NewBrowserKey() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));

    /// <summary>
    /// Starts an interaction for a request that needs the user, bound to the browser holding <paramref name="browserKey"/>
    /// (one key per browser serves all its interactions). With <paramref name="subject"/> (a provider session already
    /// knows who it is) it starts at the consent screen.
    /// </summary>
    public async Task<StartedInteraction> StartAsync(
        string browserKey, ProviderClient client, IReadOnlyList<string> scopes, IReadOnlyList<string> resources, string resumeUrl, bool forceConsent,
        string? subject = null, DateTimeOffset? authTime = null, IReadOnlyList<string>? amr = null, string? userCode = null,
        CancellationToken cancellationToken = default)
    {
        var interaction = new ProviderInteraction
        {
            Id = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16)),
            Prompt = subject is null ? "login" : "consent",
            ClientId = client.ClientId,
            ClientName = client.ClientName,
            SkipConsent = client.FirstParty && client.Source == ProviderClientSource.Configured,
            Scopes = scopes,
            Resources = resources,
            ResumeUrl = resumeUrl,
            BrowserKeyHash = Hash(browserKey),
            ExpiresAt = time.GetUtcNow() + options.CurrentValue.Lifetimes.Interaction,
            ForceConsent = forceConsent,
            Subject = subject,
            AuthTime = authTime,
            Amr = amr ?? [],
            UserCode = userCode,
        };
        await SaveAsync(interaction, cancellationToken);
        return new StartedInteraction(interaction, PageUrl(interaction));
    }

    /// <summary>The interaction as the application's frontend reads it (the JSON of the spec).</summary>
    public async Task<Result<IReadOnlyDictionary<string, object?>>> DescribeAsync(string id, string? browserKey, CancellationToken cancellationToken = default)
    {
        var interaction = await FindAsync(id, browserKey, cancellationToken);
        if (interaction is null)
            return IdentityProviderErrors.InteractionNotFound;

        var client = await clients.FindAsync(interaction.ClientId, cancellationToken);
        var consent = interaction.Subject is null ? null : await consents.FindAsync(interaction.Subject, interaction.ClientId, cancellationToken);
        var catalog = options.CurrentValue.Scopes.ToDictionary(s => s.Name, s => s.Description);

        return Result<IReadOnlyDictionary<string, object?>>.Success(new Dictionary<string, object?>
        {
            ["id"] = interaction.Id,
            ["prompt"] = interaction.Prompt,
            ["client"] = new Dictionary<string, object?>
            {
                ["client_id"] = interaction.ClientId,
                ["client_name"] = client?.ClientName ?? interaction.ClientName,
                ["client_uri"] = client?.ClientUri,
                ["logo_uri"] = client?.LogoUri,
            },
            ["scopes"] = interaction.Scopes.Select(s => new Dictionary<string, string>
            {
                ["name"] = s,
                ["description"] = catalog.GetValueOrDefault(s) ?? StandardScopes.Descriptions.GetValueOrDefault(s) ?? s,
            }).ToList(),
            ["newScopes"] = interaction.Scopes.Where(s => interaction.ForceConsent || consent is null || !consent.Scopes.Contains(s)).ToList(),
            ["resources"] = interaction.Resources,
        });
    }

    /// <summary>Binds the signed-in user to the interaction. Answers where the browser goes next.</summary>
    public async Task<Result<string>> LoginAsync(string id, string? browserKey, string subject, DateTimeOffset authTime, IReadOnlyList<string> amr, CancellationToken cancellationToken = default)
    {
        var interaction = await FindAsync(id, browserKey, cancellationToken);
        if (interaction is null)
            return IdentityProviderErrors.InteractionNotFound;

        var needsConsent = false;
        if (!interaction.SkipConsent)
        {
            var client = await clients.FindAsync(interaction.ClientId, cancellationToken);
            if (client is null)
                return IdentityProviderErrors.InteractionNotFound;
            needsConsent = await NeedsConsentAsync(subject, client, interaction.Scopes, interaction.ForceConsent, cancellationToken);
        }
        interaction = interaction with
        {
            Subject = subject,
            AuthTime = authTime,
            Amr = amr,
            Prompt = needsConsent ? "consent" : interaction.Prompt,
            GrantedScopes = needsConsent ? null : interaction.Scopes,
        };
        await SaveAsync(interaction, cancellationToken);
        return Result<string>.Success(needsConsent ? PageUrl(interaction) : Resume(interaction));
    }

    /// <summary>Records the scopes the user granted, remembering them for the client.</summary>
    public async Task<Result<string>> ConsentAsync(string id, string? browserKey, IReadOnlyCollection<string> scopes, CancellationToken cancellationToken = default)
    {
        var interaction = await FindAsync(id, browserKey, cancellationToken);
        if (interaction is null)
            return IdentityProviderErrors.InteractionNotFound;
        if (interaction.Subject is null)
            return IdentityProviderErrors.LoginRequired;
        if (scopes.Any(s => !interaction.Scopes.Contains(s)))
            return IdentityProviderErrors.InvalidScopes;

        var previous = await consents.FindAsync(interaction.Subject, interaction.ClientId, cancellationToken);
        var granted = (previous?.Scopes ?? []).Union(scopes).ToList();
        await consents.SaveAsync(new ProviderConsent(interaction.Subject, interaction.ClientId, granted, time.GetUtcNow()), cancellationToken);

        interaction = interaction with { GrantedScopes = scopes.ToList() };
        await SaveAsync(interaction, cancellationToken);
        return Result<string>.Success(Resume(interaction));
    }

    /// <summary>The user refused.</summary>
    public async Task<Result<string>> AbortAsync(string id, string? browserKey, CancellationToken cancellationToken = default)
    {
        var interaction = await FindAsync(id, browserKey, cancellationToken);
        if (interaction is null)
            return IdentityProviderErrors.InteractionNotFound;
        interaction = interaction with { Aborted = true };
        await SaveAsync(interaction, cancellationToken);
        return Result<string>.Success(Resume(interaction));
    }

    /// <summary>
    /// For the engine on resume: the completed interaction, removed so it works once, or <c>null</c> when it is
    /// unknown, another browser's or not complete.
    /// </summary>
    public async Task<ProviderInteraction?> TakeCompletedAsync(string id, string? browserKey, CancellationToken cancellationToken = default)
    {
        var interaction = await FindAsync(id, browserKey, cancellationToken);
        if (interaction is null || !interaction.IsComplete)
            return null;
        await artifacts.DeleteAsync(interaction.Id, cancellationToken);
        return interaction;
    }

    private async Task<ProviderInteraction?> FindAsync(string id, string? browserKey, CancellationToken cancellationToken)
    {
        if (browserKey is null)
            return null;
        var artifact = await artifacts.FindAsync(id, cancellationToken);
        if (artifact is not { Kind: ArtifactKind, Payload: not null } || artifact.ExpiresAt <= time.GetUtcNow())
            return null;
        var interaction = JsonSerializer.Deserialize<ProviderInteraction>(artifact.Payload, Json)!;
        return CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(interaction.BrowserKeyHash), Encoding.ASCII.GetBytes(Hash(browserKey)))
            ? interaction
            : null;
    }

    private Task SaveAsync(ProviderInteraction interaction, CancellationToken cancellationToken)
        => artifacts.SaveAsync(new ProviderArtifact
        {
            Id = interaction.Id,
            Kind = ArtifactKind,
            ClientId = interaction.ClientId,
            Subject = interaction.Subject,
            Uid = interaction.Id,
            UserCode = interaction.UserCode,
            CreatedAt = time.GetUtcNow(),
            ExpiresAt = interaction.ExpiresAt,
            Payload = JsonSerializer.Serialize(interaction, Json),
        }, cancellationToken);

    private string PageUrl(ProviderInteraction interaction)
        => WithInteraction(interaction.Prompt == "login" ? options.CurrentValue.LoginUrl : options.CurrentValue.ConsentUrl, interaction.Id);

    private static string Resume(ProviderInteraction interaction) => WithInteraction(interaction.ResumeUrl, interaction.Id);

    private static string WithInteraction(string url, string id) => $"{url}{(url.Contains('?') ? '&' : '?')}{Parameter}={id}";

    private static string Hash(string value) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
}
