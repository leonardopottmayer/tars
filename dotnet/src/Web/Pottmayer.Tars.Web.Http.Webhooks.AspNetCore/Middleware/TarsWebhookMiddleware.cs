using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Security.Signatures.Abstractions;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Extensions;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.AspNetCore.Options;

namespace Pottmayer.Tars.Web.Http.Webhooks.AspNetCore.Middleware;

/// <summary>
/// Receives webhooks on the endpoints marked <see cref="TarsWebhookAttribute"/> (spec/webhooks.md, "Receiving"):
/// verifies the raw body and headers with the source's scheme, answers a failure <c>401</c> with Problem Details,
/// claims the <c>webhook-id</c> so a duplicate is answered <c>204</c> unprocessed, and gives the claim up when the
/// endpoint fails, so the sender's retry is processed. The endpoint reads the body as usual.
/// </summary>
public sealed class TarsWebhookMiddleware(RequestDelegate next)
{
    /// <summary>Runs the request through webhook verification when its endpoint asks for it.</summary>
    public async Task InvokeAsync(HttpContext context, IWebhookDuplicateStore duplicates, IOptionsMonitor<WebhookSourceOptions> sources)
    {
        var webhook = context.GetEndpoint()?.Metadata.GetMetadata<TarsWebhookAttribute>();
        if (webhook is null)
        {
            await next(context).ConfigureAwait(false);
            return;
        }

        var ct = context.RequestAborted;
        var source = sources.Get(webhook.Source);
        var incoming = await ReadAsync(context, ct).ConfigureAwait(false);
        var verified = await VerifyAsync(context.RequestServices, webhook.Source, source, incoming, ct).ConfigureAwait(false);
        if (verified.IsFailure)
        {
            await verified.ToHttpResult(context.RequestServices.GetRequiredService<IHttpErrorMapper>()).ExecuteAsync(context).ConfigureAwait(false);
            return;
        }

        var id = incoming.Header(WebhookHeaders.Id)!; // both schemes sign webhook-id, so a verified webhook has one
        if (!await duplicates.TryClaimAsync(webhook.Source, id, ct).ConfigureAwait(false))
        {
            context.Response.StatusCode = StatusCodes.Status204NoContent;
            return;
        }

        try
        {
            await next(context).ConfigureAwait(false);
        }
        catch
        {
            await duplicates.ReleaseAsync(webhook.Source, id, CancellationToken.None).ConfigureAwait(false);
            throw;
        }

        if (context.Response.StatusCode is < 200 or > 299)
            await duplicates.ReleaseAsync(webhook.Source, id, CancellationToken.None).ConfigureAwait(false);
    }

    private static async ValueTask<Result> VerifyAsync(
        IServiceProvider services, string name, WebhookSourceOptions source, IncomingWebhook incoming, CancellationToken ct)
    {
        switch (source.Scheme)
        {
            case WebhookScheme.StandardWebhooks:
                if (source.Keys.Length == 0)
                    throw new InvalidOperationException($"The webhook source '{name}' has no keys: register it with AddTarsWebhookSource.");
                return Required<IStandardWebhookVerifier>(services, "AddTarsStandardWebhookVerifier")
                    .Verify(incoming, new StandardWebhookKeys(source.Keys, source.EndpointId));
            case WebhookScheme.HttpSignatures:
                return await Required<IHttpSignatureWebhookVerifier>(services, "AddTarsHttpSignatureWebhookVerifier")
                    .VerifyAsync(incoming, services.GetKeyedService<ISignatureKeyResolver>(name), ct).ConfigureAwait(false);
            default:
                throw new NotSupportedException($"Unknown webhook scheme {source.Scheme}.");
        }
    }

    // The request as the sender signed it: the raw target (path and query before decoding) and the raw body.
    private static async Task<IncomingWebhook> ReadAsync(HttpContext context, CancellationToken ct)
    {
        var request = context.Request;
        request.EnableBuffering();
        using var body = new MemoryStream();
        await request.Body.CopyToAsync(body, ct).ConfigureAwait(false);
        request.Body.Position = 0;

        var target = context.Features.Get<IHttpRequestFeature>()?.RawTarget is { Length: > 0 } raw && raw.StartsWith('/')
            ? raw
            : $"{request.PathBase}{request.Path}{request.QueryString}";
        var headers = request.Headers.SelectMany(h => h.Value.Select(v => new KeyValuePair<string, string>(h.Key, v ?? ""))).ToList();
        return new IncomingWebhook(request.Method, $"{request.Scheme}://{request.Host}{target}", headers, body.ToArray());
    }

    private static T Required<T>(IServiceProvider services, string registration) where T : class
        => services.GetService<T>() ?? throw new InvalidOperationException($"No {typeof(T).Name} is registered: call {registration}().");
}
