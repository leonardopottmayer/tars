using System.Net;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Caching;
using Pottmayer.Tars.Caching.Abstractions;
using Pottmayer.Tars.Caching.Memory;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.Idempotency.AspNetCore;
using Pottmayer.Tars.Web.Http.Idempotency.AspNetCore.DI;
using Pottmayer.Tars.Web.Http.Idempotency.AspNetCore.Middleware;
using Pottmayer.Tars.Web.Tests.Unit.Conformance;

namespace Pottmayer.Tars.Web.Tests.Unit;

/// <summary>Idempotency-Key against spec/conformance/idempotency.json, and over HTTP.</summary>
public sealed class IdempotencyTests
{
    private const string File = "idempotency.json";
    public static TheoryData<string> Fingerprints => ConformanceVectors.Cases(File, "fingerprints");
    public static TheoryData<string> StorageKeys => ConformanceVectors.Cases(File, "storageKeys");
    public static TheoryData<string> Headers => ConformanceVectors.Cases(File, "headers");
    public static TheoryData<string> Outcomes => ConformanceVectors.Cases(File, "outcomes");
    public static TheoryData<string> Kept => ConformanceVectors.Cases(File, "kept");

    [Theory, MemberData(nameof(Fingerprints))]
    public void Fingerprints_follow_the_spec(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        IdempotencyRules.Fingerprint(c.GetProperty("method").GetString()!, c.GetProperty("target").GetString()!, Encoding.UTF8.GetBytes(c.GetProperty("body").GetString()!))
            .Should().Be(c.GetProperty("fingerprint").GetString(), json);
    }

    [Theory, MemberData(nameof(StorageKeys))]
    public void Storage_keys_follow_the_spec(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        IdempotencyRules.StorageKey(c.GetProperty("tenant").GetString(), c.GetProperty("subject").GetString(), c.GetProperty("key").GetString()!)
            .Should().Be(c.GetProperty("storageKey").GetString(), json);
    }

    [Theory, MemberData(nameof(Headers))]
    public void Headers_are_read_as_the_spec_says(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var expect = c.GetProperty("expect");
        IdempotencyRules.ParseKey(c.GetProperty("header").GetString()!)
            .Should().Be(expect.TryGetProperty("key", out var key) ? key.GetString() : null, json);
    }

    [Theory, MemberData(nameof(Kept))]
    public void Kept_statuses_follow_the_spec(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        IdempotencyRules.IsKept(c.GetProperty("status").GetInt32()).Should().Be(c.GetProperty("kept").GetBoolean(), json);
    }

