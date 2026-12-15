using Pottmayer.Tars.Security.Passkeys.Abstractions;

namespace Pottmayer.Tars.Security.Passkeys.Options;

/// <summary>Validates <see cref="PasskeysOptions"/>.</summary>
internal static class PasskeysOptionsValidation
{
    public static bool Validate(PasskeysOptions options) =>
        !string.IsNullOrWhiteSpace(options.RpId)
        && !string.IsNullOrWhiteSpace(options.RpName)
        && options.Origins.Count > 0
        && options.Origins.All(o => Uri.TryCreate(o, UriKind.Absolute, out var u) && u.Scheme is "http" or "https")
        && options.CeremonyLifetime > TimeSpan.Zero
        && options.Timeout > TimeSpan.Zero;
}
