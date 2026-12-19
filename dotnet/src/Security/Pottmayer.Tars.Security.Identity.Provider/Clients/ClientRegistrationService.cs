using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Options;

namespace Pottmayer.Tars.Security.Identity.Provider.Clients;

/// <summary>What a registration answers: the client's metadata (<c>201</c>), or an RFC 7591 error (<c>400</c>, <c>401</c> without a valid initial access token).</summary>
public sealed record ClientRegistrationResult(int Status, IReadOnlyDictionary<string, object> Body);

/// <summary>Dynamic client registration (RFC 7591) as spec/identity-provider.md says, engine-neutral.</summary>
public sealed class ClientRegistrationService(
    IOptionsMonitor<IdentityProviderOptions> options, IClientStore store, TimeProvider time)
{
    /// <summary>Registers the client <paramref name="request"/> describes.</summary>
    /// <param name="initialAccessToken">The bearer token of the request, if any.</param>
    public async Task<ClientRegistrationResult> RegisterAsync(JsonElement request, string? initialAccessToken, CancellationToken cancellationToken = default)
    {
        var o = options.CurrentValue.Registration;
        if (o.Mode == RegistrationMode.Off)
            return Error(403, "access_denied", "Dynamic client registration is off.");
        if (o.Mode == RegistrationMode.InitialAccessToken
            && (initialAccessToken is null || !o.InitialAccessTokens.Any(t => CryptographicOperations.FixedTimeEquals(
                System.Text.Encoding.UTF8.GetBytes(t), System.Text.Encoding.UTF8.GetBytes(initialAccessToken)))))
            return Error(401, "invalid_token", "A valid initial access token is required.");

        var clientId = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        var (client, error) = ClientMetadata.Parse(request, clientId, ProviderClientSource.Registered,
            ClientAuthMethods.ClientSecretBasic, o.AllowedGrantTypes, allowSecrets: true, time.GetUtcNow());
        if (error is not null)
            return Error(400, error.Error, error.Description);

        string? secret = null;
        if (ClientAuthMethods.UsesSecret(client!.TokenEndpointAuthMethod))
        {
            secret = Base64UrlEncoder.Encode(RandomNumberGenerator.GetBytes(32));
            client = client with { ClientSecretHash = ClientSecretHashes.Hash(secret) };
        }

        await store.CreateAsync(client, cancellationToken);

        var body = ClientMetadata.ToJson(client);
        if (secret is not null)
        {
            body["client_secret"] = secret;
            body["client_secret_expires_at"] = 0;
        }
        return new ClientRegistrationResult(201, body);
    }

    private static ClientRegistrationResult Error(int status, string error, string description)
        => new(status, new Dictionary<string, object> { ["error"] = error, ["error_description"] = description });
}
