namespace Pottmayer.Tars.Security.Passkeys.Abstractions;

/// <summary>Where the application keeps its users' passkeys.</summary>
public interface IPasskeyCredentialStore
{
    Task<StoredPasskey?> FindAsync(byte[] credentialId, CancellationToken cancellationToken = default);

    Task<IReadOnlyList<StoredPasskey>> ListAsync(byte[] userHandle, CancellationToken cancellationToken = default);

    Task AddAsync(StoredPasskey passkey, CancellationToken cancellationToken = default);

    Task RecordUseAsync(byte[] credentialId, uint signCount, bool backedUp, DateTimeOffset usedAt, CancellationToken cancellationToken = default);
}
