using Microsoft.Extensions.Hosting;
using Pottmayer.Tars.Web.Realtime.Abstractions;

namespace Pottmayer.Tars.Web.Realtime;

/// <summary>Subscribes the hub to the backplane when the host starts.</summary>
public sealed class RealtimeBackplaneSubscription(IRealtimeBackplane backplane, RealtimeHub hub) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken) => backplane.SubscribeAsync(hub.DeliverAsync, cancellationToken);

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}
