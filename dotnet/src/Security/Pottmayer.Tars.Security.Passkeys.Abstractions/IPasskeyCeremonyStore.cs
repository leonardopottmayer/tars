namespace Pottmayer.Tars.Security.Passkeys.Abstractions;

/// <summary>Keeps an open ceremony between its two round trips.</summary>
public interface IPasskeyCeremonyStore
{
    Task StoreAsync(string ceremonyId, PasskeyChallenge challenge, DateTimeOffset expiresAt, CancellationToken cancellationToken = default);

    /// <summary>Removes and returns the ceremony; <c>null</c> when it is unknown, already used or expired.</summary>
    Task<PasskeyChallenge?> ConsumeAsync(string ceremonyId, CancellationToken cancellationToken = default);
}
