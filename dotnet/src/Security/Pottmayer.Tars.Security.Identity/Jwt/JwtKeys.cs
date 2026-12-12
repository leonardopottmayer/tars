using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.IdentityModel.Tokens;
using Pottmayer.Tars.Security.Identity.Options;

namespace Pottmayer.Tars.Security.Identity.Jwt;

/// <summary>
/// Turns <see cref="JwtOptions"/> into signing credentials, validation parameters and the public JWKS.
/// Keys are parsed once per options instance.
/// </summary>
public static class JwtKeys
{
    /// <summary>The RFC 9068 token type.</summary>
    public const string AccessTokenType = "at+jwt";

    private const string P256Oid = "1.2.840.10045.3.1.7";

    private static readonly ConditionalWeakTable<JwtOptions, Loaded> Cache = new();

    private sealed record Loaded(SigningCredentials? Signing, IReadOnlyList<SecurityKey> Validation, IReadOnlyList<ECDsaSecurityKey> Public);

    /// <summary>The credentials to sign with, or <c>null</c> when the options hold no signing key.</summary>
    public static SigningCredentials? SigningCredentials(JwtOptions options) => Load(options).Signing;

    /// <summary>Whether the options hold any key to validate tokens locally.</summary>
    public static bool HasLocalKeys(JwtOptions options) => Load(options).Validation.Count > 0;

    /// <summary>
    /// Validation parameters for the spec's checks: signature with the local keys, <c>typ</c>, the one
    /// configured algorithm, <c>iss</c>, <c>aud</c> and lifetime. Without local keys the caller supplies
    /// them (the JWT bearer handler fetches them from <see cref="JwtOptions.Authority"/>).
    /// </summary>
    public static TokenValidationParameters ValidationParameters(JwtOptions options) => new()
    {
        ValidateIssuerSigningKey = true,
        IssuerSigningKeys = Load(options).Validation,
        ValidIssuer = options.Issuer,
        ValidAudience = options.Audience,
        ValidateIssuer = true,
        ValidateAudience = true,
        ValidateLifetime = true,
        ClockSkew = options.ClockSkew,
        RequireExpirationTime = true,
        ValidTypes = [AccessTokenType],
        // Only the algorithm the issuer signs with; anything else, "none" included, is rejected.
        ValidAlgorithms = [options.Algorithm],
    };

    /// <summary>The public keys as a JWK Set (RFC 7517). Empty for HS256, whose secret is never published.</summary>
    public static IReadOnlyList<IReadOnlyDictionary<string, string>> PublicJwks(JwtOptions options)
        => Load(options).Public.Select(key =>
        {
            var p = key.ECDsa.ExportParameters(includePrivateParameters: false);
            return (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
            {
                ["kty"] = "EC",
                ["crv"] = "P-256",
                ["x"] = Base64UrlEncoder.Encode(p.Q.X),
                ["y"] = Base64UrlEncoder.Encode(p.Q.Y),
                ["kid"] = key.KeyId,
                ["use"] = "sig",
                ["alg"] = JwtAlgorithms.ES256,
            };
        }).ToList();

    /// <summary>Why the key configuration is unusable, or <c>null</c> when it is fine.</summary>
    public static string? Problem(JwtOptions options)
    {
        try
        {
            var loaded = Load(options);
            var verifierOnly = options.Algorithm == JwtAlgorithms.ES256 && !string.IsNullOrWhiteSpace(options.Authority) && loaded.Validation.Count == 0;
            if (loaded.Signing is null && !verifierOnly)
            {
                return options.Algorithm == JwtAlgorithms.HS256
                    ? "Jwt:SigningKey is required for HS256 and must be at least 32 bytes in UTF-8."
                    : "Jwt:Keys needs one key with a PrivateKeyPem for ES256 (generate one with `openssl ecparam -name prime256v1 -genkey -noout`), or set Jwt:Algorithm to HS256 with a Jwt:SigningKey, or Jwt:Authority on a service that only verifies tokens.";
            }
            return null;
        }
        catch (Exception ex) when (ex is ArgumentException or CryptographicException or InvalidOperationException)
        {
            return ex.Message;
        }
    }

    private static Loaded Load(JwtOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        return Cache.GetValue(options, Parse);
    }

    private static Loaded Parse(JwtOptions options)
    {
        if (options.Algorithm == JwtAlgorithms.HS256)
        {
            if (Encoding.UTF8.GetByteCount(options.SigningKey ?? string.Empty) < 32)
                return new Loaded(null, [], []);

            var secret = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(options.SigningKey!));
            return new Loaded(new SigningCredentials(secret, SecurityAlgorithms.HmacSha256), [secret], []);
        }

        if (options.Algorithm != JwtAlgorithms.ES256)
            throw new InvalidOperationException($"Jwt:Algorithm '{options.Algorithm}' is not supported; use {JwtAlgorithms.ES256} or {JwtAlgorithms.HS256}.");

        SigningCredentials? signing = null;
        var keys = new List<ECDsaSecurityKey>();

        foreach (var key in options.Keys)
        {
            if (string.IsNullOrWhiteSpace(key.KeyId))
                throw new InvalidOperationException("Every Jwt:Keys entry needs a KeyId.");
            if (keys.Any(k => k.KeyId == key.KeyId))
                throw new InvalidOperationException($"Jwt:Keys has the KeyId '{key.KeyId}' twice.");

            var isPrivate = !string.IsNullOrWhiteSpace(key.PrivateKeyPem);
            var pem = isPrivate ? key.PrivateKeyPem : key.PublicKeyPem;
            if (string.IsNullOrWhiteSpace(pem))
                throw new InvalidOperationException($"Jwt:Keys '{key.KeyId}' needs a PrivateKeyPem or a PublicKeyPem.");

            var ecdsa = ECDsa.Create();
            ecdsa.ImportFromPem(pem);
            if (ecdsa.ExportParameters(false).Curve.Oid.Value != P256Oid)
                throw new InvalidOperationException($"Jwt:Keys '{key.KeyId}' is not a P-256 key; ES256 needs P-256.");

            var securityKey = new ECDsaSecurityKey(ecdsa) { KeyId = key.KeyId };
            keys.Add(securityKey);

            if (isPrivate)
            {
                if (signing is not null)
                    throw new InvalidOperationException("Only one Jwt:Keys entry may carry a PrivateKeyPem: the key that signs.");
                signing = new SigningCredentials(securityKey, SecurityAlgorithms.EcdsaSha256);
            }
        }

        // Validation needs only the public half; the JWKS must never carry the private one.
        var publicKeys = keys.Select(k => new ECDsaSecurityKey(PublicOnly(k.ECDsa)) { KeyId = k.KeyId }).ToList();
        return new Loaded(signing, publicKeys, publicKeys);
    }

    private static ECDsa PublicOnly(ECDsa key) => ECDsa.Create(key.ExportParameters(includePrivateParameters: false));
}
