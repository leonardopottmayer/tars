using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Security.Signatures;
using Pottmayer.Tars.Security.Signatures.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Options;

namespace Pottmayer.Tars.Web.Http.Webhooks;

/// <summary>
/// Standard Webhooks 1.0: <c>v1</c> is HMAC-SHA256 of <c>{id}.{timestamp}.{body}</c>; <c>v2a</c> is Ed25519 of the
/// SHA-256 of <c>{endpointId}.{id}.{timestamp}.{body}</c>. Both go through the registered
/// <see cref="ISignatureAlgorithm"/>s (<c>hmac-sha256</c>, <c>ed25519</c>).
/// </summary>
internal static class StandardWebhookFormat
{
    // DER prefixes that wrap a raw 32-byte Ed25519 seed into PKCS#8 and a raw public key into SubjectPublicKeyInfo.
    private static readonly byte[] Pkcs8Prefix = Convert.FromHexString("302e020100300506032b657004220420");
    private static readonly byte[] SpkiPrefix = Convert.FromHexString("302a300506032b6570032100");

    public static byte[] Content(string id, long timestamp, ReadOnlySpan<byte> body, string? endpointId = null)
    {
        var prefix = Encoding.UTF8.GetBytes(endpointId is null ? $"{id}.{timestamp}." : $"{endpointId}.{id}.{timestamp}.");
        return [.. prefix, .. body];
    }

    public static (string Version, SignatureKey Key) Parse(string key)
    {
        var (prefix, material) = key.IndexOf('_') is var i and > 0 ? (key[..(i + 1)], key[(i + 1)..]) : ("", key);
        var bytes = Convert.FromBase64String(material);
        return prefix switch
        {
            "whsec_" when bytes.Length is >= 24 and <= 64 => ("v1", new SignatureKey(key, "hmac-sha256") { Secret = bytes }),
            "whsk_" when bytes.Length == 32 => ("v2a", new SignatureKey(key, "ed25519") { PrivateKeyPem = Pem("PRIVATE KEY", Pkcs8Prefix, bytes) }),
            "whpk_" when bytes.Length == 32 => ("v2a", new SignatureKey(key, "ed25519") { PublicKeyPem = Pem("PUBLIC KEY", SpkiPrefix, bytes) }),
            _ => throw new ArgumentException("A Standard Webhooks key is whsec_ (24 to 64 bytes), whsk_ or whpk_ (32 bytes), in base64."),
        };
    }

    private static string Pem(string label, byte[] prefix, byte[] raw)
        => $"-----BEGIN {label}-----\n{Convert.ToBase64String([.. prefix, .. raw])}\n-----END {label}-----";
}

/// <inheritdoc cref="IStandardWebhookSigner"/>
public sealed class StandardWebhookSigner(SignatureAlgorithmCatalog algorithms) : IStandardWebhookSigner
{
    public IReadOnlyList<KeyValuePair<string, string>> Sign(OutgoingWebhook webhook, StandardWebhookKeys keys)
    {
        var timestamp = webhook.Timestamp.ToUnixTimeSeconds();
        var signatures = keys.Keys.Select(k =>
        {
            var (version, key) = StandardWebhookFormat.Parse(k);
            if (key.PublicKeyPem is not null)
                throw new ArgumentException("A whpk_ public key can't sign; sign with the whsk_ private key.");
            var signature = version == "v1"
                ? algorithms.Get("hmac-sha256").Sign(StandardWebhookFormat.Content(webhook.Id, timestamp, webhook.Body.Span), key)
                : algorithms.Get("ed25519").Sign(SHA256.HashData(StandardWebhookFormat.Content(webhook.Id, timestamp, webhook.Body.Span,
                    keys.EndpointId ?? throw new ArgumentException("v2a signs the endpoint id; set StandardWebhookKeys.EndpointId."))), key);
            return $"{version},{Convert.ToBase64String(signature)}";
        });
        return
        [
            new(WebhookHeaders.Id, webhook.Id),
            new(WebhookHeaders.Timestamp, timestamp.ToString(CultureInfo.InvariantCulture)),
            new(WebhookHeaders.Signature, string.Join(' ', signatures)),
        ];
    }
}

/// <inheritdoc cref="IStandardWebhookVerifier"/>
public sealed class StandardWebhookVerifier(
    SignatureAlgorithmCatalog algorithms,
    IOptions<WebhooksOptions> options,
    TimeProvider time) : IStandardWebhookVerifier
{
    public Result Verify(IncomingWebhook webhook, StandardWebhookKeys trusted)
    {
        var id = webhook.Header(WebhookHeaders.Id);
        var timestampText = webhook.Header(WebhookHeaders.Timestamp);
        var header = webhook.Header(WebhookHeaders.Signature);
        if (string.IsNullOrEmpty(id) || header is null
            || !long.TryParse(timestampText, NumberStyles.None, CultureInfo.InvariantCulture, out var timestamp))
            return Result.Failure(WebhookErrors.InvalidSignature);
        if (Math.Abs(time.GetUtcNow().ToUnixTimeSeconds() - timestamp) > (long)options.Value.Tolerance.TotalSeconds)
            return Result.Failure(WebhookErrors.TimestampOutOfRange);

        var keys = trusted.Keys.Select(StandardWebhookFormat.Parse).ToList();
        foreach (var candidate in header.Split(' ', StringSplitOptions.RemoveEmptyEntries))
        {
            var comma = candidate.IndexOf(',');
            if (comma < 0)
                continue;
            var version = candidate[..comma];
            var signature = new byte[candidate.Length];
            if (!Convert.TryFromBase64String(candidate[(comma + 1)..], signature, out var length))
                continue;
            var signed = signature.AsSpan(0, length);
            foreach (var (keyVersion, key) in keys.Where(k => k.Version == version))
            {
                var verified = version == "v1"
                    ? algorithms.Get("hmac-sha256").Verify(StandardWebhookFormat.Content(id, timestamp, webhook.Body.Span), signed, key)
                    : trusted.EndpointId is { } endpointId
                      && algorithms.Get("ed25519").Verify(SHA256.HashData(StandardWebhookFormat.Content(id, timestamp, webhook.Body.Span, endpointId)), signed, key);
                if (verified)
                    return Result.Success();
            }
        }
        return Result.Failure(WebhookErrors.InvalidSignature);
    }
}