    [Theory, MemberData(nameof(Outcomes))]
    public async Task Outcomes_follow_the_spec(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        await using var api = await Api.StartAsync();
        var path = c.GetProperty("required").GetBoolean() ? "/required" : "/optional";
        if (c.GetProperty("stored") is { ValueKind: JsonValueKind.Object } stored)
        {
            var fingerprint = stored.GetProperty("sameRequest").GetBoolean() ? IdempotencyRules.Fingerprint("POST", path, "{}"u8) : "another";
            var record = stored.GetProperty("state").GetString() == "completed"
                ? new IdempotencyRecord(fingerprint, 201, "text/plain", null, "kept"u8.ToArray())
                : new IdempotencyRecord(fingerprint);
            await api.Cache.SetAsync(IdempotencyRules.StorageKey(null, null, "k1"), record, ct: TestContext.Current.CancellationToken);
        }

        var response = await api.PostAsync(path, c.GetProperty("header").GetString());

        var expect = c.GetProperty("expect");
        if (expect.ValueKind == JsonValueKind.String)
        {
            var outcome = expect.GetString();
            api.Runs.Should().Be(outcome == "replay" ? 0 : 1, json);
            (await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken)).Should().Be(outcome == "replay" ? "kept" : "ran", json);
            response.Headers.Contains(IdempotencyRules.ReplayedHeaderName).Should().Be(outcome == "replay", json);
        }
        else
        {
            api.Runs.Should().Be(0, json);
            (await CodeOf(response)).Should().Be(expect.GetProperty("error").GetString(), json);
        }
    }

    [Fact]
    public async Task A_concurrent_retry_waits_its_turn_and_a_later_one_gets_the_same_response()
    {
        await using var api = await Api.StartAsync();
        var first = api.PostAsync("/slow", "k1");
        await api.Started.Task;

        var concurrent = await api.PostAsync("/slow", "k1");
        api.Release.SetResult();
        var answered = await first;
        var retry = await api.PostAsync("/slow", "k1");

        (await CodeOf(concurrent)).Should().Be(IdempotencyErrors.InProgress);
        concurrent.StatusCode.Should().Be(HttpStatusCode.Conflict);
        answered.StatusCode.Should().Be(HttpStatusCode.Created);
        retry.StatusCode.Should().Be(HttpStatusCode.Created);
        retry.Headers.Location!.ToString().Should().Be("/orders/1");
        retry.Headers.GetValues(IdempotencyRules.ReplayedHeaderName).Should().Equal("true");
        (await retry.Content.ReadAsStringAsync(TestContext.Current.CancellationToken)).Should().Be(await answered.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        api.Runs.Should().Be(1);
    }

    [Fact]
    public async Task Another_body_with_the_same_key_is_refused()
    {
        await using var api = await Api.StartAsync();
        await api.PostAsync("/required", "k1");

        var reused = await api.PostAsync("/required", "k1", body: """{"other":true}""");

        reused.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await CodeOf(reused)).Should().Be(IdempotencyErrors.KeyReused);
    }

    [Fact]
    public async Task A_failure_releases_the_key_and_the_retry_runs_again()
    {
        await using var api = await Api.StartAsync();

        var failed = await api.PostAsync("/flaky", "k1");
        var retry = await api.PostAsync("/flaky", "k1");

        failed.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        retry.StatusCode.Should().Be(HttpStatusCode.OK);
        api.Runs.Should().Be(2);
    }

    [Fact]
    public async Task An_exception_releases_the_key()
    {
        await using var api = await Api.StartAsync();

        await FluentActions.Awaiting(() => api.PostAsync("/throws", "k1")).Should().ThrowAsync<InvalidOperationException>();

        (await api.Cache.ExistsAsync(IdempotencyRules.StorageKey(null, null, "k1"), TestContext.Current.CancellationToken)).Should().BeFalse();
    }

    [Fact]
    public async Task Each_user_has_their_own_keys()
    {
        await using var api = await Api.StartAsync();

        var ana = await api.PostAsync("/required", "k1", user: "ana");
        var bia = await api.PostAsync("/required", "k1", user: "bia");
        var anaAgain = await api.PostAsync("/required", "k1", user: "ana");

        bia.Headers.Contains(IdempotencyRules.ReplayedHeaderName).Should().BeFalse();
        anaAgain.Headers.Contains(IdempotencyRules.ReplayedHeaderName).Should().BeTrue();
        api.Runs.Should().Be(2);
        (await api.Cache.ExistsAsync(IdempotencyRules.StorageKey(null, "ana", "k1"), TestContext.Current.CancellationToken)).Should().BeTrue();
        ana.StatusCode.Should().Be(HttpStatusCode.Created);
    }

    [Fact]
    public void A_kept_response_survives_the_cache_serializer()
    {
        var serializer = new SystemTextJsonCacheSerializer();
        var record = new IdempotencyRecord("fp", 201, "application/json", "/orders/1", "{\"id\":1}"u8.ToArray());

        serializer.Deserialize<IdempotencyRecord>(serializer.Serialize(record)).Should().BeEquivalentTo(record);
        serializer.Deserialize<IdempotencyRecord>(serializer.Serialize(new IdempotencyRecord("fp")))!.Status.Should().BeNull();
    }

    [Fact]
    public void The_middleware_refuses_to_start_without_a_cache()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        var app = builder.Build();

        FluentActions.Invoking(() => app.UseTarsIdempotency()).Should().Throw<InvalidOperationException>().WithMessage("*ICacheStore*");
    }

    private static async Task<string?> CodeOf(HttpResponseMessage response)
        => JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken)).RootElement.GetProperty("code").GetString();

    private sealed class Api : IAsyncDisposable
    {
        private WebApplication _app = null!;
        private HttpClient _client = null!;
        private int _runs;

        public ICacheStore Cache { get; private set; } = null!;
        public int Runs => _runs;
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public static async Task<Api> StartAsync()
        {
            var api = new Api();
            var builder = WebApplication.CreateSlimBuilder();
            builder.WebHost.UseTestServer();
            builder.AddTarsIdempotencyOptions();
            builder.Services.AddSingleton<IHttpErrorMapper>(DefaultHttpErrorMapperTests.Create());
            api.Cache = new MemoryCacheStore(new MemoryCache(new MemoryCacheOptions()), new DefaultCacheKeyBuilder(new TestCachingOptions()));
            builder.Services.AddSingleton(api.Cache);

            var app = builder.Build();
            // Stands in for authentication: the x-user header names the subject.
            app.Use((context, next) =>
            {
                if (context.Request.Headers["x-user"].ToString() is { Length: > 0 } sub)
                    context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", sub)], "test"));
                return next(context);
            });
            app.UseTarsIdempotency();

            app.MapPost("/required", () => { Interlocked.Increment(ref api._runs); return Results.Text("ran", statusCode: 201); }).WithIdempotency();
            app.MapPost("/optional", () => { Interlocked.Increment(ref api._runs); return Results.Text("ran", statusCode: 201); }).WithIdempotency(required: false);
            app.MapPost("/slow", async () =>
            {
                Interlocked.Increment(ref api._runs);
                api.Started.SetResult();
                await api.Release.Task;
                return Results.Created("/orders/1", new { id = 1 });
            }).WithIdempotency();
            app.MapPost("/flaky", () => Interlocked.Increment(ref api._runs) == 1 ? Results.StatusCode(503) : Results.Ok("ok")).WithIdempotency();
            app.MapPost("/throws", () => { throw new InvalidOperationException("boom"); }).WithIdempotency();

            await app.StartAsync();
            api._app = app;
            api._client = app.GetTestClient();
            return api;
        }

        public Task<HttpResponseMessage> PostAsync(string path, string? key, string body = "{}", string? user = null)
        {
            // HttpClient drops a header with an empty value; Kestrel keeps it, so this one is built on the server side.
            if (key == "")
                return PostEmptyKeyAsync(path, body);

            var request = new HttpRequestMessage(HttpMethod.Post, path) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
            if (key is not null)
                request.Headers.TryAddWithoutValidation(IdempotencyRules.HeaderName, key);
            if (user is not null)
                request.Headers.Add("x-user", user);
            return _client.SendAsync(request);
        }

        private async Task<HttpResponseMessage> PostEmptyKeyAsync(string path, string body)
        {
            var context = await _app.GetTestServer().SendAsync(c =>
            {
                c.Request.Method = "POST";
                c.Request.Path = path;
                c.Request.Headers[IdempotencyRules.HeaderName] = "";
                c.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(body));
            }, TestContext.Current.CancellationToken);
            return new HttpResponseMessage((HttpStatusCode)context.Response.StatusCode)
            {
                Content = new StreamContent(context.Response.Body),
            };
        }

        public async ValueTask DisposeAsync()
        {
            _client.Dispose();
            await _app.DisposeAsync();
        }
    }
}

internal sealed class TestCachingOptions : Pottmayer.Tars.Caching.Options.CachingOptions;
