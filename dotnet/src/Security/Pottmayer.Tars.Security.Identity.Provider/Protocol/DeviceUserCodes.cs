using System.Security.Cryptography;

namespace Pottmayer.Tars.Security.Identity.Provider.Protocol;

/// <summary>Device flow user codes (RFC 8628, section 6.1): 8 characters with no vowels, shown as <c>XXXX-XXXX</c>.</summary>
public static class DeviceUserCodes
{
    public const string Alphabet = "BCDFGHJKLMNPQRSTVWXZ";
    public const int Length = 8;

    /// <summary>A new random code, without the dash.</summary>
    public static string Generate() => RandomNumberGenerator.GetString(Alphabet, Length);

    /// <summary>The code as shown: a dash in the middle.</summary>
    public static string Display(string code) => code.Length == Length ? $"{code[..4]}-{code[4..]}" : code;

    /// <summary>What the user typed, uppercased with everything outside the alphabet removed.</summary>
    public static string Normalize(string input)
        => string.Concat(input.ToUpperInvariant().Where(c => Alphabet.Contains(c)));
}
