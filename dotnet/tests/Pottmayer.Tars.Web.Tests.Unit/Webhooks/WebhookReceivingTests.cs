using System.Net;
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
using Pottmayer.Tars.Security.Signatures.Abstractions;
using Pottmayer.Tars.Security.Signatures.DI;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.Signatures.DI;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.AspNetCore;
using Pottmayer.Tars.Web.Http.Webhooks.AspNetCore.DI;
using Pottmayer.Tars.Web.Http.Webhooks.AspNetCore.Options;
using Pottmayer.Tars.Web.Http.Webhooks.DI;
using Pottmayer.Tars.Web.Http.Webhooks.Options;
using Pottmayer.Tars.Web.Tests.Unit.Conformance;

namespace Pottmayer.Tars.Web.Tests.Unit.Webhooks;

/// <summary>Receiving webhooks through the middleware, on a test server.</summary>
public class WebhookReceivingTests
{
    private const string Secret = "whsec_MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3";
    private static readonly SignatureKey HmacKey = new("partner-key", "hmac-sha256") { Secret = Encoding.UTF8.GetBytes("a shared secret of 32 bytes!!!!!") };
    private static readonly SignatureKey OtherKey = new("other-key", "hmac-sha256") { Secret = Encoding.UTF8.GetBytes("another secret, also 32 bytes!!!") };
    private const string Body = """{"type":"orders.order-paid","version":1,"timestamp":"2026-12-17T13:00:00Z","data":{"orderId":"42"}}""";

    [Fact]
    public async Task Runs_a_verified_webhook_once_and_answers_a_duplicate_without_running_it()
    {
        await using var api = await Api.StartAsync();
        var id = Guid.CreateVersion7().ToString();

        var first = await api.PostStandardAsync("/hooks", id);
        first.StatusCode.Should().Be(HttpStatusCode.NoContent);
        api.Runs.Should().Be(1);
        api.LastBody.Should().Be(Body, "the endpoint reads the body as usual");

        var again = await api.PostStandardAsync("/hooks", id);
        again.StatusCode.Should().Be(HttpStatusCode.NoContent);
        api.Runs.Should().Be(1);
    }

    [Fact]
    public async Task Refuses_a_bad_signature_and_an_old_timestamp_with_401()
    {
        await using var api = await Api.StartAsync();

        var forged = await api.PostStandardAsync("/hooks", Guid.CreateVersion7().ToString(), secret: "whsec_" + Convert.ToBase64String(new byte[32]));
        forged.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await CodeOf(forged)).Should().Be("Tars.Webhooks.InvalidSignature");

