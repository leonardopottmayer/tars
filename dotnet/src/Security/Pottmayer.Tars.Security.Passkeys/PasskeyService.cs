using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Security.Passkeys.Abstractions;
using Pottmayer.Tars.Security.Passkeys.Options;

namespace Pottmayer.Tars.Security.Passkeys;

/// <summary>
/// The rules of spec/passkeys.md that are not the engine's: single-use, expiring ceremonies; one credential
/// id across all users; the user handle owning the credential; the signature counter.
/// </summary>
public sealed class PasskeyService(
    IPasskeyEngine engine,
    IPasskeyCredentialStore credentials,
    IPasskeyCeremonyStore ceremonies,
    IOptionsMonitor<PasskeysOptions> options,
    TimeProvider time) : IPasskeyService
{
    public async Task<PasskeyCeremony> BeginRegistrationAsync(PasskeyUser user, CancellationToken cancellationToken = default)
    {
        var existing = await credentials.ListAsync(user.Handle, cancellationToken).ConfigureAwait(false);
        var json = engine.CreateRegistrationOptions(user, existing.Select(p => p.CredentialId).ToList());
        return await OpenAsync(new PasskeyChallenge(PasskeyCeremonyKind.Registration, json, user.Handle), cancellationToken).ConfigureAwait(false);
    }

    public async Task<Result<StoredPasskey>> FinishRegistrationAsync(string ceremonyId, string responseJson, string name, CancellationToken cancellationToken = default)
    {
        var challenge = await ceremonies.ConsumeAsync(ceremonyId, cancellationToken).ConfigureAwait(false);
        if (challenge is not { Kind: PasskeyCeremonyKind.Registration, UserHandle: { } handle })
            return PasskeyErrors.CeremonyNotFound;

        PasskeyRegistration registration;
        try
        {
            registration = await engine.VerifyRegistrationAsync(challenge.OptionsJson, responseJson, cancellationToken).ConfigureAwait(false);
        }
        catch (PasskeyVerificationException)
        {
            return PasskeyErrors.VerificationFailed;
        }

        if (await credentials.FindAsync(registration.CredentialId, cancellationToken).ConfigureAwait(false) is not null)
            return PasskeyErrors.CredentialExists;

        var passkey = new StoredPasskey(
            registration.CredentialId, handle, registration.PublicKey, registration.SignCount, registration.Transports,
            registration.Aaguid, registration.BackupEligible, registration.BackedUp, name, time.GetUtcNow(), LastUsedAt: null);
        await credentials.AddAsync(passkey, cancellationToken).ConfigureAwait(false);
        return Result<StoredPasskey>.Success(passkey);
    }

    public Task<PasskeyCeremony> BeginSignInAsync(CancellationToken cancellationToken = default)
        => OpenAsync(new PasskeyChallenge(PasskeyCeremonyKind.SignIn, engine.CreateSignInOptions(), UserHandle: null), cancellationToken);

    public async Task<Result<PasskeySignIn>> FinishSignInAsync(string ceremonyId, string responseJson, CancellationToken cancellationToken = default)
    {
        var challenge = await ceremonies.ConsumeAsync(ceremonyId, cancellationToken).ConfigureAwait(false);
        if (challenge is not { Kind: PasskeyCeremonyKind.SignIn })
            return PasskeyErrors.CeremonyNotFound;

        if (CredentialIdOf(responseJson) is not { } credentialId)
            return PasskeyErrors.VerificationFailed;

        var stored = await credentials.FindAsync(credentialId, cancellationToken).ConfigureAwait(false);
        if (stored is null)
            return PasskeyErrors.UnknownCredential;

        PasskeyAssertion assertion;
        try
        {
            assertion = await engine.VerifySignInAsync(challenge.OptionsJson, responseJson, stored, cancellationToken).ConfigureAwait(false);
        }
        catch (PasskeyVerificationException)
        {
            return PasskeyErrors.VerificationFailed;
        }

        if (!assertion.UserHandle.AsSpan().SequenceEqual(stored.UserHandle) || !CounterMovedOn(stored.SignCount, assertion.SignCount))
            return PasskeyErrors.VerificationFailed;

        await credentials.RecordUseAsync(stored.CredentialId, assertion.SignCount, assertion.BackedUp, time.GetUtcNow(), cancellationToken).ConfigureAwait(false);
        return Result<PasskeySignIn>.Success(new PasskeySignIn(stored.UserHandle, stored.CredentialId));
    }

    /// <summary>A counter above zero must go up; synced passkeys always send zero, so zero after zero passes.</summary>
    internal static bool CounterMovedOn(uint stored, uint received) => (stored == 0 && received == 0) || received > stored;

    private async Task<PasskeyCeremony> OpenAsync(PasskeyChallenge challenge, CancellationToken cancellationToken)
    {
        var id = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).Replace('+', '-').Replace('/', '_').TrimEnd('=');
        var expiresAt = time.GetUtcNow().Add(options.CurrentValue.CeremonyLifetime);
        await ceremonies.StoreAsync(id, challenge, expiresAt, cancellationToken).ConfigureAwait(false);
        return new PasskeyCeremony(id, challenge.OptionsJson);
    }

    /// <summary>The credential id of a WebAuthn response JSON (<c>rawId</c>, base64url); <c>null</c> when it has none.</summary>
    private static byte[]? CredentialIdOf(string responseJson)
    {
        try
        {
            using var doc = JsonDocument.Parse(responseJson);
            return doc.RootElement.TryGetProperty("rawId", out var raw) && raw.GetString() is { Length: > 0 } s
                ? Base64UrlDecode(s)
                : null;
        }
        catch (Exception e) when (e is JsonException or FormatException or InvalidOperationException)
        {
            return null;
        }
    }

    private static byte[] Base64UrlDecode(string s)
    {
        var b64 = s.Replace('-', '+').Replace('_', '/');
        return Convert.FromBase64String(b64.PadRight(b64.Length + (4 - b64.Length % 4) % 4, '='));
    }
}
