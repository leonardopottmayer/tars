using Pottmayer.Tars.Core.Primitives.Outcomes;

namespace Pottmayer.Tars.Security.Totp.Abstractions;

/// <summary>The errors of spec/totp.md.</summary>
public static class TotpErrors
{
    public static readonly Error NotEnabled =
        Error.Validation("Tars.Totp.NotEnabled", "The user has no authenticator app enrolled.");

    public static readonly Error AlreadyEnabled =
        Error.Conflict("Tars.Totp.AlreadyEnabled", "The user already has an authenticator app enabled; disable it first.");

    public static readonly Error InvalidCode =
        Error.Unauthorized("Tars.Totp.InvalidCode", "The code is not valid.");
}
