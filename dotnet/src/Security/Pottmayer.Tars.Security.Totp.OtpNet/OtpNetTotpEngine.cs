using OtpNet;
using Pottmayer.Tars.Security.Totp.Abstractions;

namespace Pottmayer.Tars.Security.Totp.OtpNet;

/// <summary><see cref="ITotpEngine"/> over Otp.NET: SHA-1, 6 digits, 30-second steps.</summary>
public sealed class OtpNetTotpEngine : ITotpEngine
{
    private const int SecretBytes = 20;
    private const int Period = 30;

    public string GenerateSecret() => Base32Encoding.ToString(KeyGeneration.GenerateRandomKey(SecretBytes)).TrimEnd('=');

    public string ComputeCode(string secret, long step)
        => new global::OtpNet.Totp(Base32Encoding.ToBytes(secret), step: Period).ComputeTotp(DateTimeOffset.FromUnixTimeSeconds(step * Period).UtcDateTime);
}
