using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Pottmayer.Tars.Security.Identity.ProofOfPossession;

/// <summary>The outcome of checking a DPoP proof: the key's thumbprint when valid, the reason when not.</summary>
public sealed record DpopProofResult(bool IsValid, string? Jkt, string? Jti, string? Error)
{
    internal static DpopProofResult Fail(string error) => new(false, null, null, error);
}

/// <summary>
/// DPoP proofs (RFC 9449) as spec/identity-provider.md says: <c>typ</c> <c>dpop+jwt</c>, the public key in
/// <c>jwk</c>, <c>htm</c>, <c>htu</c>, <c>iat</c> within the lifetime either way, and <c>ath</c> when the proof goes
/// with an access token. The <c>jti</c> replay check is the caller's (an <c>IDpopReplayStore</c>), since it needs
/// state shared by every instance.
/// </summary>
public static class DpopProofs
{
    /// <summary>The proof's JOSE <c>typ</c>.</summary>
    public const string ProofType = "dpop+jwt";

    /// <summary>The default algorithms a proof may use.</summary>
    public static readonly IReadOnlyList<string> DefaultAlgorithms = [SecurityAlgorithms.EcdsaSha256];

    /// <summary>
    /// Checks <paramref name="proof"/> for a request of <paramref name="method"/> to <paramref name="url"/> at
    /// <paramref name="now"/>. With <paramref name="accessToken"/>, <c>ath</c> must be its hash.
    /// </summary>
    public static async Task<DpopProofResult> ValidateAsync(
        string proof, string method, Uri url, DateTimeOffset now, TimeSpan lifetime,
        string? accessToken = null, IReadOnlyCollection<string>? algorithms = null)
    {
        JsonWebToken token;
        try { token = new JsonWebToken(proof); }
        catch (ArgumentException) { return DpopProofResult.Fail("The DPoP proof is not a JWT."); }

        if (token.Typ != ProofType)
            return DpopProofResult.Fail("The DPoP proof's typ is not dpop+jwt.");
        if (!token.TryGetHeaderValue<JsonElement>("jwk", out var jwkJson) || jwkJson.ValueKind != JsonValueKind.Object)
            return DpopProofResult.Fail("The DPoP proof has no jwk.");

        JsonWebKey jwk;
        try { jwk = new JsonWebKey(jwkJson.GetRawText()); }
        catch (ArgumentException) { return DpopProofResult.Fail("The DPoP proof's jwk is malformed."); }
        if (jwk.HasPrivateKey || jwkJson.TryGetProperty("d", out _))
            return DpopProofResult.Fail("The DPoP proof's jwk holds a private key.");

        var result = await new JsonWebTokenHandler().ValidateTokenAsync(proof, new TokenValidationParameters
        {
            IssuerSigningKey = jwk,
            ValidateIssuerSigningKey = false,
            TryAllIssuerSigningKeys = true,
            ValidateIssuer = false,
            ValidateAudience = false,
            ValidateLifetime = false,
            RequireExpirationTime = false,
            RequireSignedTokens = true,
            ValidTypes = [ProofType],
            ValidAlgorithms = algorithms ?? DefaultAlgorithms,
        });
        if (!result.IsValid)
            return DpopProofResult.Fail("The DPoP proof's signature does not verify with its jwk.");

        var jti = token.TryGetPayloadValue<string>("jti", out var j) ? j : null;
        if (string.IsNullOrEmpty(jti))
            return DpopProofResult.Fail("The DPoP proof has no jti.");
        if (!token.TryGetPayloadValue<string>("htm", out var htm) || htm != method)
            return DpopProofResult.Fail("The DPoP proof's htm is not the request's method.");
        if (!token.TryGetPayloadValue<string>("htu", out var htu) || !Uri.TryCreate(htu, UriKind.Absolute, out var htuUri) || Target(htuUri) != Target(url))
            return DpopProofResult.Fail("The DPoP proof's htu is not the request's URL.");
        if (!token.TryGetPayloadValue<long>("iat", out var iat) || Math.Abs(now.ToUnixTimeSeconds() - iat) > lifetime.TotalSeconds)
            return DpopProofResult.Fail("The DPoP proof's iat is outside the accepted window.");

        if (accessToken is not null)
        {
            var expected = Base64UrlEncoder.Encode(SHA256.HashData(Encoding.ASCII.GetBytes(accessToken)));
            if (!token.TryGetPayloadValue<string>("ath", out var ath) || ath != expected)
                return DpopProofResult.Fail("The DPoP proof's ath is not the access token's hash.");
        }

        return new DpopProofResult(true, Thumbprint(jwk), jti, null);
    }

    /// <summary>The RFC 7638 SHA-256 thumbprint of a public key, base64url: the <c>cnf.jkt</c> of a bound token.</summary>
    public static string Thumbprint(JsonWebKey jwk) => Base64UrlEncoder.Encode(jwk.ComputeJwkThumbprint());

    // htu is compared without query and fragment (RFC 9449, section 4.3); Uri already lowercases scheme and host.
    private static string Target(Uri uri) => uri.GetComponents(UriComponents.SchemeAndServer | UriComponents.Path, UriFormat.UriEscaped);
}
