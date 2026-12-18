using System.Net;
using System.Text;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.DataProtection.Abstractions;
using Pottmayer.Tars.Security.Signatures.DI;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.DI;
using Pottmayer.Tars.Web.Http.Webhooks.Delivery;
using Pottmayer.Tars.Web.Http.Webhooks.Options;

namespace Pottmayer.Tars.Web.Tests.Unit.Webhooks;

/// <summary>The dispatcher's decisions, and the HTTP sender against a stub receiver.</summary>
public class WebhookDispatcherTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 17, 13, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task Records_a_delivered_message()
    {
        var (store, results) = await Dispatch(new WebhookAttemptResult(204));
        results.Should().ContainSingle().Which.Should().BeEquivalentTo(new { Delivered = true, NextAttemptAt = (DateTimeOffset?)null, DisableEndpoint = false });
    }

    [Fact]
    public async Task Retries_a_failure_on_the_schedule()
    {
        var (_, results) = await Dispatch(new WebhookAttemptResult(500), attempts: 2);
        results[0].Delivered.Should().BeFalse();
        results[0].NextAttemptAt.Should().Be(Now + TimeSpan.FromMinutes(30)); // the delay before attempt 4
        results[0].StatusCode.Should().Be(500);
    }

    [Fact]
    public async Task Honors_retry_after_when_it_asks_for_more()
    {
        var (_, results) = await Dispatch(new WebhookAttemptResult(429, "3600"));
        results[0].NextAttemptAt.Should().Be(Now + TimeSpan.FromHours(1));
    }

    [Fact]
    public async Task Fails_for_good_after_the_last_attempt()
    {
        var (_, results) = await Dispatch(new WebhookAttemptResult(503), attempts: 9);
        results[0].Should().BeEquivalentTo(new { Delivered = false, NextAttemptAt = (DateTimeOffset?)null, DisableEndpoint = false });
    }

    [Fact]
    public async Task Disables_the_endpoint_on_410()
    {
        var (_, results) = await Dispatch(new WebhookAttemptResult(410));
        results[0].Should().BeEquivalentTo(new { Delivered = false, NextAttemptAt = (DateTimeOffset?)null, DisableEndpoint = true });
    }

    [Fact]
    public async Task Disables_an_endpoint_failing_for_five_days()
    {
        var (_, results) = await Dispatch(new WebhookAttemptResult(500), failingSince: Now - TimeSpan.FromDays(5));
        results[0].DisableEndpoint.Should().BeTrue();

        (_, results) = await Dispatch(new WebhookAttemptResult(500), failingSince: Now - TimeSpan.FromDays(4));
        results[0].DisableEndpoint.Should().BeFalse();
    }

    [Fact]
    public async Task Fails_a_message_to_a_disabled_endpoint_unsent()
    {
        var (_, results) = await Dispatch(new WebhookAttemptResult(204), disabled: true);
        results[0].Should().BeEquivalentTo(new { Delivered = false, NextAttemptAt = (DateTimeOffset?)null, StatusCode = (int?)null });
    }

    [Fact]
    public async Task Retries_when_the_sender_throws()
    {
        var sender = new StubSender(_ => throw new InvalidOperationException("bad secret"));
        var (_, results) = await Dispatch(sender);
        results[0].Error.Should().Be("bad secret");
        results[0].NextAttemptAt.Should().Be(Now + TimeSpan.FromSeconds(5));
    }

    [Fact]
    public async Task Sends_a_signed_request_a_standard_webhooks_receiver_accepts()
    {
        HttpRequestMessage? sent = null;
        byte[]? sentBody = null;
        var secret = "whsec_" + Convert.ToBase64String(Encoding.UTF8.GetBytes("0123456789abcdef0123456789abcdef"));
        var sender = Sender(async request =>
        {
            sent = request;
            sentBody = await request.Content!.ReadAsByteArrayAsync();
            return new HttpResponseMessage(HttpStatusCode.NoContent);
        }, out var services);

        var delivery = Delivery(secret: "protected:" + secret);
        var result = await sender.SendAsync(delivery, TestContext.Current.CancellationToken);

        result.StatusCode.Should().Be(204);
        sent!.Method.Should().Be(HttpMethod.Post);
        sent.Content!.Headers.ContentType!.MediaType.Should().Be("application/json");
        sentBody.Should().Equal(delivery.Body);
        var incoming = new IncomingWebhook("POST", delivery.Endpoint.Url,
            [.. sent.Headers.SelectMany(h => h.Value.Select(v => new KeyValuePair<string, string>(h.Key, v)))], sentBody!);
        incoming.Header(WebhookHeaders.Id).Should().Be(delivery.WebhookId.ToString());
        services.GetRequiredService<IStandardWebhookVerifier>().Verify(incoming, new StandardWebhookKeys([secret])).IsSuccess.Should().BeTrue();
    }

    [Fact]
    public async Task Reports_retry_after_and_failures_without_throwing()
    {
        var sender = Sender(_ => Task.FromResult(new HttpResponseMessage(HttpStatusCode.TooManyRequests) { Headers = { { "Retry-After", "120" } } }), out _);
        (await sender.SendAsync(Delivery(), TestContext.Current.CancellationToken)).Should().BeEquivalentTo(new { StatusCode = (int?)429, RetryAfter = "120" });

        sender = Sender(_ => Task.FromResult(new HttpResponseMessage(HttpStatusCode.InternalServerError) { Headers = { { "Retry-After", "120" } } }), out _);
        (await sender.SendAsync(Delivery(), TestContext.Current.CancellationToken)).RetryAfter.Should().BeNull();

        sender = Sender(_ => throw new HttpRequestException("connection refused"), out _);
        (await sender.SendAsync(Delivery(), TestContext.Current.CancellationToken)).Should().BeEquivalentTo(new { StatusCode = (int?)null, Error = "connection refused" });

        sender = Sender(_ => throw new TaskCanceledException(), out _);
        (await sender.SendAsync(Delivery(), TestContext.Current.CancellationToken)).StatusCode.Should().BeNull();
    }

    [Fact]
    public async Task Purges_what_was_delivered_before_the_retention()
    {
        var options = Microsoft.Extensions.Options.Options.Create(new WebhooksOptions());
        var store = new StubStore([]);
        var dispatcher = new WebhookDispatcher(store, new StubSender(_ => new(204)), new StandardWebhookRetryPolicy(options), options, new Clock(), NullLogger<WebhookDispatcher>.Instance);
        (await dispatcher.PurgeOnceAsync(TestContext.Current.CancellationToken)).Should().Be(3);
        store.Purged.Should().Be((Now - TimeSpan.FromDays(7), 500));

        options.Value.PurgeEnabled = false;
        store = new StubStore([]);
        dispatcher = new WebhookDispatcher(store, new StubSender(_ => new(204)), new StandardWebhookRetryPolicy(options), options, new Clock(), NullLogger<WebhookDispatcher>.Instance);
        (await dispatcher.PurgeOnceAsync(TestContext.Current.CancellationToken)).Should().Be(0);
        store.Purged.Should().BeNull();
    }

    private static Task<(StubStore, IReadOnlyList<WebhookDeliveryResult>)> Dispatch(
        WebhookAttemptResult answer, int attempts = 0, DateTimeOffset? failingSince = null, bool disabled = false)
        => Dispatch(new StubSender(_ => answer), attempts, failingSince, disabled);

    private static async Task<(StubStore, IReadOnlyList<WebhookDeliveryResult>)> Dispatch(
        StubSender sender, int attempts = 0, DateTimeOffset? failingSince = null, bool disabled = false)
    {
        var delivery = Delivery(attempts: attempts, failingSince: failingSince, disabled: disabled);
        var store = new StubStore([delivery]);
        var options = Options.Create(new WebhooksOptions { MaxJitter = 0 });
        var dispatcher = new WebhookDispatcher(store, sender, new StandardWebhookRetryPolicy(options), options, new Clock(), NullLogger<WebhookDispatcher>.Instance);
        (await dispatcher.DispatchOnceAsync(TestContext.Current.CancellationToken)).Should().Be(1);
        return (store, store.Recorded);
    }

    private static WebhookDelivery Delivery(string secret = "protected:whsec_MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3", int attempts = 0, DateTimeOffset? failingSince = null, bool disabled = false)
        => new(Guid.CreateVersion7(), Guid.CreateVersion7(), Encoding.UTF8.GetBytes("""{"type":"orders.order-paid"}"""), attempts,
            new WebhookDeliveryEndpoint(Guid.CreateVersion7(), "https://hooks.example.com/orders", WebhookScheme.StandardWebhooks,
                secret, null, null, disabled, failingSince));

    private static HttpWebhookSender Sender(Func<HttpRequestMessage, Task<HttpResponseMessage>> receiver, out ServiceProvider services)
    {
        var collection = new ServiceCollection();
        collection.AddSingleton<TimeProvider>(new Clock());
        collection.AddOptions<WebhooksOptions>();
        collection.AddTarsSignatureAlgorithmCatalog();
        collection.AddTarsSignatureHmacSha256();
        collection.AddTarsStandardWebhookSigner();
        collection.AddTarsStandardWebhookVerifier();
        services = collection.BuildServiceProvider();
        return new HttpWebhookSender(new Clients(receiver), new Protector(), new Clock(), services.GetRequiredService<IStandardWebhookSigner>());
    }

    private sealed class Clock : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class StubSender(Func<WebhookDelivery, WebhookAttemptResult> answer) : IWebhookSender
    {
        public Task<WebhookAttemptResult> SendAsync(WebhookDelivery delivery, CancellationToken cancellationToken = default)
            => Task.FromResult(answer(delivery));
    }

    private sealed class StubStore(IReadOnlyList<WebhookDelivery> due) : IWebhookDeliveryStore
    {
        public IReadOnlyList<WebhookDeliveryResult> Recorded { get; private set; } = [];

        public Task<IReadOnlyList<WebhookDelivery>> LeaseDueAsync(DateTimeOffset now, DateTimeOffset leaseUntil, int batchSize, CancellationToken cancellationToken = default)
            => Task.FromResult(due);

        public Task RecordAsync(IReadOnlyList<WebhookDeliveryResult> results, CancellationToken cancellationToken = default)
        {
            Recorded = results;
            return Task.CompletedTask;
        }

        public (DateTimeOffset Before, int BatchSize)? Purged { get; private set; }

        public Task<int> PurgeAsync(DateTimeOffset deliveredBefore, int batchSize, CancellationToken cancellationToken = default)
        {
            Purged = (deliveredBefore, batchSize);
            return Task.FromResult(3);
        }
    }

    // Protect/Unprotect that only checks the context, so a test can see the right one is used.
    private sealed class Protector : ISecretProtector
    {
        public string Protect(string plaintext) => throw new NotSupportedException();
        public string Unprotect(string ciphertext) => throw new NotSupportedException();
        public string Protect(string plaintext, string context) => "protected:" + plaintext;

        public string Unprotect(string ciphertext, string context)
        {
            context.Should().StartWith("tars.webhooks.");
            return ciphertext["protected:".Length..];
        }
    }

    private sealed class Clients(Func<HttpRequestMessage, Task<HttpResponseMessage>> receiver) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name)
        {
            name.Should().Be(HttpWebhookSender.ClientName);
            return new HttpClient(new Handler(receiver));
        }
    }

    private sealed class Handler(Func<HttpRequestMessage, Task<HttpResponseMessage>> receiver) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) => receiver(request);
    }
}
