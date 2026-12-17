using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Security.DataProtection.Abstractions;
using Pottmayer.Tars.Security.Totp.Abstractions;
using Pottmayer.Tars.Security.Totp.Options;

namespace Pottmayer.Tars.Security.Totp;

/// <summary>
/// The rules of spec/totp.md that are not the engine's: the pending enrollment, the window of one step each way,
/// no replay, recovery codes, and the secret kept as protected data.
/// </summary>
public sealed class TotpService(
    ITotpEngine engine,
    ITotpCredentialStore credentials,
    ISecretProtector protector,
    IOptionsMonitor<TotpOptions> options,
    TimeProvider time) : ITotpService
{
    public async Task<Result<TotpEnrollment>> BeginEnrollmentAsync(string userId, string accountName, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(userId);
        ArgumentException.ThrowIfNullOrWhiteSpace(accountName);
        if (await credentials.FindAsync(userId, cancellationToken).ConfigureAwait(false) is { IsEnabled: true })
            return Result<TotpEnrollment>.Failure(TotpErrors.AlreadyEnabled);

        var secret = engine.GenerateSecret();
        var protectedSecret = protector.Protect(secret, TotpRules.ProtectionContext(userId));
        await credentials.SaveAsync(new TotpCredential(userId, protectedSecret, null, null), cancellationToken).ConfigureAwait(false);
        return Result<TotpEnrollment>.Success(new TotpEnrollment(secret, TotpRules.EnrollmentUri(secret, options.CurrentValue.Issuer, accountName)));
    }

    public async Task<Result<IReadOnlyList<string>>> ConfirmEnrollmentAsync(string userId, string code, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(userId);
        if (await credentials.FindAsync(userId, cancellationToken).ConfigureAwait(false) is not { IsEnabled: false } pending)
            return Result<IReadOnlyList<string>>.Failure(TotpErrors.NotEnabled);
        if (!await AcceptTotpAsync(pending, code, cancellationToken).ConfigureAwait(false))
            return Result<IReadOnlyList<string>>.Failure(TotpErrors.InvalidCode);

        var confirmed = await credentials.FindAsync(userId, cancellationToken).ConfigureAwait(false) ?? pending;
        await credentials.SaveAsync(confirmed with { ConfirmedAt = time.GetUtcNow() }, cancellationToken).ConfigureAwait(false);
        return Result<IReadOnlyList<string>>.Success(await IssueRecoveryCodesAsync(userId, cancellationToken).ConfigureAwait(false));
    }

    public async Task<Result<TotpVerification>> VerifyAsync(string userId, string code, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(userId);
        if (await credentials.FindAsync(userId, cancellationToken).ConfigureAwait(false) is not { IsEnabled: true } credential)
            return Result<TotpVerification>.Failure(TotpErrors.NotEnabled);

        var normalized = TotpRules.NormalizeCode(code ?? string.Empty);
        if (TotpRules.IsTotpShaped(normalized))
            return await AcceptTotpAsync(credential, normalized, cancellationToken).ConfigureAwait(false)
                ? Result<TotpVerification>.Success(new TotpVerification(TotpMethod.Totp))
                : Result<TotpVerification>.Failure(TotpErrors.InvalidCode);

        return normalized.Length > 0
            && await credentials.TryConsumeRecoveryCodeAsync(userId, TotpRules.HashRecoveryCode(normalized), time.GetUtcNow(), cancellationToken).ConfigureAwait(false)
            ? Result<TotpVerification>.Success(new TotpVerification(TotpMethod.RecoveryCode))
            : Result<TotpVerification>.Failure(TotpErrors.InvalidCode);
    }

    public async Task<Result<IReadOnlyList<string>>> RegenerateRecoveryCodesAsync(string userId, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(userId);
        return await IsEnabledAsync(userId, cancellationToken).ConfigureAwait(false)
            ? Result<IReadOnlyList<string>>.Success(await IssueRecoveryCodesAsync(userId, cancellationToken).ConfigureAwait(false))
            : Result<IReadOnlyList<string>>.Failure(TotpErrors.NotEnabled);
    }

    public async Task<bool> IsEnabledAsync(string userId, CancellationToken cancellationToken = default)
        => await credentials.FindAsync(userId, cancellationToken).ConfigureAwait(false) is { IsEnabled: true };

    public Task DisableAsync(string userId, CancellationToken cancellationToken = default)
        => credentials.DeleteAsync(userId, cancellationToken);

    // The code of the current step or one step either way, then the step recorded atomically: a replay fails there.
    private async Task<bool> AcceptTotpAsync(TotpCredential credential, string code, CancellationToken cancellationToken)
    {
        var normalized = TotpRules.NormalizeCode(code ?? string.Empty);
        if (!TotpRules.IsTotpShaped(normalized))
            return false;

        var secret = protector.Unprotect(credential.ProtectedSecret, TotpRules.ProtectionContext(credential.UserId));
        var now = TotpRules.StepAt(time.GetUtcNow());
        var given = Encoding.ASCII.GetBytes(normalized);
        long? matched = null;
        for (var step = now - 1; step <= now + 1; step++)
            if (CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(engine.ComputeCode(secret, step)), given))
                matched = step;

        return matched is { } s
            && (credential.LastUsedStep is null || s > credential.LastUsedStep)
            && await credentials.TryRecordStepAsync(credential.UserId, s, cancellationToken).ConfigureAwait(false);
    }

    private async Task<IReadOnlyList<string>> IssueRecoveryCodesAsync(string userId, CancellationToken cancellationToken)
    {
        var codes = Enumerable.Range(0, options.CurrentValue.RecoveryCodeCount).Select(_ => TotpRules.NewRecoveryCode()).ToList();
        await credentials.ReplaceRecoveryCodesAsync(userId, codes.Select(TotpRules.HashRecoveryCode).ToList(), cancellationToken).ConfigureAwait(false);
        return codes;
    }
}
