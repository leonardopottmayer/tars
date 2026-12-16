using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Caching.Abstractions;
using Pottmayer.Tars.Caching.Redis;
using Pottmayer.Tars.Caching.Redis.HealthChecks;
using Pottmayer.Tars.Caching.Redis.Options;
using StackExchange.Redis;

namespace Pottmayer.Tars.Caching.Tests.Integration;

/// <summary>The Redis store against a real Redis; runs when REDIS_CONNECTION is set.</summary>
public sealed class RedisCacheStoreTests
{
    [Fact]
    public async Task SetIfAbsent_stores_once_among_concurrent_calls_and_keeps_the_expiry()
    {
        var connection = Environment.GetEnvironmentVariable("REDIS_CONNECTION");
        Assert.SkipWhen(string.IsNullOrEmpty(connection), "No REDIS_CONNECTION.");
        var ct = TestContext.Current.CancellationToken;
        await using var redis = await ConnectionMultiplexer.ConnectAsync(connection!);
        var options = new RedisCachingOptions { KeyPrefix = "test-" + Guid.NewGuid().ToString("N")[..8] };
        var store = new RedisCacheStore(
            redis.GetDatabase(), new DefaultCacheKeyBuilder(options), new SystemTextJsonCacheSerializer(),
            new FixedOptions(options), NullLogger<RedisCacheStore>.Instance);
        var shortLived = new CacheEntryOptions(AbsoluteExpirationRelativeToNow: TimeSpan.FromMilliseconds(300));

        var wins = await Task.WhenAll(Enumerable.Range(0, 20).Select(i => store.SetIfAbsentAsync("lock", i, shortLived, ct).AsTask()));

        wins.Count(won => won).Should().Be(1);
        (await store.GetAsync<int>("lock", ct)).Should().Be(Array.IndexOf(wins, true));
        (await store.SetIfAbsentAsync("lock", -1, ct: ct)).Should().BeFalse();

        await Task.Delay(500, ct);
        (await store.SetIfAbsentAsync("lock", 7, ct: ct)).Should().BeTrue("the first claim expired");
        (await store.GetAsync<int>("lock", ct)).Should().Be(7);
        await store.RemoveAsync("lock", ct);
    }

    [Fact]
    public async Task Increment_counts_atomically_and_expires_with_the_first_ttl()
    {
        var connection = Environment.GetEnvironmentVariable("REDIS_CONNECTION");
        Assert.SkipWhen(string.IsNullOrEmpty(connection), "No REDIS_CONNECTION.");
        var ct = TestContext.Current.CancellationToken;
        await using var redis = await ConnectionMultiplexer.ConnectAsync(connection!);
        var options = new RedisCachingOptions { KeyPrefix = "test-" + Guid.NewGuid().ToString("N")[..8] };
        var store = new RedisCacheStore(
            redis.GetDatabase(), new DefaultCacheKeyBuilder(options), new SystemTextJsonCacheSerializer(),
            new FixedOptions(options), NullLogger<RedisCacheStore>.Instance);
        var shortLived = new CacheEntryOptions(AbsoluteExpirationRelativeToNow: TimeSpan.FromMilliseconds(300));

        var counts = await Task.WhenAll(Enumerable.Range(0, 50).Select(_ => store.IncrementAsync("hits", shortLived, ct).AsTask()));

        counts.Order().Should().Equal(Enumerable.Range(1, 50).Select(i => (long)i));
        (await store.GetAsync<long>("hits", ct)).Should().Be(50);
        await store.IncrementAsync("hits", new CacheEntryOptions(AbsoluteExpirationRelativeToNow: TimeSpan.FromHours(1)), ct);
        await Task.Delay(500, ct);
        (await store.ExistsAsync("hits", ct)).Should().BeFalse("later calls keep the first expiry");
    }

    [Fact]
    public async Task The_health_check_pings_redis()
    {
        var connection = Environment.GetEnvironmentVariable("REDIS_CONNECTION");
        Assert.SkipWhen(string.IsNullOrEmpty(connection), "No REDIS_CONNECTION.");
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<IConnectionMultiplexer>(await ConnectionMultiplexer.ConnectAsync(connection!));
        services.AddHealthChecks().AddTarsRedisCheck();
        await using var provider = services.BuildServiceProvider();

        var report = await provider.GetRequiredService<HealthCheckService>().CheckHealthAsync(TestContext.Current.CancellationToken);

        report.Entries["redis"].Status.Should().Be(HealthStatus.Healthy);
    }

    private sealed class FixedOptions(RedisCachingOptions value) : IOptionsMonitor<RedisCachingOptions>
    {
        public RedisCachingOptions CurrentValue => value;
        public RedisCachingOptions Get(string? name) => value;
        public IDisposable? OnChange(Action<RedisCachingOptions, string?> listener) => null;
    }
}
