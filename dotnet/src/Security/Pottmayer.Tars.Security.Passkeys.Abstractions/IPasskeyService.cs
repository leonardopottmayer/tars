using Pottmayer.Tars.Core.Primitives.Outcomes;

namespace Pottmayer.Tars.Security.Passkeys.Abstractions;

/// <summary>
/// The two WebAuthn ceremonies, each in two round trips: begin returns the options for the browser, finish
/// checks the browser's response. A ceremony is single-use and expires.
/// </summary>
public interface IPasskeyService
{
    /// <summary>Opens a registration for <paramref name="user"/>, excluding the passkeys they already have.</summary>
    Task<PasskeyCeremony> BeginRegistrationAsync(PasskeyUser user, CancellationToken cancellationToken = default);

    /// <summary>Checks the browser's response and stores the new passkey under <paramref name="name"/>.</summary>
    Task<Result<StoredPasskey>> FinishRegistrationAsync(string ceremonyId, string responseJson, string name, CancellationToken cancellationToken = default);

    /// <summary>Opens a sign-in for any discoverable passkey of this relying party.</summary>
    Task<PasskeyCeremony> BeginSignInAsync(CancellationToken cancellationToken = default);

    /// <summary>Checks the browser's response and records the use of the passkey.</summary>
    Task<Result<PasskeySignIn>> FinishSignInAsync(string ceremonyId, string responseJson, CancellationToken cancellationToken = default);
}
