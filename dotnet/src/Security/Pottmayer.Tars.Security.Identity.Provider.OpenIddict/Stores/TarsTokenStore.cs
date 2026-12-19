using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using System.Text.Json;
using OpenIddict.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Stores;

/// <summary>
/// OpenIddict's tokens (codes, refresh tokens, device and user codes), kept in the tars <see cref="IArtifactStore"/>.
/// Redeeming one goes through <see cref="IArtifactStore.TryConsumeAsync"/>, so two requests can never both redeem it.
/// </summary>
public sealed class TarsTokenStore(IArtifactStore artifacts) : IOpenIddictTokenStore<TarsToken>
{
    public ValueTask<TarsToken> InstantiateAsync(CancellationToken cancellationToken) => new(new TarsToken());

    public async ValueTask CreateAsync(TarsToken token, CancellationToken cancellationToken)
    {
        await artifacts.SaveAsync(token.ToArtifact(), cancellationToken);
        token.LoadedStatus = token.Status;
    }

    public async ValueTask UpdateAsync(TarsToken token, CancellationToken cancellationToken)
    {
        if (token.LoadedStatus == ArtifactStatuses.Valid && token.Status == ArtifactStatuses.Redeemed
            && !await artifacts.TryConsumeAsync(token.Id, token.RedemptionDate ?? DateTimeOffset.UtcNow, cancellationToken))
            throw new OpenIddictExceptions.ConcurrencyException("The token was already redeemed.");
        await artifacts.SaveAsync(token.ToArtifact(), cancellationToken);
        token.LoadedStatus = token.Status;
    }

    public ValueTask DeleteAsync(TarsToken token, CancellationToken cancellationToken) => new(artifacts.DeleteAsync(token.Id, cancellationToken));

    public async ValueTask<TarsToken?> FindByIdAsync(string identifier, CancellationToken cancellationToken)
        => await artifacts.FindAsync(identifier, cancellationToken) is { Kind: not TarsAuthorization.Kind } a ? TarsToken.FromArtifact(a) : null;

    public async ValueTask<TarsToken?> FindByReferenceIdAsync(string identifier, CancellationToken cancellationToken)
        => await artifacts.FindByReferenceAsync(identifier, cancellationToken) is { } a ? TarsToken.FromArtifact(a) : null;

    public async IAsyncEnumerable<TarsToken> FindAsync(string? subject, string? client, string? status, string? type, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        foreach (var a in await artifacts.ListAsync(type, subject, client, cancellationToken: cancellationToken))
            if (a.Kind != TarsAuthorization.Kind && (status is null || a.Status == status))
                yield return TarsToken.FromArtifact(a);
    }

    public async IAsyncEnumerable<TarsToken> FindByAuthorizationIdAsync(string identifier, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        foreach (var a in await artifacts.ListAsync(grantId: identifier, cancellationToken: cancellationToken))
            if (a.Kind != TarsAuthorization.Kind)
                yield return TarsToken.FromArtifact(a);
    }

    public IAsyncEnumerable<TarsToken> FindByApplicationIdAsync(string identifier, CancellationToken cancellationToken)
        => FindAsync(null, identifier, null, null, cancellationToken);

    public IAsyncEnumerable<TarsToken> FindBySubjectAsync(string subject, CancellationToken cancellationToken)
        => FindAsync(subject, null, null, null, cancellationToken);

    public ValueTask<string?> GetIdAsync(TarsToken token, CancellationToken cancellationToken) => new(token.Id);
    public ValueTask<string?> GetApplicationIdAsync(TarsToken token, CancellationToken cancellationToken) => new(token.ApplicationId);
    public ValueTask<string?> GetAuthorizationIdAsync(TarsToken token, CancellationToken cancellationToken) => new(token.AuthorizationId);
    public ValueTask<DateTimeOffset?> GetCreationDateAsync(TarsToken token, CancellationToken cancellationToken) => new(token.CreationDate);
    public ValueTask<DateTimeOffset?> GetExpirationDateAsync(TarsToken token, CancellationToken cancellationToken) => new(token.ExpirationDate);
    public ValueTask<string?> GetPayloadAsync(TarsToken token, CancellationToken cancellationToken) => new(token.Payload);
    public ValueTask<ImmutableDictionary<string, JsonElement>> GetPropertiesAsync(TarsToken token, CancellationToken cancellationToken) => new(token.Properties);
    public ValueTask<DateTimeOffset?> GetRedemptionDateAsync(TarsToken token, CancellationToken cancellationToken) => new(token.RedemptionDate);
    public ValueTask<string?> GetReferenceIdAsync(TarsToken token, CancellationToken cancellationToken) => new(token.ReferenceId);
    public ValueTask<string?> GetStatusAsync(TarsToken token, CancellationToken cancellationToken) => new(token.Status);
    public ValueTask<string?> GetSubjectAsync(TarsToken token, CancellationToken cancellationToken) => new(token.Subject);
    public ValueTask<string?> GetTypeAsync(TarsToken token, CancellationToken cancellationToken) => new(token.Type);

