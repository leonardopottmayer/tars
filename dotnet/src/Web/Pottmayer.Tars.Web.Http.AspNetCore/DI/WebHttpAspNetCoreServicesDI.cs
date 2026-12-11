using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Core.Primitives.Json;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Filters;
using Pottmayer.Tars.Web.Http.AspNetCore.Problems;
using Pottmayer.Tars.Web.Http.Options;

namespace Pottmayer.Tars.Web.Http.AspNetCore.DI;

/// <summary>
/// Provides granular dependency injection registrations for ASP.NET Core HTTP services.
/// </summary>
public static class WebHttpAspNetCoreServicesDI
{
    /// <summary>Registers the MVC response-wrapper result filter.</summary>
    /// <param name="services">The service collection to update.</param>
    /// <returns>The updated service collection.</returns>
    public static IServiceCollection AddTarsResponseWrapperResultFilter(this IServiceCollection services)
    {
        services.TryAddScoped<ResponseWrapperResultFilter>();
        return services;
    }

    /// <summary>Registers the Minimal API response-wrapper endpoint filter.</summary>
    /// <param name="services">The service collection to update.</param>
    /// <returns>The updated service collection.</returns>
    public static IServiceCollection AddTarsResponseWrapperEndpointFilter(this IServiceCollection services)
    {
        services.TryAddScoped<ResponseWrapperEndpointFilter>();
        return services;
    }

    /// <summary>Registers the MVC options setup that applies the response-wrapper filter globally.</summary>
    /// <param name="services">The service collection to update.</param>
    /// <returns>The updated service collection.</returns>
    public static IServiceCollection AddTarsResponseWrapperMvcOptionsSetup(this IServiceCollection services)
    {
        services.TryAddSingleton<IConfigureOptions<MvcOptions>, ResponseWrapperMvcOptionsSetup>();
        return services;
    }

    /// <summary>Registers the Tars MVC exception filter.</summary>
    /// <param name="services">The service collection to update.</param>
    /// <returns>The updated service collection.</returns>
    public static IServiceCollection AddTarsExceptionFilter(this IServiceCollection services)
    {
        services.TryAddScoped<HttpExceptionFilter>();
        return services;
    }

    /// <summary>
    /// Registers ASP.NET Core's problem details service (used by <c>UseExceptionHandler</c> and
    /// <c>UseStatusCodePages</c>) with the spec's extensions: a <c>code</c> from the status when the
    /// problem has none, and <c>traceId</c> when <see cref="Http.Options.WebHttpOptions.IncludeTraceId"/> is on.
    /// </summary>
    public static IServiceCollection AddTarsProblemDetails(this IServiceCollection services)
    {
        services.AddProblemDetails(options =>
        {
            options.CustomizeProblemDetails = ctx =>
            {
                var status = ctx.ProblemDetails.Status ?? ctx.HttpContext.Response.StatusCode;
                ctx.ProblemDetails.Extensions.TryAdd("code", CodeForStatus(status));

                if (ctx.HttpContext.RequestServices.GetService<IOptionsMonitor<WebHttpOptions>>()?.CurrentValue.IncludeTraceId == true)
                    ctx.ProblemDetails.Extensions["traceId"] = HttpProblemResult.TraceIdOf(ctx.HttpContext);
            };
        });
        return services;
    }

    /// <summary>
    /// Answers an invalid model state (<c>[ApiController]</c>) with the spec's Problem Details:
    /// 400, <c>Tars.Validation</c>, and one <c>errors</c> entry per message, with a JSON Pointer.
    /// </summary>
    public static IServiceCollection AddTarsValidationProblemResponse(this IServiceCollection services)
    {
        services.Configure<ApiBehaviorOptions>(options =>
            options.InvalidModelStateResponseFactory = context =>
            {
                var mapper = context.HttpContext.RequestServices.GetRequiredService<IHttpErrorMapper>();
                var mapped = mapper.Map(Error.Validation(TarsErrorCodes.Validation, string.Empty));

                return new HttpProblemResult(new HttpProblem
                {
                    Title  = mapped.Title,
                    Status = mapped.Status,
                    Detail = mapped.Detail,
                    Code   = mapped.Code,
                    Errors = context.ModelState
                        .SelectMany(entry => entry.Value!.Errors.Select(e =>
                            new HttpProblemError(HttpProblemError.PointerFor(entry.Key), e.ErrorMessage)))
                        .ToList()
                });
            });
        return services;
    }

    /// <summary>
    /// Applies the spec's JSON conventions (<see cref="TarsJson"/>) to the options ASP.NET Core uses to
    /// read and write bodies, for Minimal APIs and for controllers. Change any piece afterwards with
    /// <c>ConfigureHttpJsonOptions</c> / <c>AddJsonOptions</c>.
    /// </summary>
    public static IServiceCollection AddTarsJsonConventions(this IServiceCollection services)
    {
        services.ConfigureHttpJsonOptions(options => TarsJson.Apply(options.SerializerOptions));
        services.Configure<JsonOptions>(options => TarsJson.Apply(options.JsonSerializerOptions));
        return services;
    }

    private static string CodeForStatus(int status) => status switch
    {
        400 => TarsErrorCodes.Validation,
        401 => TarsErrorCodes.Unauthorized,
        403 => TarsErrorCodes.Forbidden,
        404 => TarsErrorCodes.NotFound,
        409 => TarsErrorCodes.Conflict,
        422 => TarsErrorCodes.Business,
        429 => TarsErrorCodes.RateLimited,
        >= 500 => TarsErrorCodes.InternalServerError,
        _ => TarsErrorCodes.HttpError
    };
}
