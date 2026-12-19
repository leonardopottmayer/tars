using Pottmayer.Tars.Core.Primitives.Outcomes;

namespace Pottmayer.Tars.Security.Identity.Provider.Abstractions;

/// <summary>The interaction errors of spec/identity-provider.md (the protocol endpoints answer OAuth errors instead).</summary>
public static class IdentityProviderErrors
{
    public static readonly Error InteractionNotFound =
        Error.NotFound("Tars.IdentityProvider.InteractionNotFound", "The interaction is unknown, expired or belongs to another browser.");

    public static readonly Error LoginRequired =
        Error.Unauthorized("Tars.IdentityProvider.LoginRequired", "Sign in before completing the interaction.");

    public static readonly Error InvalidScopes =
        Error.Validation("Tars.IdentityProvider.InvalidScopes", "The consent grants a scope that was not requested.");
}
