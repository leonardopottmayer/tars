namespace Pottmayer.Tars.Security.Totp.Abstractions;

/// <summary>A user's TOTP: the secret as protected data, and whether the enrollment was confirmed.</summary>
/// <param name="UserId">The application's user id.</param>
/// <param name="ProtectedSecret">The Base32 secret, encrypted with the context <c>tars.totp.{userId}</c>.</param>
/// <param name="ConfirmedAt">When the enrollment was confirmed; null while pending.</param>
/// <param name="LastUsedStep">The step of the last accepted code; null before the first.</param>
public sealed record TotpCredential(string UserId, string ProtectedSecret, DateTimeOffset? ConfirmedAt, long? LastUsedStep)
{
    public bool IsEnabled => ConfirmedAt is not null;
}

/// <summary>What the user needs to add the account to an authenticator app.</summary>
/// <param name="Secret">The Base32 secret, to type in when the QR code can't be scanned. Show it once.</param>
/// <param name="Uri">The <c>otpauth://</c> URI the QR code holds.</param>
public sealed record TotpEnrollment(string Secret, string Uri);

/// <summary>How a code was accepted.</summary>
public enum TotpMethod
{
    /// <summary>A code from the authenticator app.</summary>
    Totp,

    /// <summary>A recovery code, now used.</summary>
    RecoveryCode,
}

/// <summary>An accepted code.</summary>
public sealed record TotpVerification(TotpMethod Method);
