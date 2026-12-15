using AwesomeAssertions;
using Microsoft.Extensions.Caching.Memory;
using Pottmayer.Tars.Caching;
using Pottmayer.Tars.Caching.Memory;

namespace Pottmayer.Tars.Caching.Tests.Unit;

public class MemoryCacheStoreTests
{
    private static MemoryCacheStore Create()
    {
        var keys = new DefaultCacheKeyBuilder(new TestCachingOptions { KeyPrefix = "t", KeySeparator = ":" });
        return new MemoryCacheStore(new MemoryCache(new MemoryCacheOptions()), keys);
    }

    [Fact]
    public async Task Set_then_Get_returns_value()
    {
        var store = Create();

        await store.SetAsync("k", 123, ct: TestContext.Current.CancellationToken);

        (await store.GetAsync<int>("k", TestContext.Current.CancellationToken)).Should().Be(123);
    }

    [Fact]
    public async Task Get_missing_returns_default()
    {
        var store = Create();

        (await store.GetAsync<int>("missing", TestContext.Current.CancellationToken)).Should().Be(0);
    }

    [Fact]
    public async Task TryGet_reports_found_state()
    {
        var store = Create();
        await store.SetAsync("k", "v", ct: TestContext.Current.CancellationToken);

        var hit = await store.TryGetAsync<string>("k", TestContext.Current.CancellationToken);
        var miss = await store.TryGetAsync<string>("nope", TestContext.Current.CancellationToken);

        hit.Found.Should().BeTrue();
        hit.Value.Should().Be("v");
        miss.Found.Should().BeFalse();
    }

    [Fact]
    public async Task Remove_and_Exists_behave_consistently()
    {
        var store = Create();
        await store.SetAsync("k", "v", ct: TestContext.Current.CancellationToken);

        (await store.ExistsAsync("k", TestContext.Current.CancellationToken)).Should().BeTrue();
        await store.RemoveAsync("k", TestContext.Current.CancellationToken);
        (await store.ExistsAsync("k", TestContext.Current.CancellationToken)).Should().BeFalse();
    }

    [Fact]
    public async Task GetOrSet_invokes_factory_only_on_miss()
    {
        var store = Create();
        var calls = 0;

        var first = await store.GetOrSetAsync("k", _ => { calls++; return Task.FromResult(99); }, ct: TestContext.Current.CancellationToken);
        var second = await store.GetOrSetAsync("k", _ => { calls++; return Task.FromResult(-1); }, ct: TestContext.Current.CancellationToken);

        first.Should().Be(99);
        second.Should().Be(99);
        calls.Should().Be(1);
    }

    [Fact]
    public async Task SetIfAbsent_stores_once_among_concurrent_calls()
    {
        var store = Create();
        var ct = TestContext.Current.CancellationToken;

        var wins = await Task.WhenAll(Enumerable.Range(0, 20).Select(i => Task.Run(async () => await store.SetIfAbsentAsync("lock", i, ct: ct), ct)));

        wins.Count(won => won).Should().Be(1);
        (await store.GetAsync<int>("lock", ct)).Should().Be(Array.IndexOf(wins, true));
        (await store.SetIfAbsentAsync("lock", -1, ct: ct)).Should().BeFalse();
        await store.RemoveAsync("lock", ct);
        (await store.SetIfAbsentAsync("lock", 7, ct: ct)).Should().BeTrue();
    }

    [Fact]
    public async Task SetIfAbsent_takes_an_expired_key()
    {
        var store = Create();
        var ct = TestContext.Current.CancellationToken;
        var shortLived = new Abstractions.CacheEntryOptions(AbsoluteExpirationRelativeToNow: TimeSpan.FromMilliseconds(30));

        (await store.SetIfAbsentAsync("lock", 1, shortLived, ct)).Should().BeTrue();
        await Task.Delay(80, ct);

        (await store.SetIfAbsentAsync("lock", 2, ct: ct)).Should().BeTrue();
        (await store.GetAsync<int>("lock", ct)).Should().Be(2);
    }

    [Fact]
    public async Task Increment_counts_atomically_and_keeps_the_first_expiry()
    {
        var store = Create();
        var ct = TestContext.Current.CancellationToken;
        var shortLived = new Abstractions.CacheEntryOptions(AbsoluteExpirationRelativeToNow: TimeSpan.FromMilliseconds(150));

        var counts = await Task.WhenAll(Enumerable.Range(0, 50).Select(_ => Task.Run(async () => await store.IncrementAsync("hits", shortLived, ct), ct)));

        counts.Order().Should().Equal(Enumerable.Range(1, 50).Select(i => (long)i));
        (await store.GetAsync<long>("hits", ct)).Should().Be(50);
        (await store.TryGetAsync<long>("hits", ct)).Value.Should().Be(50);
        await store.IncrementAsync("hits", new Abstractions.CacheEntryOptions(AbsoluteExpirationRelativeToNow: TimeSpan.FromHours(1)), ct);
        await Task.Delay(300, ct);
        (await store.ExistsAsync("hits", ct)).Should().BeFalse("later calls keep the first expiry");
        (await store.IncrementAsync("hits", ct: ct)).Should().Be(1);
    }

    [Fact]
    public async Task Increment_refuses_a_key_that_holds_no_counter()
    {
        var store = Create();
        var ct = TestContext.Current.CancellationToken;
        await store.SetAsync("text", "abc", ct: ct);

        await FluentActions.Awaiting(() => store.IncrementAsync("text", ct: ct).AsTask()).Should().ThrowAsync<InvalidOperationException>();
    }

    [Fact]
    public async Task Cancellation_is_observed()
    {
        var store = Create();
        var cancelled = new CancellationToken(canceled: true);

        var act = async () => await store.SetAsync("k", 1, options: null, ct: cancelled);

        await act.Should().ThrowAsync<OperationCanceledException>();
    }
}
