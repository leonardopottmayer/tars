using Pottmayer.Tars.Security.Passkeys.Abstractions;

namespace Pottmayer.Tars.Security.Tests.Unit.Passkeys;

/// <summary>A credential store in a list, as an application's table would be.</summary>
internal sealed class ListPasskeyCredentialStore : IPasskeyCredentialStore
{
    public List<StoredPasskey> Passkeys { get; } = [];

    public Task<StoredPasskey?> FindAsync(byte[] credentialId, CancellationToken cancellationToken = default)
        => Task.FromResult(Passkeys.FirstOrDefault(p => p.CredentialId.AsSpan().SequenceEqual(credentialId)));

    public Task<IReadOnlyList<StoredPasskey>> ListAsync(byte[] userHandle, CancellationToken cancellationToken = default)
        => Task.FromResult<IReadOnlyList<StoredPasskey>>(Passkeys.Where(p => p.UserHandle.AsSpan().SequenceEqual(userHandle)).ToList());

    public Task AddAsync(StoredPasskey passkey, CancellationToken cancellationToken = default)
    {
        Passkeys.Add(passkey);
        return Task.CompletedTask;
    }

    public Task RecordUseAsync(byte[] credentialId, uint signCount, bool backedUp, DateTimeOffset usedAt, CancellationToken cancellationToken = default)
    {
        var i = Passkeys.FindIndex(p => p.CredentialId.AsSpan().SequenceEqual(credentialId));
        Passkeys[i] = Passkeys[i] with { SignCount = signCount, BackedUp = backedUp, LastUsedAt = usedAt };
        return Task.CompletedTask;
    }
}

/// <summary>A clock the test moves.</summary>
internal sealed class StepClock : TimeProvider
{
    public DateTimeOffset Now { get; set; } = new(2026, 12, 15, 12, 0, 0, TimeSpan.Zero);
    public override DateTimeOffset GetUtcNow() => Now;
}
