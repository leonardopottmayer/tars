using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Identity.Provider.Options;

namespace Pottmayer.Tars.Security.Identity.Provider.DI;

public static class IdentityProviderOptionsDI
{
    /// <summary>
    /// Binds <see cref="IdentityProviderOptions"/> from configuration (default section
    /// <c>Tars:Security:IdentityProvider</c>), validated at startup.
    /// </summary>
    public static OptionsBuilder<IdentityProviderOptions> AddTarsIdentityProviderOptions(
        this IHostApplicationBuilder builder,
        string? sectionName = null,
        Action<IdentityProviderOptions>? configure = null)
    {
        var ob = builder.Services
            .AddOptions<IdentityProviderOptions>()
            .Bind(builder.Configuration.GetSection(sectionName ?? IdentityProviderOptions.SectionName))
            .Validate(IdentityProviderOptionsValidation.Validate, IdentityProviderOptions.ValidationErrorMessage)
            .ValidateOnStart();

        if (configure is not null)
            ob.Configure(configure);

        return ob;
    }
}
