using Pottmayer.Tars.Security.Totp.Abstractions;

namespace Pottmayer.Tars.Security.Totp.Options;

/// <summary>Validates <see cref="TotpOptions"/>.</summary>
internal static class TotpOptionsValidation
{
    public static bool Validate(TotpOptions options) =>
        !string.IsNullOrWhiteSpace(options.Issuer) && options.RecoveryCodeCount is >= 1 and <= 100;
}
