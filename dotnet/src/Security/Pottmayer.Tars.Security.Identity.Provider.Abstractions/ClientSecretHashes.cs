using System.Security.Cryptography;
using System.Text;

namespace Pottmayer.Tars.Security.Identity.Provider.Abstractions;

/// <summary>
/// How a client secret is stored: <c>sha256:</c> and the lowercase hex SHA-256 of its UTF-8. A secret the provider
/// issues has 256 random bits, so a fast hash is enough; it is never stored in the clear.
/// </summary>
public static class ClientSecretHashes
{
    public static string Hash(string secret)
        => "sha256:" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(secret)));

    /// <summary>Whether <paramref name="secret"/> is the one <paramref name="hash"/> was made from, in constant time.</summary>
    public static bool Verify(string secret, string? hash)
        => hash is not null && CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(Hash(secret)), Encoding.ASCII.GetBytes(hash));
}
