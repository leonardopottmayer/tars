namespace Pottmayer.Tars.Security.Totp.Abstractions;

/// <summary>TOTP settings, bound from <c>Tars:Security:Totp</c>.</summary>
public sealed class TotpOptions
{
    public const string SectionName = "Tars:Security:Totp";
    public const string ValidationErrorMessage =
        "Invalid TotpOptions. Issuer is required and RecoveryCodeCount must be between 1 and 100.";

    /// <summary>The application's name, as authenticator apps show it.</summary>
    public string Issuer { get; set; } = string.Empty;

    /// <summary>How many recovery codes are issued at once.</summary>
    public int RecoveryCodeCount { get; set; } = 10;
}
