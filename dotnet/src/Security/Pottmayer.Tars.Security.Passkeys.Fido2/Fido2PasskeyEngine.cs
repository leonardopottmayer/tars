using System.Text.Json;
using Fido2NetLib;
using Fido2NetLib.Objects;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Passkeys.Abstractions;
using Pottmayer.Tars.Security.Passkeys.Options;

namespace Pottmayer.Tars.Security.Passkeys.Fido2;

/// <summary>
/// <see cref="IPasskeyEngine"/> over Fido2NetLib (FIDO-certified). It does only the WebAuthn checks:
/// origin, RP ID, challenge, type, user verification and signature; the service keeps the other rules.
/// </summary>
public sealed class Fido2PasskeyEngine(IOptionsMonitor<PasskeysOptions> options) : IPasskeyEngine
{
    public string CreateRegistrationOptions(PasskeyUser user, IReadOnlyList<byte[]> excludeCredentialIds)
        => Fido().RequestNewCredential(new RequestNewCredentialParams
        {
            User = new Fido2User { Id = user.Handle, Name = user.Name, DisplayName = user.DisplayName },
            ExcludeCredentials = excludeCredentialIds.Select(id => new PublicKeyCredentialDescriptor(id)).ToList(),
            AuthenticatorSelection = new AuthenticatorSelection
            {
                ResidentKey = ResidentKeyRequirement.Required,
                UserVerification = UserVerificationRequirement.Required,
            },
            AttestationPreference = AttestationConveyancePreference.None,
            PubKeyCredParams = PubKeyCredParam.Defaults,
        }).ToJson();

    public async Task<PasskeyRegistration> VerifyRegistrationAsync(string optionsJson, string responseJson, CancellationToken cancellationToken = default)
    {
        var credential = await Verify(() => Fido().MakeNewCredentialAsync(new MakeNewCredentialParams
        {
            AttestationResponse = Parse<AuthenticatorAttestationRawResponse>(responseJson),
            OriginalOptions = CredentialCreateOptions.FromJson(optionsJson),
            IsCredentialIdUniqueToUserCallback = (_, _) => Task.FromResult(true), // the service checks uniqueness
        }, cancellationToken)).ConfigureAwait(false);

        return new PasskeyRegistration(
            credential.Id,
            credential.PublicKey,
            credential.SignCount,
            (credential.Transports ?? []).Select(TransportName).ToList(),
            credential.AaGuid == Guid.Empty ? null : credential.AaGuid,
            credential.IsBackupEligible,
            credential.IsBackedUp);
    }

    public string CreateSignInOptions()
        => Fido().GetAssertionOptions(new GetAssertionOptionsParams
        {
            AllowedCredentials = [],
            UserVerification = UserVerificationRequirement.Required,
        }).ToJson();

    public async Task<PasskeyAssertion> VerifySignInAsync(string optionsJson, string responseJson, StoredPasskey credential, CancellationToken cancellationToken = default)
    {
        var response = Parse<AuthenticatorAssertionRawResponse>(responseJson);
        var result = await Verify(() => Fido().MakeAssertionAsync(new MakeAssertionParams
        {
            AssertionResponse = response,
            OriginalOptions = AssertionOptions.FromJson(optionsJson),
            StoredPublicKey = credential.PublicKey,
            StoredSignatureCounter = credential.SignCount,
            IsUserHandleOwnerOfCredentialIdCallback = (p, _) => Task.FromResult(p.UserHandle.AsSpan().SequenceEqual(credential.UserHandle)),
        }, cancellationToken)).ConfigureAwait(false);

        return new PasskeyAssertion(result.CredentialId, response.Response.UserHandle ?? [], result.SignCount, result.IsBackedUp);
    }

    private Fido2NetLib.Fido2 Fido()
    {
        var o = options.CurrentValue;
        return new Fido2NetLib.Fido2(new Fido2Configuration
        {
            RPID = o.RpId,
            RPName = o.RpName,
            Origins = o.Origins.ToHashSet(),
            Timeout = (uint)o.Timeout.TotalMilliseconds,
        }, metadataService: null!);
    }

    private static T Parse<T>(string json)
    {
        try
        {
            return JsonSerializer.Deserialize<T>(json) ?? throw new PasskeyVerificationException("The response is empty.");
        }
        catch (JsonException e)
        {
            throw new PasskeyVerificationException("The response is not valid WebAuthn JSON.", e);
        }
    }

    private static async Task<T> Verify<T>(Func<Task<T>> check)
    {
        try
        {
            return await check().ConfigureAwait(false);
        }
        catch (Exception e) when (e is Fido2VerificationException or JsonException or ArgumentException or FormatException or InvalidOperationException)
        {
            throw new PasskeyVerificationException(e.Message, e);
        }
    }

    private static string TransportName(AuthenticatorTransport t) => t switch
    {
        AuthenticatorTransport.SmartCard => "smart-card",
        _ => t.ToString().ToLowerInvariant(),
    };
}
