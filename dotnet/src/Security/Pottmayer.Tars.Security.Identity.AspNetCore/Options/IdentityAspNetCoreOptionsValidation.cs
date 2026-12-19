namespace Pottmayer.Tars.Security.Identity.AspNetCore.Options;

/// <summary>
/// Validates <see cref="IdentityAspNetCoreOptions"/>.
/// </summary>
internal static class IdentityAspNetCoreOptionsValidation
{
    /// <summary>
    /// Validates the given options.
    /// </summary>
    /// <param name="options">The options to validate.</param>
    /// <returns>True if valid; otherwise false.</returns>
    public static bool Validate(IdentityAspNetCoreOptions options)
        => options is not null
           && options.Jwt is not null
           && options.Cookie is not null
           && options.RefreshToken is not null
           && options.TokenDelivery is not null
           && options.ApiKey is not null
           && options.Endpoints is not null
           && options.MagicLink is not null
           && options.ProtectedResource is not null
           && (string.IsNullOrEmpty(options.ProtectedResource.Resource)
               || (Uri.TryCreate(options.ProtectedResource.Resource, UriKind.Absolute, out var resource) && resource.Scheme == Uri.UriSchemeHttps
                   && options.ProtectedResource.AuthorizationServers.Count > 0));
}
