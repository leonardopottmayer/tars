using System.Security.Cryptography;
using System.Text;

namespace Pottmayer.Tars.Security.Totp;

/// <summary>The fixed rules of spec/totp.md, shared by the service and by applications that need one of them.</summary>
public static class TotpRules
{
    /// <summary>The seconds of one step.</summary>
    public const int Period = 30;

    private const string Base32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

    /// <summary>The step of an instant: unix seconds / 30, rounded down.</summary>
    public static long StepAt(DateTimeOffset instant) => (long)Math.Floor(instant.ToUnixTimeSeconds() / (double)Period);

    /// <summary>The context a user's secret is encrypted with: <c>tars.totp.{userId}</c>.</summary>
    public static string ProtectionContext(string userId) => $"tars.totp.{userId}";

    /// <summary>The <c>otpauth://</c> URI for an authenticator app (Google's Key Uri Format).</summary>
    public static string EnrollmentUri(string secret, string issuer, string accountName)
    {
        var i = Uri.EscapeDataString(issuer);
        return $"otpauth://totp/{i}:{Uri.EscapeDataString(accountName)}?secret={secret}&issuer={i}&algorithm=SHA1&digits=6&period={Period}";
    }

    /// <summary>A code without spaces; it is a TOTP when the result is 6 digits.</summary>
    public static string NormalizeCode(string code) => string.Concat(code.Where(c => !char.IsWhiteSpace(c)));

    /// <summary>Whether a normalized code has the shape of a TOTP: exactly 6 ASCII digits.</summary>
    public static bool IsTotpShaped(string normalized) => normalized.Length == 6 && normalized.All(char.IsAsciiDigit);

    /// <summary>A new recovery code: 10 Base32 characters, shown as <c>XXXXX-XXXXX</c>.</summary>
    public static string NewRecoveryCode()
    {
        var chars = RandomNumberGenerator.GetItems<char>(Base32Alphabet, 10);
        return $"{new string(chars, 0, 5)}-{new string(chars, 5, 5)}";
    }

    /// <summary>A recovery code as stored: lowercase hex SHA-256 of its uppercase form without <c>-</c> and spaces.</summary>
    public static string HashRecoveryCode(string code)
    {
        var normalized = string.Concat(code.Where(c => c != '-' && !char.IsWhiteSpace(c))).ToUpperInvariant();
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(normalized)));
    }
}
