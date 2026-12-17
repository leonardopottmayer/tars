using Microsoft.Extensions.Options;
using Pottmayer.Tars.Caching.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Options;

namespace Pottmayer.Tars.Web.Http.Webhooks.Receiving;

/// <summary>
/// <see cref="IWebhookDuplicateStore"/> over the Tars <see cref="ICacheStore"/> (memory, or Redis across instances):
/// a claim is one <c>SetIfAbsent</c> kept for <see cref="WebhooksOptions.DuplicateRetention"/>.
/// </summary>
public sealed class CacheWebhookDuplicateStore(ICacheStore cache, IOptions<WebhooksOptions> options) : IWebhookDuplicateStore
{
    public ValueTask<bool> TryClaimAsync(string source, string webhookId, CancellationToken cancellationToken = default)
        => cache.SetIfAbsentAsync(Key(source, webhookId), true, new CacheEntryOptions(options.Value.DuplicateRetention), cancellationToken);

    public ValueTask ReleaseAsync(string source, string webhookId, CancellationToken cancellationToken = default)
        => cache.RemoveAsync(Key(source, webhookId), cancellationToken);

    private static string Key(string source, string webhookId) => $"tars:webhooks:{source}:{webhookId}";
}
