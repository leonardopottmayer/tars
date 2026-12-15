using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Passkeys.Abstractions;
using Pottmayer.Tars.Security.Passkeys.Options;

namespace Pottmayer.Tars.Security.Passkeys.DI;

public static class PasskeysOptionsDI
{
    /// <summary>
    /// Binds <see cref="PasskeysOptions"/> from configuration (default section <c>Tars:Security:Passkeys</c>),
    /// validated at startup.
    /// </summary>
    public static OptionsBuilder<PasskeysOptions> AddTarsPasskeysOptions(
        this IHostApplicationBuilder builder,
        string? sectionName = null,
        Action<PasskeysOptions>? configure = null)
    {
        var ob = builder.Services
            .AddOptions<PasskeysOptions>()
            .Bind(builder.Configuration.GetSection(sectionName ?? PasskeysOptions.SectionName))
            .Validate(PasskeysOptionsValidation.Validate, PasskeysOptions.ValidationErrorMessage)
            .ValidateOnStart();

        if (configure is not null)
            ob.Configure(configure);

        return ob;
    }
}
