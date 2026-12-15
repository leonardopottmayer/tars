using System.Net;
using System.Security.Claims;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Caching;
using Pottmayer.Tars.Caching.Abstractions;
using Pottmayer.Tars.Caching.Memory;
using Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore;
using Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore.DI;
using Pottmayer.Tars.Web.Http.RateLimiting.AspNetCore.Options;
using Pottmayer.Tars.Web.Tests.Unit.Conformance;

namespace Pottmayer.Tars.Web.Tests.Unit;

/// <summary>Rate limits against spec/conformance/rate-limits.json, and over HTTP.</summary>
public sealed class RateLimitingTests
{
    private const string File = "rate-limits.json";
    public static TheoryData<string> Windows => ConformanceVectors.Cases(File, "windows");
    public static TheoryData<string> Partitions => ConformanceVectors.Cases(File, "partitions");
    public static TheoryData<string> CounterKeys => ConformanceVectors.Cases(File, "counterKeys");
    public static TheoryData<string> Headers => ConformanceVectors.Cases(File, "headers");
    public static TheoryData<string> PolicyNames => ConformanceVectors.Cases(File, "policyNames");

    [Theory, MemberData(nameof(Windows))]
    public void Windows_follow_the_spec(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var now = c.GetProperty("nowMs").GetInt64();
        var window = c.GetProperty("window").GetInt32();
        RateLimitRules.WindowStart(now, window).Should().Be(c.GetProperty("windowStart").GetInt64(), json);
        RateLimitRules.Reset(now, window).Should().Be(c.GetProperty("reset").GetInt32(), json);
    }

    [Theory, MemberData(nameof(Partitions))]
    public void Partitions_follow_the_spec(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        RateLimitRules.Partition(c.GetProperty("tenant").GetString(), c.GetProperty("subject").GetString(), c.GetProperty("ip").GetString())
            .Should().Be(c.GetProperty("partition").GetString(), json);
    }

    [Theory, MemberData(nameof(CounterKeys))]
    public void Counter_keys_follow_the_spec(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        RateLimitRules.CounterKey(c.GetProperty("policy").GetString()!, c.GetProperty("partition").GetString()!, c.GetProperty("windowStart").GetInt64())
            .Should().Be(c.GetProperty("counterKey").GetString(), json);
    }

    [Theory, MemberData(nameof(PolicyNames))]
    public void Policy_names_follow_the_spec(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        RateLimitRules.IsValidPolicyName(c.GetProperty("name").GetString()).Should().Be(c.GetProperty("valid").GetBoolean(), json);
    }

    [Theory, MemberData(nameof(Headers))]
    public async Task Answers_follow_the_spec(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var expect = c.GetProperty("expect");
        var count = c.GetProperty("count").GetInt32();
        await using var api = await Api.StartAsync(c.GetProperty("policy").GetString()!, c.GetProperty("quota").GetInt32(), c.GetProperty("window").GetInt32());
        api.Clock.NowMs = c.GetProperty("nowMs").GetInt64();

        HttpResponseMessage response = null!;
        for (var i = 0; i < count; i++)
            response = await api.GetAsync("/limited");

        response.StatusCode.Should().Be(expect.GetProperty("limited").GetBoolean() ? HttpStatusCode.TooManyRequests : HttpStatusCode.OK, json);
        response.Headers.GetValues(RateLimitRules.PolicyHeaderName).Single().Should().Be(expect.GetProperty("rateLimitPolicy").GetString());
        response.Headers.GetValues(RateLimitRules.RateLimitHeaderName).Single().Should().Be(expect.GetProperty("rateLimit").GetString());
        if (expect.TryGetProperty("retryAfter", out var retryAfter))
        {
            response.Headers.RetryAfter!.Delta.Should().Be(TimeSpan.FromSeconds(retryAfter.GetInt32()));
            (await CodeOf(response)).Should().Be("Tars.RateLimited");
        }
    }

