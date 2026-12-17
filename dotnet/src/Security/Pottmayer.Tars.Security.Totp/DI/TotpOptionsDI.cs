using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Totp.Abstractions;
using Pottmayer.Tars.Security.Totp.Options;

namespace Pottmayer.Tars.Security.Totp.DI;

public static class TotpOptionsDI
{
    /// <summary>
    /// Binds <see cref="TotpOptions"/> from configuration (default section <c>Tars:Security:Totp</c>), validated at
    /// startup.
    /// </summary>
    public static OptionsBuilder<TotpOptions> AddTarsTotpOptions(
        this IHostApplicationBuilder builder,
        string? sectionName = null,
        Action<TotpOptions>? configure = null)
    {
        var ob = builder.Services
            .AddOptions<TotpOptions>()
            .Bind(builder.Configuration.GetSection(sectionName ?? TotpOptions.SectionName))
            .Validate(TotpOptionsValidation.Validate, TotpOptions.ValidationErrorMessage)
            .ValidateOnStart();
        if (configure is not null)
            ob.Configure(configure);
        return ob;
    }
}
