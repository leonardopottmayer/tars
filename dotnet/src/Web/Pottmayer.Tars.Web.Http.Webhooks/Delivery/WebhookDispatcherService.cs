using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Options;

namespace Pottmayer.Tars.Web.Http.Webhooks.Delivery;

/// <summary>
/// Runs <see cref="WebhookDispatcher"/> every <see cref="WebhooksOptions.PollingInterval"/>, draining while full
/// batches come back, and purges delivered messages every <see cref="WebhooksOptions.PurgeInterval"/>. A failed pass
/// is logged and the next tick tries again.
/// </summary>
public sealed class WebhookDispatcherService(
    WebhookDispatcher dispatcher,
    IOptions<WebhooksOptions> options,
    TimeProvider time,
    ILogger<WebhookDispatcherService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var o = options.Value;
        var nextPurge = time.GetUtcNow() + o.PurgeInterval;
        using var timer = new PeriodicTimer(o.PollingInterval, time);
        do
        {
            try
            {
                while (await dispatcher.DispatchOnceAsync(stoppingToken).ConfigureAwait(false) == o.BatchSize
                       && !stoppingToken.IsCancellationRequested)
                {
                }

                if (o.PurgeEnabled && time.GetUtcNow() >= nextPurge)
                {
                    while (await dispatcher.PurgeOnceAsync(stoppingToken).ConfigureAwait(false) == o.PurgeBatchSize
                           && !stoppingToken.IsCancellationRequested)
                    {
                    }
                    nextPurge = time.GetUtcNow() + o.PurgeInterval;
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Webhook dispatch pass failed.");
            }
        }
        while (await WaitAsync(timer, stoppingToken).ConfigureAwait(false));
    }

    private static async Task<bool> WaitAsync(PeriodicTimer timer, CancellationToken stoppingToken)
    {
        try
        {
            return await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            return false;
        }
    }
}
