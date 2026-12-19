using System.Text.Json;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Protocol;

namespace Pottmayer.Tars.Security.Identity.Provider.Clients;

/// <summary>An RFC 7591 error: <c>invalid_redirect_uri</c> or <c>invalid_client_metadata</c>, with a description.</summary>
public sealed record ClientMetadataError(string Error, string Description);

/// <summary>
/// Reads RFC 7591 client metadata (a registration request or a Client ID Metadata Document) into a
/// <see cref="ProviderClient"/>, refusing what spec/identity-provider.md doesn't allow.
/// </summary>
public static class ClientMetadata
{
    public const string InvalidRedirectUri = "invalid_redirect_uri";
    public const string InvalidClientMetadata = "invalid_client_metadata";

    /// <summary>Parses <paramref name="json"/> for a client <paramref name="clientId"/>, or says why it is refused.</summary>
    /// <param name="defaultAuthMethod">The method when the metadata names none: RFC 7591's <c>client_secret_basic</c> for a registration, <c>none</c> for a metadata document.</param>
    /// <param name="allowedGrantTypes">The grant types such a client may ask for.</param>
    /// <param name="allowSecrets">Whether a secret-based method is accepted (not in a metadata document).</param>
    public static (ProviderClient? Client, ClientMetadataError? Error) Parse(
        JsonElement json, string clientId, ProviderClientSource source, string defaultAuthMethod,
        IReadOnlyCollection<string> allowedGrantTypes, bool allowSecrets, DateTimeOffset now)
    {
        if (json.ValueKind != JsonValueKind.Object)
            return Fail(InvalidClientMetadata, "The client metadata is not a JSON object.");

        var method = String(json, "token_endpoint_auth_method") ?? defaultAuthMethod;
        if (!ClientAuthMethods.All.Contains(method))
            return Fail(InvalidClientMetadata, $"token_endpoint_auth_method '{method}' is not supported.");
        if (!allowSecrets && ClientAuthMethods.UsesSecret(method))
            return Fail(InvalidClientMetadata, "A shared secret can't be used here; use none or private_key_jwt.");

        var grantTypes = Strings(json, "grant_types") ?? [GrantTypes.AuthorizationCode, GrantTypes.RefreshToken];
        if (grantTypes.FirstOrDefault(g => !allowedGrantTypes.Contains(g)) is { } refused)
            return Fail(InvalidClientMetadata, $"The grant type '{refused}' is not allowed.");

        var redirectUris = Strings(json, "redirect_uris") ?? [];
        if (grantTypes.Contains(GrantTypes.AuthorizationCode) && redirectUris.Count == 0)
            return Fail(InvalidRedirectUri, "redirect_uris is required.");
        if (redirectUris.FirstOrDefault(u => !RedirectUris.IsRegistrable(u)) is { } badUri)
            return Fail(InvalidRedirectUri, $"The redirect URI '{badUri}' is not allowed.");

        var jwks = json.TryGetProperty("jwks", out var j) && j.ValueKind == JsonValueKind.Object ? j.GetRawText() : null;
        var jwksUri = String(json, "jwks_uri");
        if (method is ClientAuthMethods.PrivateKeyJwt or ClientAuthMethods.SelfSignedTlsClientAuth && jwks is null && jwksUri is null)
            return Fail(InvalidClientMetadata, $"{method} needs jwks or jwks_uri.");

        var subjectDn = String(json, "tls_client_auth_subject_dn");
        if (method == ClientAuthMethods.TlsClientAuth && subjectDn is null)
            return Fail(InvalidClientMetadata, "tls_client_auth needs tls_client_auth_subject_dn.");

        foreach (var name in new[] { "client_uri", "logo_uri", "jwks_uri" })
            if (String(json, name) is { } uri && !Uri.TryCreate(uri, UriKind.Absolute, out _))
                return Fail(InvalidClientMetadata, $"{name} is not an absolute URI.");

        return (new ProviderClient
        {
            ClientId = clientId,
            Source = source,
            TokenEndpointAuthMethod = method,
            ClientName = String(json, "client_name"),
            ClientUri = String(json, "client_uri"),
            LogoUri = String(json, "logo_uri"),
            RedirectUris = redirectUris,
            GrantTypes = grantTypes,
            Scopes = String(json, "scope")?.Split(' ', StringSplitOptions.RemoveEmptyEntries) ?? [],
            Jwks = jwks,
            JwksUri = jwksUri,
            TlsClientAuthSubjectDn = subjectDn,
            DpopBoundAccessTokens = json.TryGetProperty("dpop_bound_access_tokens", out var d) && d.ValueKind == JsonValueKind.True,
            CreatedAt = now,
        }, null);
    }

    /// <summary>The metadata of a client as RFC 7591 writes it back in a registration response.</summary>
    public static Dictionary<string, object> ToJson(ProviderClient client)
    {
        var json = new Dictionary<string, object>
        {
            ["client_id"] = client.ClientId,
            ["token_endpoint_auth_method"] = client.TokenEndpointAuthMethod,
            ["redirect_uris"] = client.RedirectUris,
            ["grant_types"] = client.GrantTypes,
            ["response_types"] = client.GrantTypes.Contains(GrantTypes.AuthorizationCode) ? new[] { "code" } : [],
        };
        if (client.CreatedAt is { } at) json["client_id_issued_at"] = at.ToUnixTimeSeconds();
        if (client.ClientName is not null) json["client_name"] = client.ClientName;
        if (client.ClientUri is not null) json["client_uri"] = client.ClientUri;
        if (client.LogoUri is not null) json["logo_uri"] = client.LogoUri;
        if (client.Scopes.Count > 0) json["scope"] = string.Join(' ', client.Scopes);
        if (client.JwksUri is not null) json["jwks_uri"] = client.JwksUri;
        if (client.Jwks is not null) json["jwks"] = JsonDocument.Parse(client.Jwks).RootElement;
        if (client.TlsClientAuthSubjectDn is not null) json["tls_client_auth_subject_dn"] = client.TlsClientAuthSubjectDn;
        if (client.DpopBoundAccessTokens) json["dpop_bound_access_tokens"] = true;
        return json;
    }

    private static (ProviderClient?, ClientMetadataError?) Fail(string error, string description) => (null, new ClientMetadataError(error, description));

    private static string? String(JsonElement json, string name)
        => json.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static IReadOnlyList<string>? Strings(JsonElement json, string name)
        => json.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Array
            ? v.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.String).Select(e => e.GetString()!).ToList()
            : null;
}