        var old = await api.PostStandardAsync("/hooks", Guid.CreateVersion7().ToString(), signedAt: DateTimeOffset.UtcNow.AddMinutes(-10));
        old.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await CodeOf(old)).Should().Be("Tars.Webhooks.TimestampOutOfRange");

        var unsigned = await api.Client.PostAsync("/hooks", new StringContent(Body, Encoding.UTF8, "application/json"), TestContext.Current.CancellationToken);
        unsigned.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        api.Runs.Should().Be(0);
    }

    [Fact]
    public async Task Processes_the_retry_of_a_webhook_whose_endpoint_failed()
    {
        await using var api = await Api.StartAsync();
        var id = Guid.CreateVersion7().ToString();

        (await api.PostStandardAsync("/flaky", id)).StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await api.PostStandardAsync("/flaky", id)).StatusCode.Should().Be(HttpStatusCode.OK);
        api.Runs.Should().Be(2);

        (await api.PostStandardAsync("/flaky", id)).StatusCode.Should().Be(HttpStatusCode.NoContent, "a processed id is a duplicate");

        var other = Guid.CreateVersion7().ToString();
        await FluentActions.Awaiting(() => api.PostStandardAsync("/throws", other)).Should().ThrowAsync<InvalidOperationException>();
        await FluentActions.Awaiting(() => api.PostStandardAsync("/throws", other)).Should().ThrowAsync<InvalidOperationException>("the claim was given up");
    }

    [Fact]
    public async Task Verifies_an_rfc_9421_webhook()
    {
        await using var api = await Api.StartAsync();
        var signer = api.Services.GetRequiredService<IHttpSignatureWebhookSigner>();
        var webhook = new OutgoingWebhook(Guid.CreateVersion7().ToString(), DateTimeOffset.UtcNow, "http://localhost/rfc?x=1", Encoding.UTF8.GetBytes(Body));

        var ok = await api.PostAsync("/rfc?x=1", signer.Sign(webhook, HmacKey));
        ok.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var moved = await api.PostAsync("/rfc?x=2", signer.Sign(webhook with { Id = Guid.CreateVersion7().ToString() }, HmacKey));
        moved.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the signature covers the query");
        api.Runs.Should().Be(1);
    }

    [Fact]
    public async Task An_rfc_9421_source_with_its_own_keys_trusts_only_those()
    {
        await using var api = await Api.StartAsync();
        var signer = api.Services.GetRequiredService<IHttpSignatureWebhookSigner>();
        OutgoingWebhook To(string path) => new(Guid.CreateVersion7().ToString(), DateTimeOffset.UtcNow, "http://localhost" + path, Encoding.UTF8.GetBytes(Body));

        (await api.PostAsync("/rfc-other", signer.Sign(To("/rfc-other"), OtherKey))).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await api.PostAsync("/rfc-other", signer.Sign(To("/rfc-other"), HmacKey))).StatusCode
            .Should().Be(HttpStatusCode.Unauthorized, "the source's keys replace the registered resolver");
        (await api.PostAsync("/rfc", signer.Sign(To("/rfc"), OtherKey))).StatusCode
            .Should().Be(HttpStatusCode.Unauthorized, "another source's key is not trusted here");
        api.Runs.Should().Be(1);
    }

    [Fact]
    public async Task Leaves_other_endpoints_alone()
    {
        await using var api = await Api.StartAsync();
        (await api.Client.PostAsync("/plain", new StringContent("{}"), TestContext.Current.CancellationToken)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public void The_middleware_refuses_to_start_without_a_duplicate_store()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        var app = builder.Build();
        FluentActions.Invoking(() => app.UseTarsWebhooks()).Should().Throw<InvalidOperationException>().WithMessage("*IWebhookDuplicateStore*");
    }

    [Fact]
    public void A_source_is_validated()
    {
        new WebhookSourceOptions().IsValid().Should().BeFalse("Standard Webhooks needs a key");
        new WebhookSourceOptions { Keys = [Secret] }.IsValid().Should().BeTrue();
        new WebhookSourceOptions { Keys = ["whpk_" + Convert.ToBase64String(new byte[32])] }.IsValid().Should().BeFalse("v2a needs the endpoint id");
        new WebhookSourceOptions { Scheme = WebhookScheme.HttpSignatures }.IsValid().Should().BeTrue();
    }

    private static async Task<string?> CodeOf(HttpResponseMessage response)
        => JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken)).RootElement.GetProperty("code").GetString();

    private sealed class Api : IAsyncDisposable
    {
        private WebApplication _app = null!;
        private int _runs;

        public HttpClient Client { get; private set; } = null!;
        public IServiceProvider Services => _app.Services;
        public int Runs => _runs;
        public string? LastBody { get; private set; }

        public static async Task<Api> StartAsync()
        {
            var api = new Api();
            var builder = WebApplication.CreateSlimBuilder();
            builder.WebHost.UseTestServer();
            builder.Services.AddSingleton<IHttpErrorMapper>(DefaultHttpErrorMapperTests.Create());
            builder.Services.AddSingleton<ICacheStore>(new MemoryCacheStore(new MemoryCache(new MemoryCacheOptions()), new DefaultCacheKeyBuilder(new TestCachingOptions())));
            builder.Services.AddSingleton(TimeProvider.System);
            builder.AddTarsWebhooksOptions();
            builder.AddTarsWebhookSource("acme", configure: o => o.Keys = [Secret]);
            builder.AddTarsWebhookSource("partner", configure: o => o.Scheme = WebhookScheme.HttpSignatures);
            builder.AddTarsWebhookSource("other", configure: o => o.Scheme = WebhookScheme.HttpSignatures);
            builder.Services.AddTarsWebhookSourceKeys("other", OtherKey);
            builder.Services.AddTarsSignatureAlgorithmCatalog();
            builder.Services.AddTarsSignatureHmacSha256();
            builder.Services.AddTarsSignatureKeys(HmacKey);
            builder.Services.AddTarsStandardWebhookSigner();
            builder.Services.AddTarsStandardWebhookVerifier();
            builder.Services.AddTarsHttpMessageSigner();
            builder.Services.AddTarsHttpMessageVerifier();
            builder.Services.AddTarsHttpSignatureWebhookProfile();
            builder.Services.AddTarsHttpSignatureWebhookSigner();
            builder.Services.AddTarsHttpSignatureWebhookVerifier();
            builder.Services.AddTarsWebhookDuplicateStore();

            var app = builder.Build();
            app.UseTarsWebhooks();
            app.MapPost("/hooks", async (HttpRequest request) =>
            {
                Interlocked.Increment(ref api._runs);
                api.LastBody = await new StreamReader(request.Body).ReadToEndAsync();
                return Results.NoContent();
            }).RequireTarsWebhook("acme");
            app.MapPost("/flaky", () => Interlocked.Increment(ref api._runs) == 1 ? Results.StatusCode(503) : Results.Ok()).RequireTarsWebhook("acme");
            app.MapPost("/throws", () => { throw new InvalidOperationException("boom"); }).RequireTarsWebhook("acme");
            app.MapPost("/rfc", () => { Interlocked.Increment(ref api._runs); return Results.NoContent(); }).RequireTarsWebhook("partner");
            app.MapPost("/rfc-other", () => { Interlocked.Increment(ref api._runs); return Results.NoContent(); }).RequireTarsWebhook("other");
            app.MapPost("/plain", () => Results.Ok());

            await app.StartAsync();
            api._app = app;
            api.Client = app.GetTestClient();
            return api;
        }

        public Task<HttpResponseMessage> PostStandardAsync(string path, string id, string secret = Secret, DateTimeOffset? signedAt = null)
        {
            var webhook = new OutgoingWebhook(id, signedAt ?? DateTimeOffset.UtcNow, "http://localhost" + path, Encoding.UTF8.GetBytes(Body));
            return PostAsync(path, Services.GetRequiredService<IStandardWebhookSigner>().Sign(webhook, new StandardWebhookKeys([secret])));
        }

        public Task<HttpResponseMessage> PostAsync(string path, IEnumerable<KeyValuePair<string, string>> headers)
        {
            var request = new HttpRequestMessage(HttpMethod.Post, path) { Content = new StringContent(Body, Encoding.UTF8, "application/json") };
            request.Content.Headers.ContentType!.CharSet = null; // the profile signs content-type as sent: application/json
            foreach (var (name, value) in headers)
                request.Headers.TryAddWithoutValidation(name, value);
            return Client.SendAsync(request, TestContext.Current.CancellationToken);
        }

        public async ValueTask DisposeAsync() => await _app.DisposeAsync();
    }
}
