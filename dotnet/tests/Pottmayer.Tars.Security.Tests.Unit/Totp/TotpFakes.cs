using Microsoft.Extensions.Options;
using Moq;
using Pottmayer.Tars.Security.DataProtection.Abstractions;
using Pottmayer.Tars.Security.Totp;
using Pottmayer.Tars.Security.Totp.Abstractions;
using Pottmayer.Tars.Security.Totp.Options;
using Pottmayer.Tars.Security.Totp.OtpNet;

namespace Pottmayer.Tars.Security.Tests.Unit.Totp;

/// <summary>A store that keeps the atomic rules (step, recovery codes) as a database would.</summary>
internal sealed class MemoryTotpStore : ITotpCredentialStore
{
    public readonly Dictionary<string, TotpCredential> Credentials = [];
    public readonly Dictionary<string, Dictionary<string, DateTimeOffset?>> Codes = [];

    public Task<TotpCredential?> FindAsync(string userId, CancellationToken cancellationToken = default)
        => Task.FromResult(Credentials.GetValueOrDefault(userId));

    public Task SaveAsync(TotpCredential credential, CancellationToken cancellationToken = default)
    {
        Credentials[credential.UserId] = credential;
        return Task.CompletedTask;
    }

    public Task DeleteAsync(string userId, CancellationToken cancellationToken = default)
    {
        Credentials.Remove(userId);
        Codes.Remove(userId);
        return Task.CompletedTask;
    }

    public Task<bool> TryRecordStepAsync(string userId, long step, CancellationToken cancellationToken = default)
    {
        if (!Credentials.TryGetValue(userId, out var c) || c.LastUsedStep >= step)
            return Task.FromResult(false);
        Credentials[userId] = c with { LastUsedStep = step };
        return Task.FromResult(true);
    }

    public Task ReplaceRecoveryCodesAsync(string userId, IReadOnlyList<string> hashes, CancellationToken cancellationToken = default)
    {
        Codes[userId] = hashes.ToDictionary(h => h, _ => (DateTimeOffset?)null);
        return Task.CompletedTask;
    }

    public Task<bool> TryConsumeRecoveryCodeAsync(string userId, string hash, DateTimeOffset usedAt, CancellationToken cancellationToken = default)
    {
        if (!Codes.TryGetValue(userId, out var codes) || !codes.TryGetValue(hash, out var used) || used is not null)
            return Task.FromResult(false);
        codes[hash] = usedAt;
        return Task.FromResult(true);
    }
}

/// <summary>Marks a value with its context, and refuses another context, as the real protector does.</summary>
internal sealed class ContextProtector : ISecretProtector
{
    public string Protect(string plaintext) => Protect(plaintext, "");
    public string Unprotect(string ciphertext) => Unprotect(ciphertext, "");
    public string Protect(string plaintext, string context) => $"{context}|{plaintext}";
    public string Unprotect(string ciphertext, string context)
        => ciphertext.StartsWith(context + "|", StringComparison.Ordinal) ? ciphertext[(context.Length + 1)..] : throw new SecretProtectionException("wrong context");
}

internal sealed class FixedTime(DateTimeOffset now) : TimeProvider
{
    public DateTimeOffset Now { get; set; } = now;
    public override DateTimeOffset GetUtcNow() => Now;
}

internal static class Totps
{
    public static (TotpService Service, MemoryTotpStore Store, FixedTime Time) Create(DateTimeOffset now, ITotpEngine? engine = null)
    {
        var store = new MemoryTotpStore();
        var time = new FixedTime(now);
        var options = Mock.Of<IOptionsMonitor<TotpOptions>>(o => o.CurrentValue == new TotpOptions { Issuer = "Tars", RecoveryCodeCount = 10 });
        return (new TotpService(engine ?? new OtpNetTotpEngine(), store, new ContextProtector(), options, time), store, time);
    }
}
