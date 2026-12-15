using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Caching.Abstractions;
using Pottmayer.Tars.Multitenancy.Abstractions.Context;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Problems;
using Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore.Options;

namespace Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore.Middleware;

/// <summary>
/// Rate limits for the endpoints marked <see cref="TarsRateLimitAttribute"/> (spec/headers.md, "Rate limits"): counts
/// the request in its window, writes the RateLimit fields, and refuses the request past the quota with a 429.
/// </summary>
public sealed class TarsRateLimitingMiddleware
{
    private readonly RequestDelegate _next;
    private readonly ILogger<TarsRateLimitingMiddleware> _logger;

    /// <summary>Creates the middleware.</summary>
    public TarsRateLimitingMiddleware(RequestDelegate next, ILogger<TarsRateLimitingMiddleware> logger)
    {
        _next = next ?? throw new ArgumentNullException(nameof(next));
        _logger = logger ?? throw new ArgumentNullException(nameof(logger));
    }

    /// <summary>Counts the request when its endpoint is under a policy.</summary>
    public async Task InvokeAsync(HttpContext context, ICacheStore cache, IOptionsMonitor<RateLimitingOptions> options)
    {
        var marked = context.GetEndpoint()?.Metadata.GetMetadata<TarsRateLimitAttribute>();
        if (marked is null)
        {
            await _next(context).ConfigureAwait(false);
            return;
        }

        if (!options.CurrentValue.Policies.TryGetValue(marked.Policy, out var policy))
            throw new InvalidOperationException($"No rate limit policy named '{marked.Policy}' is declared in RateLimitingOptions.");

        var nowMs = (context.RequestServices.GetService<TimeProvider>() ?? TimeProvider.System).GetUtcNow().ToUnixTimeMilliseconds();
        var windowStart = RateLimitRules.WindowStart(nowMs, policy.Window);
        var reset = RateLimitRules.Reset(nowMs, policy.Window);
        var partition = policy.Partition?.Invoke(context) ?? DefaultPartition(context);

        long count;
        try
        {
            count = await cache.IncrementAsync(
                RateLimitRules.CounterKey(marked.Policy, partition, windowStart),
                new CacheEntryOptions(TimeSpan.FromSeconds(reset)),
                context.RequestAborted).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Fail open: an outage of the cache does not take the API down.
            _logger.LogWarning(ex, "Rate limit policy '{Policy}' could not count the request; it goes through.", marked.Policy);
            await _next(context).ConfigureAwait(false);
            return;
        }

        var headers = context.Response.Headers;
        headers[RateLimitRules.PolicyHeaderName] = RateLimitRules.PolicyField(marked.Policy, policy.Quota, policy.Window);
        headers[RateLimitRules.RateLimitHeaderName] = RateLimitRules.RateLimitField(marked.Policy, policy.Quota, count, reset);

        if (count <= policy.Quota)
        {
            await _next(context).ConfigureAwait(false);
            return;
        }

        headers.RetryAfter = reset.ToString(System.Globalization.CultureInfo.InvariantCulture);
        await new HttpProblemResult(new HttpProblem
        {
            Title = ReasonPhrases.GetReasonPhrase(StatusCodes.Status429TooManyRequests),
            Status = StatusCodes.Status429TooManyRequests,
            Code = TarsErrorCodes.RateLimited,
            Detail = $"Too many requests; try again in {reset} seconds.",
        }).ExecuteAsync(context).ConfigureAwait(false);
    }

    private static string DefaultPartition(HttpContext context)
    {
        var tenant = context.RequestServices.GetService<ITenantContextAccessor>()?.Current is { IsResolved: true } t ? t.TenantKey : null;
        var user = context.User;
        var subject = user.Identity?.IsAuthenticated == true ? user.FindFirst("sub")?.Value ?? user.FindFirst(ClaimTypes.NameIdentifier)?.Value : null;
        return RateLimitRules.Partition(tenant, subject, context.Connection.RemoteIpAddress?.ToString());
    }
}
