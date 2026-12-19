using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Identity.Provider.Saml.Options;

namespace Pottmayer.Tars.Security.Identity.Provider.Saml.DI;

public static class SamlOptionsDI
{
    /// <summary>
    /// Binds <see cref="SamlOptions"/> from configuration (default section <c>Tars:Security:IdentityProvider:Saml</c>),
    /// validated at startup.
    /// </summary>
    public static OptionsBuilder<SamlOptions> AddTarsSamlOptions(this IHostApplicationBuilder builder, string? sectionName = null, Action<SamlOptions>? configure = null)
    {
        var ob = builder.Services
            .AddOptions<SamlOptions>()
            .Bind(builder.Configuration.GetSection(sectionName ?? SamlOptions.SectionName))
            .Validate(SamlOptionsValidation.Validate, SamlOptions.ValidationErrorMessage)
            .ValidateOnStart();
        if (configure is not null)
            ob.Configure(configure);
        return ob;
    }
}