    public ValueTask SetApplicationIdAsync(TarsToken token, string? identifier, CancellationToken cancellationToken) { token.ApplicationId = identifier; return default; }
    public ValueTask SetAuthorizationIdAsync(TarsToken token, string? identifier, CancellationToken cancellationToken) { token.AuthorizationId = identifier; return default; }
    public ValueTask SetCreationDateAsync(TarsToken token, DateTimeOffset? date, CancellationToken cancellationToken) { token.CreationDate = date; return default; }
    public ValueTask SetExpirationDateAsync(TarsToken token, DateTimeOffset? date, CancellationToken cancellationToken) { token.ExpirationDate = date; return default; }
    public ValueTask SetPayloadAsync(TarsToken token, string? payload, CancellationToken cancellationToken) { token.Payload = payload; return default; }
    public ValueTask SetPropertiesAsync(TarsToken token, ImmutableDictionary<string, JsonElement> properties, CancellationToken cancellationToken) { token.Properties = properties; return default; }
    public ValueTask SetRedemptionDateAsync(TarsToken token, DateTimeOffset? date, CancellationToken cancellationToken) { token.RedemptionDate = date; return default; }
    public ValueTask SetReferenceIdAsync(TarsToken token, string? identifier, CancellationToken cancellationToken) { token.ReferenceId = identifier; return default; }
    public ValueTask SetStatusAsync(TarsToken token, string? status, CancellationToken cancellationToken) { token.Status = status; return default; }
    public ValueTask SetSubjectAsync(TarsToken token, string? subject, CancellationToken cancellationToken) { token.Subject = subject; return default; }
    public ValueTask SetTypeAsync(TarsToken token, string? type, CancellationToken cancellationToken) { token.Type = type; return default; }

    public async ValueTask<long> RevokeAsync(string? subject, string? client, string? status, string? type, CancellationToken cancellationToken)
    {
        long count = 0;
        await foreach (var token in FindAsync(subject, client, status, type, cancellationToken))
        {
            if (token.Status == ArtifactStatuses.Revoked)
                continue;
            token.Status = ArtifactStatuses.Revoked;
            await artifacts.SaveAsync(token.ToArtifact(), cancellationToken);
            count++;
        }
        return count;
    }

    public async ValueTask<long> RevokeByAuthorizationIdAsync(string identifier, CancellationToken cancellationToken)
        => await artifacts.RevokeGrantAsync(identifier, cancellationToken);

    public ValueTask<long> RevokeByApplicationIdAsync(string identifier, CancellationToken cancellationToken)
        => RevokeAsync(null, identifier, null, null, cancellationToken);

    public ValueTask<long> RevokeBySubjectAsync(string subject, CancellationToken cancellationToken)
        => RevokeAsync(subject, null, null, null, cancellationToken);

    public async ValueTask<long> PruneAsync(DateTimeOffset threshold, CancellationToken cancellationToken)
        => await artifacts.PruneAsync(threshold, cancellationToken);

    public ValueTask<long> CountAsync(CancellationToken cancellationToken) => throw NoQueries();
    public ValueTask<long> CountAsync<TResult>(Func<IQueryable<TarsToken>, IQueryable<TResult>> query, CancellationToken cancellationToken) => throw NoQueries();
    public ValueTask<TResult?> GetAsync<TState, TResult>(Func<IQueryable<TarsToken>, TState, IQueryable<TResult>> query, TState state, CancellationToken cancellationToken) => throw NoQueries();
    public IAsyncEnumerable<TarsToken> ListAsync(int? count, int? offset, CancellationToken cancellationToken) => throw NoQueries();
    public IAsyncEnumerable<TResult> ListAsync<TState, TResult>(Func<IQueryable<TarsToken>, TState, IQueryable<TResult>> query, TState state, CancellationToken cancellationToken) => throw NoQueries();

    private static NotSupportedException NoQueries() => new("Use the tars IArtifactStore to query tokens.");
}
