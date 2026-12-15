namespace Pottmayer.Tars.Security.Passkeys.Abstractions;

/// <summary>
/// The WebAuthn cryptography and parsing, implemented by an adapter over a library (or our own). Everything
/// else (ceremonies, uniqueness, the counter, storage) is the service's, so an engine only writes these four.
/// Options are the WebAuthn Level 3 JSON forms, so they mean the same to every engine.
/// </summary>
public interface IPasskeyEngine
{
    /// <summary>The creation options JSON: a discoverable credential with user verification, no attestation.</summary>
    string CreateRegistrationOptions(PasskeyUser user, IReadOnlyList<byte[]> excludeCredentialIds);

    /// <summary>Verifies a registration response against the options it answers.</summary>
    /// <exception cref="PasskeyVerificationException">The response is malformed or fails a check.</exception>
    Task<PasskeyRegistration> VerifyRegistrationAsync(string optionsJson, string responseJson, CancellationToken cancellationToken = default);

    /// <summary>The request options JSON: any discoverable credential, user verification required.</summary>
    string CreateSignInOptions();

    /// <summary>Verifies a sign-in response against the options it answers and the stored credential.</summary>
    /// <exception cref="PasskeyVerificationException">The response is malformed or fails a check.</exception>
    Task<PasskeyAssertion> VerifySignInAsync(string optionsJson, string responseJson, StoredPasskey credential, CancellationToken cancellationToken = default);
}
