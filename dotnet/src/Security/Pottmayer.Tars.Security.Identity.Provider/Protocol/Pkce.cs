using System.Security.Cryptography;
using System.Text;
using Microsoft.IdentityModel.Tokens;

namespace Pottmayer.Tars.Security.Identity.Provider.Protocol;

/// <summary>PKCE (RFC 7636) with <c>S256</c>, the only method spec/identity-provider.md accepts.</summary>
public static class Pkce
{
    public const string S256 = "S256";

    /// <summary>Whether the verifier is 43 to 128 characters of <c>A-Z a-z 0-9 - . _ ~</c>.</summary>
    public static bool IsValidVerifier(string? verifier)
        => verifier is { Length: >= 43 and <= 128 } && verifier.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '.' or '_' or '~');

    /// <summary>BASE64URL(SHA-256(ASCII(verifier))).</summary>
    public static string Challenge(string verifier)
        => Base64UrlEncoder.Encode(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));

    /// <summary>Whether the verifier is valid and answers the challenge, compared in constant time.</summary>
    public static bool Verify(string? verifier, string challenge)
        => IsValidVerifier(verifier)
           && CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(Challenge(verifier!)), Encoding.ASCII.GetBytes(challenge));
}
