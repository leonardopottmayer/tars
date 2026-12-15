using System.Security.Cryptography;
using System.Text;

namespace Pottmayer.Tars.Web.Http.Idempotency.AspNetCore;

/// <summary>The parts of spec/headers.md, "Idempotency", that every implementation computes the same way.</summary>
public static class IdempotencyRules
{
    /// <summary>The request header.</summary>
    public const string HeaderName = "Idempotency-Key";

    /// <summary>The response header of a replayed response.</summary>
    public const string ReplayedHeaderName = "Idempotent-Replayed";

    /// <summary>The longest key accepted.</summary>
    public const int MaxKeyLength = 255;

    /// <summary>Reads the key from the header value: spaces around it dropped, the quotes of a structured-field string
    /// optional. <c>null</c> for an empty key or one over <see cref="MaxKeyLength"/> characters.</summary>
    public static string? ParseKey(string header)
    {
        var key = header.Trim();
        if (key.Length >= 2 && key[0] == '"' && key[^1] == '"')
            key = key[1..^1];
        return key.Length is 0 or > MaxKeyLength ? null : key;
    }

    /// <summary>Lowercase hex SHA-256 of <c>METHOD\ntarget\n</c> followed by the body bytes; the target is the path and
    /// query as received.</summary>
    public static string Fingerprint(string method, string target, ReadOnlySpan<byte> body)
    {
        using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        sha.AppendData(Encoding.UTF8.GetBytes($"{method}\n{target}\n"));
        sha.AppendData(body);
        return Convert.ToHexStringLower(sha.GetHashAndReset());
    }

    /// <summary>The cache key a key is kept under, scoped to the caller: <c>-</c> for a missing tenant or subject.</summary>
    public static string StorageKey(string? tenant, string? subject, string key)
        => $"idempotency:{(string.IsNullOrEmpty(tenant) ? "-" : tenant)}:{(string.IsNullOrEmpty(subject) ? "-" : subject)}:{key}";

    /// <summary>Whether a response with this status is kept for replay; a 5xx or a 429 releases the key instead.</summary>
    public static bool IsKept(int status) => status is < 500 and not 429;
}
