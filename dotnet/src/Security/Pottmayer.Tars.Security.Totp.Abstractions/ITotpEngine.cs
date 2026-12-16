namespace Pottmayer.Tars.Security.Totp.Abstractions;

/// <summary>
/// The RFC 6238 arithmetic, implemented by an adapter over a library (or our own): a Base32 secret and the code of a
/// step, with SHA-1 and 6 digits. Everything else (the window, replay, recovery codes, storage) is the service's, so
/// an engine only writes these two.
/// </summary>
public interface ITotpEngine
{
    /// <summary>A new secret: 20 random bytes in Base32, uppercase, without padding (spec/totp.md).</summary>
    string GenerateSecret();

    /// <summary>The 6-digit code of <paramref name="step"/> (unix seconds / 30) for a Base32 secret.</summary>
    string ComputeCode(string secret, long step);
}
