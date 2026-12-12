using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Identity.Abstractions.Contracts;
using Pottmayer.Tars.Security.Identity.AspNetCore.Options;
using Pottmayer.Tars.Security.Identity.Jwt;
using Pottmayer.Tars.Security.Identity.Options;

namespace Pottmayer.Tars.Security.Identity.AspNetCore.DI;

internal sealed class ConfigureJwtBearerFromIdentityOptions : IConfigureNamedOptions<JwtBearerOptions>
{
    private readonly IOptionsMonitor<SecurityIdentityOptions> _identityOptionsMonitor;
    private readonly IOptionsMonitor<IdentityAspNetCoreOptions> _identityAspNetCoreOptionsMonitor;

    // Warn about missing revocation once per process, not on every validated token.
    private static int _missingRevocationWarned;

    public ConfigureJwtBearerFromIdentityOptions(
        IOptionsMonitor<SecurityIdentityOptions> identityOptionsMonitor,
        IOptionsMonitor<IdentityAspNetCoreOptions> identityAspNetCoreOptionsMonitor)
    {
        _identityOptionsMonitor = identityOptionsMonitor ?? throw new ArgumentNullException(nameof(identityOptionsMonitor));
        _identityAspNetCoreOptionsMonitor = identityAspNetCoreOptionsMonitor ?? throw new ArgumentNullException(nameof(identityAspNetCoreOptionsMonitor));
    }

    public void Configure(string? name, JwtBearerOptions options)
    {
        if (name != IdentityJwtBearerExtensions.DefaultJwtScheme)
            return;

        var jwt = _identityOptionsMonitor.CurrentValue.Jwt;
        if (jwt is null)
            return;

        options.TokenValidationParameters = JwtKeys.ValidationParameters(jwt);

        // A service that only verifies: the handler reads the issuer's discovery document and JWKS,
        // caches them and refetches on an unknown kid.
        if (!JwtKeys.HasLocalKeys(jwt))
        {
            if (string.IsNullOrWhiteSpace(jwt.Authority))
                return;
            options.Authority = jwt.Authority;
        }

        options.RequireHttpsMetadata = _identityAspNetCoreOptionsMonitor.CurrentValue.Jwt.RequireHttpsMetadata;

        options.Events ??= new JwtBearerEvents();
        var existingOnTokenValidated = options.Events.OnTokenValidated;
        options.Events.OnTokenValidated = async ctx =>
        {
            if (existingOnTokenValidated is not null)
                await existingOnTokenValidated(ctx).ConfigureAwait(false);

            if (ctx.Result?.Failure is not null)
                return;

            var revocation = ctx.HttpContext.RequestServices.GetService(typeof(ITokenRevocationService)) as ITokenRevocationService;
            if (revocation is null)
            {
                if (Interlocked.Exchange(ref _missingRevocationWarned, 1) == 0)
                    ctx.HttpContext.RequestServices.GetService<ILoggerFactory>()
                        ?.CreateLogger<ConfigureJwtBearerFromIdentityOptions>()
                        .LogWarning("No ITokenRevocationService is registered: revoked access tokens and signed-out sessions stay valid until they expire. Register one with AddTarsIdentityTokenRevocationService.");
                return;
            }

            var jti = ctx.Principal?.FindFirst("jti")?.Value;
            if (!string.IsNullOrEmpty(jti))
            {
                var isRevoked = await revocation.IsRevokedAsync(jti, ctx.HttpContext.RequestAborted).ConfigureAwait(false);
                if (isRevoked)
                {
                    ctx.Fail("Token has been revoked.");
                    return;
                }
            }

            var sv = ctx.Principal?.FindFirst("sv")?.Value;
            var sub = ctx.Principal?.FindFirst("sub")?.Value ?? ctx.Principal?.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value;
            if (!string.IsNullOrEmpty(sv) && long.TryParse(sv, out var sessionVersion) && !string.IsNullOrEmpty(sub))
            {
                var currentSv = await revocation.GetSessionVersionAsync(sub, ctx.HttpContext.RequestAborted).ConfigureAwait(false);
                if (sessionVersion < currentSv)
                    ctx.Fail("Token has been revoked.");
            }
        };
    }

    public void Configure(JwtBearerOptions options) => Configure(IdentityJwtBearerExtensions.DefaultJwtScheme, options);
}
