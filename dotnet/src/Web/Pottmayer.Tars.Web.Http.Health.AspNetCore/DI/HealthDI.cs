using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Diagnostics.HealthChecks;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace Pottmayer.Tars.Web.Http.Health.AspNetCore.DI;

/// <summary>
/// Health checks (spec/health.md) on ASP.NET Core's own: register checks with <see cref="AddTarsHealthChecks"/> (any
/// <see cref="IHealthCheck"/>, Tars's or the market's), and map <c>/health/live</c> and <c>/health/ready</c> with
/// <see cref="MapTarsHealthChecks"/>.
/// </summary>
public static class HealthDI
{
    /// <summary>The time a check gets before it counts as failed, when its registration sets none.</summary>
    public static readonly TimeSpan DefaultTimeout = TimeSpan.FromSeconds(5);

    /// <summary>Adds ASP.NET Core's health checks, giving every check without a timeout of its own the spec's 5 seconds.</summary>
    public static IHealthChecksBuilder AddTarsHealthChecks(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.PostConfigure<HealthCheckServiceOptions>(o =>
        {
            foreach (var registration in o.Registrations.Where(r => r.Timeout == Timeout.InfiniteTimeSpan))
                registration.Timeout = DefaultTimeout;
        });
        return services.AddHealthChecks();
    }

    /// <summary>
    /// Maps liveness (no checks) and readiness (every check), anonymous. <paramref name="responseWriter"/> replaces the
    /// health+json body, for ASP.NET Core's plain text or an answer of your own; the status codes stay 200 and 503.
    /// </summary>
    public static IEndpointRouteBuilder MapTarsHealthChecks(
        this IEndpointRouteBuilder endpoints,
        string livePath = "/health/live",
        string readyPath = "/health/ready",
        Func<HttpContext, HealthReport, Task>? responseWriter = null)
    {
        ArgumentNullException.ThrowIfNull(endpoints);
        endpoints.MapHealthChecks(livePath, Options(_ => false, responseWriter)).AllowAnonymous();
        endpoints.MapHealthChecks(readyPath, Options(_ => true, responseWriter)).AllowAnonymous();
        return endpoints;
    }

    private static HealthCheckOptions Options(Func<HealthCheckRegistration, bool> predicate, Func<HttpContext, HealthReport, Task>? writer) => new()
    {
        Predicate = predicate,
        ResponseWriter = writer ?? HealthResponse.WriteAsync,
        ResultStatusCodes =
        {
            [HealthStatus.Healthy] = StatusCodes.Status200OK,
            [HealthStatus.Degraded] = StatusCodes.Status200OK,
            [HealthStatus.Unhealthy] = StatusCodes.Status503ServiceUnavailable,
        },
    };
}
