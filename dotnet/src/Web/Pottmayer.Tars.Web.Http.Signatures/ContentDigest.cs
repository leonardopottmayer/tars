using System.Security.Cryptography;

namespace Pottmayer.Tars.Web.Http.Signatures;

/// <summary>The <c>content-digest</c> field (RFC 9530) with <c>sha-256</c> and <c>sha-512</c>.</summary>
public static class ContentDigest
{
    /// <summary>The field value for <paramref name="body"/>: <c>sha-256=:base64:</c>.</summary>
    public static string Compute(string algorithm, ReadOnlySpan<byte> body)
        => $"{algorithm}=:{Convert.ToBase64String(Hash(algorithm, body) ?? throw new NotSupportedException($"The digest algorithm '{algorithm}' is not supported."))}:";

    /// <summary>
    /// Whether <paramref name="fieldValue"/> matches <paramref name="body"/>: it names at least one supported
    /// algorithm, and every supported one matches. Algorithms it doesn't know are ignored.
    /// </summary>
    public static bool Matches(string fieldValue, ReadOnlySpan<byte> body)
    {
        Dictionary<string, object> members;
        try
        {
            members = StructuredFieldReader.ReadDictionary(fieldValue);
        }
        catch (FormatException)
        {
            return false;
        }
        var checkedAny = false;
        foreach (var (algorithm, value) in members)
        {
            var expected = Hash(algorithm, body);
            if (expected is null)
                continue;
            if (value is not byte[] actual || !CryptographicOperations.FixedTimeEquals(expected, actual))
                return false;
            checkedAny = true;
        }
        return checkedAny;
    }

    private static byte[]? Hash(string algorithm, ReadOnlySpan<byte> body) => algorithm switch
    {
        "sha-256" => SHA256.HashData(body),
        "sha-512" => SHA512.HashData(body),
        _ => null,
    };
}
