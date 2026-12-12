namespace Pottmayer.Tars.Security.Identity.Options;

/// <summary>
/// JWT issuance and validation options. Tokens follow RFC 9068 (<c>typ: at+jwt</c>) and are signed
/// with <see cref="JwtAlgorithms.ES256"/> by default.
/// </summary>
public sealed class JwtOptions
{
    /// <summary>Issuer (iss) claim. Must be an absolute URL to serve discovery.</summary>
    public string Issuer { get; init; } = "tars";

    /// <summary>Audience (aud) claim.</summary>
    public string Audience { get; init; } = "tars";

    /// <summary>Client the tokens are issued to (RFC 9068 <c>client_id</c> claim).</summary>
    public string ClientId { get; init; } = "tars";

    /// <summary>Signing algorithm: <see cref="JwtAlgorithms.ES256"/> (default) or <see cref="JwtAlgorithms.HS256"/>.</summary>
    public string Algorithm { get; init; } = JwtAlgorithms.ES256;

    /// <summary>
    /// ES256 keys. Exactly one carries a <see cref="JwtKeyOptions.PrivateKeyPem"/> and signs; the others
    /// carry only a <see cref="JwtKeyOptions.PublicKeyPem"/> and are still accepted and published, so a
    /// retired key keeps validating the tokens it signed until they expire.
    /// </summary>
    public List<JwtKeyOptions> Keys { get; init; } = [];

    /// <summary>HS256 shared secret (at least 32 bytes in UTF-8). Used only when <see cref="Algorithm"/> is HS256.</summary>
    public string SigningKey { get; init; } = string.Empty;

    /// <summary>
    /// Issuer URL of another service, for a service that only verifies tokens. The JWT bearer handler reads
    /// its discovery document and JWKS; no local key is needed.
    /// </summary>
    public string? Authority { get; init; }

    /// <summary>Access token lifetime.</summary>
    public TimeSpan AccessTokenLifetime { get; init; } = TimeSpan.FromMinutes(15);

    /// <summary>Clock skew allowed when validating expiration.</summary>
    public TimeSpan ClockSkew { get; init; } = TimeSpan.FromMinutes(1);
}

/// <summary>One ES256 key (ECDSA P-256), in PEM.</summary>
public sealed class JwtKeyOptions
{
    /// <summary>The key id, written in the token's <c>kid</c> header and the JWKS.</summary>
    public string KeyId { get; init; } = string.Empty;

    /// <summary>The private key (<c>-----BEGIN EC PRIVATE KEY-----</c> or PKCS#8). Only the signing key has one.</summary>
    public string? PrivateKeyPem { get; init; }

    /// <summary>The public key (<c>-----BEGIN PUBLIC KEY-----</c>), for a key that no longer signs.</summary>
    public string? PublicKeyPem { get; init; }
}

/// <summary>The JWS algorithms Tars signs with.</summary>
public static class JwtAlgorithms
{
    /// <summary>ECDSA P-256 with SHA-256. The default.</summary>
    public const string ES256 = "ES256";

    /// <summary>HMAC with SHA-256 and a shared secret. For a single service that issues and verifies its own tokens.</summary>
    public const string HS256 = "HS256";
}
