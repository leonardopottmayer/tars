namespace Pottmayer.Tars.Security.Totp.Abstractions;

/// <summary>Where the application keeps its users' TOTP secrets and recovery codes.</summary>
public interface ITotpCredentialStore
{
    Task<TotpCredential?> FindAsync(string userId, CancellationToken cancellationToken = default);

    /// <summary>Inserts or replaces the user's credential.</summary>
    Task SaveAsync(TotpCredential credential, CancellationToken cancellationToken = default);

    /// <summary>Removes the user's credential and recovery codes.</summary>
    Task DeleteAsync(string userId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Records <paramref name="step"/> as the user's last used step only when it is greater than the one recorded, in
    /// one atomic operation (<c>UPDATE ... WHERE last_used_step IS NULL OR last_used_step &lt; @step</c>); false when
    /// it is not, so a replayed code fails.
    /// </summary>
    Task<bool> TryRecordStepAsync(string userId, long step, CancellationToken cancellationToken = default);

    /// <summary>Replaces the user's recovery codes with these hashes.</summary>
    Task ReplaceRecoveryCodesAsync(string userId, IReadOnlyList<string> hashes, CancellationToken cancellationToken = default);

    /// <summary>Marks an unused recovery code as used, atomically; false when there is none with this hash.</summary>
    Task<bool> TryConsumeRecoveryCodeAsync(string userId, string hash, DateTimeOffset usedAt, CancellationToken cancellationToken = default);
}
