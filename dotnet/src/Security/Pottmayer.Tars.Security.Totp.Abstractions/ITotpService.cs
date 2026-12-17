using Pottmayer.Tars.Core.Primitives.Outcomes;

namespace Pottmayer.Tars.Security.Totp.Abstractions;

/// <summary>
/// A second factor from an authenticator app (spec/totp.md): enrollment in two steps, verification without replay,
/// and one-time recovery codes. The caller decides when a code is asked for; disabling and regenerating codes should
/// follow a successful <see cref="VerifyAsync"/>.
/// </summary>
public interface ITotpService
{
    /// <summary>Starts an enrollment: a new pending secret, and the URI for the QR code.</summary>
    Task<Result<TotpEnrollment>> BeginEnrollmentAsync(string userId, string accountName, CancellationToken cancellationToken = default);

    /// <summary>Enables TOTP when <paramref name="code"/> verifies, and returns the recovery codes, shown once.</summary>
    Task<Result<IReadOnlyList<string>>> ConfirmEnrollmentAsync(string userId, string code, CancellationToken cancellationToken = default);

    /// <summary>Checks a code from the app, or a recovery code, which is consumed.</summary>
    Task<Result<TotpVerification>> VerifyAsync(string userId, string code, CancellationToken cancellationToken = default);

    /// <summary>Issues new recovery codes, discarding the old ones.</summary>
    Task<Result<IReadOnlyList<string>>> RegenerateRecoveryCodesAsync(string userId, CancellationToken cancellationToken = default);

    /// <summary>Whether the user has TOTP enabled (a confirmed enrollment).</summary>
    Task<bool> IsEnabledAsync(string userId, CancellationToken cancellationToken = default);

    /// <summary>Removes the user's TOTP and recovery codes.</summary>
    Task DisableAsync(string userId, CancellationToken cancellationToken = default);
}
