namespace Pottmayer.Tars.Security.Passkeys.Abstractions;

/// <summary>The account a passkey is created for.</summary>
/// <param name="Handle">The WebAuthn user handle: opaque bytes chosen by the application, never an e-mail or a name.</param>
/// <param name="Name">The account name the device shows (an e-mail or a username).</param>
/// <param name="DisplayName">The person's name the device shows.</param>
public sealed record PasskeyUser(byte[] Handle, string Name, string DisplayName);

/// <summary>An open ceremony, as the application hands it to the browser.</summary>
/// <param name="CeremonyId">The id to send back with the browser's response.</param>
/// <param name="OptionsJson">The WebAuthn Level 3 options JSON for <c>PublicKeyCredential.parse…OptionsFromJSON</c>.</param>
public sealed record PasskeyCeremony(string CeremonyId, string OptionsJson);

/// <summary>Which of the two WebAuthn exchanges a ceremony is.</summary>
public enum PasskeyCeremonyKind
{
    Registration,
    SignIn,
}

/// <summary>What a ceremony store keeps between the two round trips.</summary>
/// <param name="Kind">Registration or sign-in: one can't be finished as the other.</param>
/// <param name="OptionsJson">The options sent to the browser; the engine checks the response against them.</param>
/// <param name="UserHandle">The account being registered; <c>null</c> for a sign-in.</param>
public sealed record PasskeyChallenge(PasskeyCeremonyKind Kind, string OptionsJson, byte[]? UserHandle);

/// <summary>A credential the engine verified at registration.</summary>
public sealed record PasskeyRegistration(
    byte[] CredentialId,
    byte[] PublicKey,
    uint SignCount,
    IReadOnlyList<string> Transports,
    Guid? Aaguid,
    bool BackupEligible,
    bool BackedUp);

/// <summary>A sign-in the engine verified.</summary>
/// <param name="UserHandle">The user handle the authenticator returned.</param>
/// <param name="SignCount">The authenticator's new signature counter.</param>
/// <param name="BackedUp">Whether the passkey is synced now.</param>
public sealed record PasskeyAssertion(byte[] CredentialId, byte[] UserHandle, uint SignCount, bool BackedUp);

/// <summary>A passkey as the application stores it.</summary>
/// <param name="PublicKey">The COSE public key.</param>
/// <param name="Name">The user's label for it ("iPhone", "Bitwarden").</param>
public sealed record StoredPasskey(
    byte[] CredentialId,
    byte[] UserHandle,
    byte[] PublicKey,
    uint SignCount,
    IReadOnlyList<string> Transports,
    Guid? Aaguid,
    bool BackupEligible,
    bool BackedUp,
    string Name,
    DateTimeOffset CreatedAt,
    DateTimeOffset? LastUsedAt);

/// <summary>Who signed in. Turning it into tokens is the application's job.</summary>
public sealed record PasskeySignIn(byte[] UserHandle, byte[] CredentialId);
