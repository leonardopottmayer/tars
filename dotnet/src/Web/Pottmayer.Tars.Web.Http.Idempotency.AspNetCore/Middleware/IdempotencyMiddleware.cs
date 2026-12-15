using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Caching.Abstractions;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Multitenancy.Abstractions.Context;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Extensions;
using Pottmayer.Tars.Web.Http.Idempotency.AspNetCore.Options;

namespace Pottmayer.Tars.Web.Http.Idempotency.AspNetCore.Middleware;

/// <summary>
/// Idempotency-Key for the endpoints marked <see cref="IdempotentAttribute"/> (spec/headers.md, "Idempotency"):
/// claims the key in the cache, runs the endpoint once, keeps its response and replays it to a retry.
/// </summary>
public sealed class TarsIdempotencyMiddleware
{
    private readonly RequestDelegate _next;

    /// <summary>Creates the middleware.</summary>
    public TarsIdempotencyMiddleware(RequestDelegate next)
    {
        _next = next ?? throw new ArgumentNullException(nameof(next));
    }

    /// <summary>Runs the request through Idempotency-Key when its endpoint asks for it.</summary>
    public async Task InvokeAsync(HttpContext context, ICacheStore cache, IOptionsMonitor<IdempotencyOptions> options)
    {
        var idempotent = context.GetEndpoint()?.Metadata.GetMetadata<IdempotentAttribute>();
        if (idempotent is null)
        {
            await _next(context).ConfigureAwait(false);
            return;
        }

        if (!context.Request.Headers.TryGetValue(IdempotencyRules.HeaderName, out var header))
        {
            if (idempotent.Required)
                await RefuseAsync(context, Error.Validation(IdempotencyErrors.KeyMissing, "This endpoint requires an Idempotency-Key header.")).ConfigureAwait(false);
            else
                await _next(context).ConfigureAwait(false);
            return;
        }

        var key = IdempotencyRules.ParseKey(header.ToString());
        if (key is null)
        {
            await RefuseAsync(context, Error.Validation(IdempotencyErrors.KeyInvalid, $"The Idempotency-Key must have 1 to {IdempotencyRules.MaxKeyLength} characters.")).ConfigureAwait(false);
            return;
        }

        var ct = context.RequestAborted;
        var settings = options.CurrentValue;
        var storageKey = IdempotencyRules.StorageKey(Tenant(context), Subject(context.User), key);
        var fingerprint = IdempotencyRules.Fingerprint(context.Request.Method, Target(context), await ReadBodyAsync(context.Request, ct).ConfigureAwait(false));

        // A claim that expires between our two calls is taken again, once.
        for (var attempt = 0; ; attempt++)
        {
            if (await cache.SetIfAbsentAsync(storageKey, new IdempotencyRecord(fingerprint), new CacheEntryOptions(settings.ClaimTimeout), ct).ConfigureAwait(false))
                break;

            var stored = await cache.TryGetAsync<IdempotencyRecord>(storageKey, ct).ConfigureAwait(false);
            if (!stored.Found || stored.Value is null)
            {
                if (attempt == 0) continue;
                await RefuseInProgressAsync(context).ConfigureAwait(false);
                return;
            }

            var record = stored.Value;
            if (record.Fingerprint != fingerprint)
                await RefuseAsync(context, Error.Business(IdempotencyErrors.KeyReused, "This Idempotency-Key was used for another request.")).ConfigureAwait(false);
            else if (record.Status is null)
                await RefuseInProgressAsync(context).ConfigureAwait(false);
            else
                await ReplayAsync(context, record).ConfigureAwait(false);
            return;
        }

        await RunAndKeepAsync(context, cache, storageKey, fingerprint, settings.Retention).ConfigureAwait(false);
    }

    private async Task RunAndKeepAsync(HttpContext context, ICacheStore cache, string storageKey, string fingerprint, TimeSpan retention)
    {
        var original = context.Response.Body;
        using var buffer = new MemoryStream();
        context.Response.Body = buffer;
        try
        {
            await _next(context).ConfigureAwait(false);
        }
        catch
        {
            await cache.RemoveAsync(storageKey, CancellationToken.None).ConfigureAwait(false);
            throw;
        }
        finally
        {
            context.Response.Body = original;
        }

        var response = context.Response;
        var body = buffer.ToArray();
        if (IdempotencyRules.IsKept(response.StatusCode))
        {
            var record = new IdempotencyRecord(fingerprint, response.StatusCode, response.ContentType, response.Headers.Location.ToString() is { Length: > 0 } location ? location : null, body);
            await cache.SetAsync(storageKey, record, new CacheEntryOptions(retention), CancellationToken.None).ConfigureAwait(false);
        }
        else
        {
            await cache.RemoveAsync(storageKey, CancellationToken.None).ConfigureAwait(false);
        }

        await original.WriteAsync(body, context.RequestAborted).ConfigureAwait(false);
    }

    private static async Task ReplayAsync(HttpContext context, IdempotencyRecord record)
    {
        var response = context.Response;
        response.StatusCode = record.Status!.Value;
        response.ContentType = record.ContentType;
        if (record.Location is not null)
            response.Headers.Location = record.Location;
        response.Headers[IdempotencyRules.ReplayedHeaderName] = "true";
        if (record.Body is { Length: > 0 } body)
            await response.Body.WriteAsync(body, context.RequestAborted).ConfigureAwait(false);
    }

    private static async Task<byte[]> ReadBodyAsync(HttpRequest request, CancellationToken ct)
    {
        request.EnableBuffering();
        using var body = new MemoryStream();
        await request.Body.CopyToAsync(body, ct).ConfigureAwait(false);
        request.Body.Position = 0;
        return body.ToArray();
    }

    // The target as the client sent it: path and query, before any decoding.
    private static string Target(HttpContext context)
        => context.Features.Get<IHttpRequestFeature>()?.RawTarget is { Length: > 0 } raw
            ? raw
            : $"{context.Request.PathBase}{context.Request.Path}{context.Request.QueryString}";

    private static string? Tenant(HttpContext context)
        => context.RequestServices.GetService<ITenantContextAccessor>()?.Current is { IsResolved: true } tenant ? tenant.TenantKey : null;

    // The subject: "sub", or NameIdentifier, where the JWT handler maps it by default.
    private static string? Subject(ClaimsPrincipal user)
        => user.Identity?.IsAuthenticated == true ? user.FindFirst("sub")?.Value ?? user.FindFirst(ClaimTypes.NameIdentifier)?.Value : null;

    private static Task RefuseInProgressAsync(HttpContext context)
        => RefuseAsync(context, Error.Conflict(IdempotencyErrors.InProgress, "A request with this Idempotency-Key is still running."));

    private static Task RefuseAsync(HttpContext context, Error error)
        => Result.Failure(error)
            .ToHttpResult(context.RequestServices.GetRequiredService<IHttpErrorMapper>())
            .ExecuteAsync(context);
}

/// <summary>What the cache holds for a key: the request's fingerprint, and once it answered, the response to replay.</summary>
internal sealed record IdempotencyRecord(string Fingerprint, int? Status = null, string? ContentType = null, string? Location = null, byte[]? Body = null);
