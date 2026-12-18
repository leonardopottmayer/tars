using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Realtime.Abstractions;
using Pottmayer.Tars.Web.Realtime.Redis.Options;
using StackExchange.Redis;

namespace Pottmayer.Tars.Web.Realtime.Redis;

/// <summary>
/// Redis pub/sub between instances (spec/realtime.md): one Redis message per published message, the JSON every Tars
/// implementation writes, so .NET and Node instances share the channel.
/// </summary>
public sealed class RedisRealtimeBackplane(IConnectionMultiplexer redis, IOptions<RedisRealtimeBackplaneOptions> options) : IRealtimeBackplane
{
    private RedisChannel Channel => RedisChannel.Literal(options.Value.Channel);

    public Task PublishAsync(RealtimeEnvelope envelope, CancellationToken cancellationToken = default)
        => redis.GetSubscriber().PublishAsync(Channel, RealtimeWire.ToBackplane(envelope));

    public async Task SubscribeAsync(Func<RealtimeEnvelope, Task> onMessage, CancellationToken cancellationToken = default)
    {
        // Sequential, in the order Redis delivers them.
        var queue = await redis.GetSubscriber().SubscribeAsync(Channel);
        queue.OnMessage(message => onMessage(RealtimeWire.FromBackplane(message.Message!)));
    }
}
