namespace Pottmayer.Tars.Security.Passkeys.Abstractions;

/// <summary>The relying party, bound from <c>Tars:Security:Passkeys</c>.</summary>
public sealed class PasskeysOptions
{
    public const string SectionName = "Tars:Security:Passkeys";

    public const string ValidationErrorMessage =
        "Invalid PasskeysOptions. RpId and RpName are required, Origins needs at least one absolute http(s) origin, and CeremonyLifetime and Timeout must be positive.";

    /// <summary>The domain the passkeys belong to (<c>localhost</c>, <c>example.com</c>). A passkey works only there.</summary>
    public string RpId { get; set; } = string.Empty;

    /// <summary>The name the device shows.</summary>
    public string RpName { get; set; } = string.Empty;

    /// <summary>Full origins accepted in responses (<c>https://example.com</c>, <c>http://localhost:5173</c>).</summary>
    public List<string> Origins { get; set; } = [];

    /// <summary>How long an open ceremony waits for the browser's response.</summary>
    public TimeSpan CeremonyLifetime { get; set; } = TimeSpan.FromMinutes(5);

    /// <summary>The timeout sent to the browser.</summary>
    public TimeSpan Timeout { get; set; } = TimeSpan.FromSeconds(60);
}
