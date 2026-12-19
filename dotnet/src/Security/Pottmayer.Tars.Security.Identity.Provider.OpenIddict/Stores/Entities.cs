using System.Collections.Immutable;
using System.Text.Json;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Stores;

/// <summary>An OpenIddict authorization (the grant that links a flow's tokens), kept as a <c>grant</c> artifact.</summary>
public sealed class TarsAuthorization
{
    public const string Kind = "grant";

    public string Id { get; set; } = Convert.ToHexStringLower(System.Security.Cryptography.RandomNumberGenerator.GetBytes(16));
    public string? ApplicationId { get; set; }
    public string? Subject { get; set; }
    public string? Status { get; set; }
    public string? Type { get; set; }
    public ImmutableArray<string> Scopes { get; set; } = [];
    public DateTimeOffset? CreationDate { get; set; }
    public ImmutableDictionary<string, JsonElement> Properties { get; set; } = ImmutableDictionary<string, JsonElement>.Empty;

    internal ProviderArtifact ToArtifact() => new()
    {
        Id = Id,
        Kind = Kind,
        ClientId = ApplicationId,
        Subject = Subject,
        Status = Status ?? ArtifactStatuses.Valid,
        CreatedAt = CreationDate ?? DateTimeOffset.UtcNow,
        Payload = JsonSerializer.Serialize(new Data(Type, Scopes, Properties)),
    };

    internal static TarsAuthorization FromArtifact(ProviderArtifact a)
    {
        var data = a.Payload is null ? null : JsonSerializer.Deserialize<Data>(a.Payload);
        return new TarsAuthorization
        {
            Id = a.Id,
            ApplicationId = a.ClientId,
            Subject = a.Subject,
            Status = a.Status,
            Type = data?.Type,
            Scopes = data?.Scopes ?? [],
            CreationDate = a.CreatedAt,
            Properties = data?.Properties ?? ImmutableDictionary<string, JsonElement>.Empty,
        };
    }

    private sealed record Data(string? Type, ImmutableArray<string> Scopes, ImmutableDictionary<string, JsonElement> Properties);
}

/// <summary>An OpenIddict token (code, refresh token, device code, …), kept as an artifact whose kind is the token type.</summary>
public sealed class TarsToken
{
    public string Id { get; set; } = Convert.ToHexStringLower(System.Security.Cryptography.RandomNumberGenerator.GetBytes(16));
    public string? ApplicationId { get; set; }
    public string? AuthorizationId { get; set; }
    public string? Subject { get; set; }
    public string? Status { get; set; }
    public string? Type { get; set; }
    public DateTimeOffset? CreationDate { get; set; }
    public DateTimeOffset? ExpirationDate { get; set; }
    public DateTimeOffset? RedemptionDate { get; set; }
    public string? ReferenceId { get; set; }
    public string? Payload { get; set; }
    public ImmutableDictionary<string, JsonElement> Properties { get; set; } = ImmutableDictionary<string, JsonElement>.Empty;

    /// <summary>The status when the token was read, so a valid-to-redeemed change is made atomically.</summary>
    internal string? LoadedStatus { get; set; }

    internal ProviderArtifact ToArtifact() => new()
    {
        Id = Id,
        Kind = Type ?? "token",
        GrantId = AuthorizationId,
        ClientId = ApplicationId,
        Subject = Subject,
        Status = Status ?? ArtifactStatuses.Valid,
        ReferenceId = ReferenceId,
        CreatedAt = CreationDate ?? DateTimeOffset.UtcNow,
        ExpiresAt = ExpirationDate,
        ConsumedAt = RedemptionDate,
        Payload = JsonSerializer.Serialize(new Data(Payload, Properties)),
    };

    internal static TarsToken FromArtifact(ProviderArtifact a)
    {
        var data = a.Payload is null ? null : JsonSerializer.Deserialize<Data>(a.Payload);
        return new TarsToken
        {
            Id = a.Id,
            ApplicationId = a.ClientId,
            AuthorizationId = a.GrantId,
            Subject = a.Subject,
            Status = a.Status,
            LoadedStatus = a.Status,
            Type = a.Kind,
            CreationDate = a.CreatedAt,
            ExpirationDate = a.ExpiresAt,
            RedemptionDate = a.ConsumedAt,
            ReferenceId = a.ReferenceId,
            Payload = data?.Payload,
            Properties = data?.Properties ?? ImmutableDictionary<string, JsonElement>.Empty,
        };
    }

    private sealed record Data(string? Payload, ImmutableDictionary<string, JsonElement> Properties);
}

/// <summary>A scope of the catalog (read-only: scopes are configuration).</summary>
public sealed record TarsScope(string Name, string? Description, ImmutableArray<string> Resources);
