using System.Threading.Channels;
using AwesomeAssertions;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Realtime;
using Pottmayer.Tars.Web.Realtime.Abstractions;
using Pottmayer.Tars.Web.Realtime.Options;
using Pottmayer.Tars.Web.Realtime.Redis;
using Pottmayer.Tars.Web.Realtime.Redis.Options;
using StackExchange.Redis;

namespace Pottmayer.Tars.Web.Tests.Unit.Realtime;

/// <summary>Two instances sharing a real Redis; runs when REDIS_CONNECTION is set.</summary>
public sealed class RedisRealtimeBackplaneTests
{
    [Fact]
    public async Task A_message_published_on_one_instance_reaches_a_connection_on_another()
    {
        var connection = Environment.GetEnvironmentVariable("REDIS_CONNECTION");
        Assert.SkipWhen(string.IsNullOrEmpty(connection), "No REDIS_CONNECTION.");
        var ct = TestContext.Current.CancellationToken;
        await using var redis = await ConnectionMultiplexer.ConnectAsync(connection!);
        var channel = "test:realtime:" + Guid.NewGuid().ToString("N")[..8];

        // What other implementations see on the channel: the spec's JSON.
        var raw = Channel.CreateUnbounded<string>();
        (await redis.GetSubscriber().SubscribeAsync(RedisChannel.Literal(channel))).OnMessage(m => raw.Writer.TryWrite(m.Message!));

        var (a, _) = await InstanceAsync(redis, channel);
        var (b, _) = await InstanceAsync(redis, channel);
        using var onB = b.Connect("acme", "42", RealtimeWire.ToJson);

        var sent = await a.PublishAsync(new RealtimeTarget(Tenant: "acme", User: "42"), "orders.order-paid", new { orderId = "42" }, cancellationToken: ct);

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        (await onB.Frames.ReadAsync(timeout.Token)).Text.Should().Be(RealtimeWire.ToJson(sent));
        (await raw.Reader.ReadAsync(timeout.Token)).Should().Be(RealtimeWire.ToBackplane(new RealtimeEnvelope(new RealtimeTarget("acme", "42"), sent)));
    }

    private static async Task<(RealtimeHub Hub, RedisRealtimeBackplane Backplane)> InstanceAsync(IConnectionMultiplexer redis, string channel)
    {
        var options = Options.Create(new RealtimeOptions());
        var backplane = new RedisRealtimeBackplane(redis, Options.Create(new RedisRealtimeBackplaneOptions { Channel = channel }));
        var hub = new RealtimeHub(backplane, new MemoryRealtimeReplayStore(options, TimeProvider.System), options, TimeProvider.System);
        await backplane.SubscribeAsync(hub.DeliverAsync);
        return (hub, backplane);
    }
}