    [Fact]
    public async Task Callers_count_apart_and_a_new_window_starts_over()
    {
        await using var api = await Api.StartAsync("default", 1, 60);
        api.Clock.NowMs = 1_000_000;

        (await api.GetAsync("/limited", user: "ana")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await api.GetAsync("/limited", user: "ana")).StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        (await api.GetAsync("/limited", user: "bia")).StatusCode.Should().Be(HttpStatusCode.OK, "each user has a counter");
        (await api.GetAsync("/limited")).StatusCode.Should().Be(HttpStatusCode.OK, "an anonymous caller counts by address");

        api.Clock.NowMs = 1_020_000;
        (await api.GetAsync("/limited", user: "ana")).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task A_policy_may_partition_its_own_way()
    {
        await using var api = await Api.StartAsync("default", 1, 60, partition: _ => "everyone");

        (await api.GetAsync("/limited", user: "ana")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await api.GetAsync("/limited", user: "bia")).StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }

    [Fact]
    public async Task Endpoints_without_a_policy_are_not_limited()
    {
        await using var api = await Api.StartAsync("default", 1, 60);

        for (var i = 0; i < 3; i++)
        {
            var response = await api.GetAsync("/open");
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            response.Headers.Contains(RateLimitRules.RateLimitHeaderName).Should().BeFalse();
        }
    }

    [Fact]
    public async Task A_cache_outage_lets_the_request_through_without_the_fields()
    {
        await using var api = await Api.StartAsync("default", 1, 60, cache: new BrokenCache());

        for (var i = 0; i < 3; i++)
        {
            var response = await api.GetAsync("/limited");
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            response.Headers.Contains(RateLimitRules.RateLimitHeaderName).Should().BeFalse();
        }
    }

    [Fact]
    public async Task An_undeclared_policy_is_a_server_error()
    {
        await using var api = await Api.StartAsync("default", 1, 60);

        await FluentActions.Awaiting(() => api.GetAsync("/undeclared")).Should().ThrowAsync<InvalidOperationException>().WithMessage("*'missing'*");
    }

    [Fact]
    public async Task Invalid_policies_fail_at_startup()
    {
        await FluentActions.Awaiting(() => Api.StartAsync("Login", 1, 60)).Should().ThrowAsync<OptionsValidationException>();
        await FluentActions.Awaiting(() => Api.StartAsync("login", 0, 60)).Should().ThrowAsync<OptionsValidationException>();
    }

    [Fact]
    public void The_middleware_refuses_to_start_without_a_cache()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        var app = builder.Build();

        FluentActions.Invoking(() => app.UseTarsRateLimiting()).Should().Throw<InvalidOperationException>().WithMessage("*ICacheStore*");
    }

    private static async Task<string?> CodeOf(HttpResponseMessage response)
        => JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken)).RootElement.GetProperty("code").GetString();

    private sealed class Clock : TimeProvider
    {
        public long NowMs { get; set; } = 1_000_000;
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.FromUnixTimeMilliseconds(NowMs);
    }

    private sealed class BrokenCache : ICacheStore
    {
        public ValueTask<long> IncrementAsync(string key, CacheEntryOptions? options = null, CancellationToken ct = default) => throw new IOException("cache down");
        public ValueTask<bool> SetIfAbsentAsync<T>(string key, T value, CacheEntryOptions? options = null, CancellationToken ct = default) => throw new NotSupportedException();
        public ValueTask<T?> GetAsync<T>(string key, CancellationToken ct = default) => throw new NotSupportedException();
        public ValueTask<CacheGetResult<T>> TryGetAsync<T>(string key, CancellationToken ct = default) => throw new NotSupportedException();
        public ValueTask SetAsync<T>(string key, T value, CacheEntryOptions? options = null, CancellationToken ct = default) => throw new NotSupportedException();
        public ValueTask RemoveAsync(string key, CancellationToken ct = default) => throw new NotSupportedException();
        public ValueTask<bool> ExistsAsync(string key, CancellationToken ct = default) => throw new NotSupportedException();
        public ValueTask<T> GetOrSetAsync<T>(string key, Func<CancellationToken, Task<T>> factory, CacheEntryOptions? options = null, CancellationToken ct = default) => throw new NotSupportedException();
    }

    private sealed class Api : IAsyncDisposable
    {
        private WebApplication _app = null!;
        private HttpClient _client = null!;

        public Clock Clock { get; } = new();

        public static async Task<Api> StartAsync(string policy, int quota, int window, Func<HttpContext, string>? partition = null, ICacheStore? cache = null)
        {
            var api = new Api();
            var builder = WebApplication.CreateSlimBuilder();
            builder.WebHost.UseTestServer();
            builder.AddTarsRateLimitingOptions(configure: o => o.Policies[policy] = new RateLimitPolicyOptions { Quota = quota, Window = window, Partition = partition });
            builder.Services.AddSingleton<TimeProvider>(api.Clock);
            builder.Services.AddSingleton(cache ?? new MemoryCacheStore(new MemoryCache(new MemoryCacheOptions()), new DefaultCacheKeyBuilder(new TestCachingOptions())));

            var app = builder.Build();
            app.Use((context, next) =>
            {
                if (context.Request.Headers["x-user"].ToString() is { Length: > 0 } sub)
                    context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", sub)], "test"));
                return next(context);
            });
            app.UseTarsRateLimiting();

            app.MapGet("/limited", () => "ok").RequireTarsRateLimit(policy);
            app.MapGet("/undeclared", () => "ok").RequireTarsRateLimit("missing");
            app.MapGet("/open", () => "ok");

            try
            {
                await app.StartAsync();
            }
            catch
            {
                await app.DisposeAsync();
                throw;
            }
            api._app = app;
            api._client = app.GetTestClient();
            return api;
        }

        public Task<HttpResponseMessage> GetAsync(string path, string? user = null)
        {
            var request = new HttpRequestMessage(HttpMethod.Get, path);
            if (user is not null)
                request.Headers.Add("x-user", user);
            return _client.SendAsync(request, TestContext.Current.CancellationToken);
        }

        public async ValueTask DisposeAsync()
        {
            _client.Dispose();
            await _app.DisposeAsync();
        }
    }
}
