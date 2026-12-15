using Pottmayer.Tars.Core.Primitives.Outcomes;

namespace Pottmayer.Tars.Security.Passkeys.Abstractions;

/// <summary>The errors of spec/passkeys.md.</summary>
public static class PasskeyErrors
{
    public static readonly Error CeremonyNotFound =
        Error.Validation("Tars.Passkey.CeremonyNotFound", "The passkey ceremony is unknown, already used or expired.");

    public static readonly Error VerificationFailed =
        Error.Unauthorized("Tars.Passkey.VerificationFailed", "The passkey response could not be verified.");

    public static readonly Error UnknownCredential =
        Error.Unauthorized("Tars.Passkey.UnknownCredential", "The passkey is not registered.");

    public static readonly Error CredentialExists =
        Error.Conflict("Tars.Passkey.CredentialExists", "The passkey is already registered.");
}
