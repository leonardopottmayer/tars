using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;

namespace Pottmayer.Tars.Examples.Webhooks.Tests;

/// <summary>
/// The example over real HTTP (Kestrel on a free port): it registers itself as the endpoint of both schemes, records an
/// order's webhook, sends it, and receives it on each source once.
/// </summary>
public sealed class WebhooksExampleTests : IAsyncLifetime
{
    private const string StandardSecret = "whsec_ZXhhbXBsZS1zdGFuZGFyZC1zZWNyZXQtMzItYnl0ZXM=";
    private const string RfcSecret = "ZXhhbXBsZS1yZmMtOTQyMS1obWFjLXNlY3JldC0zMiE=";

    private readonly string _database = Path.Combine(Path.GetTempPath(), $"tars-webhooks-example-{Guid.NewGuid():N}.db");
    private WebApplicationFactory<Program> _factory = null!;
    private HttpClient _client = null!;

    public ValueTask InitializeAsync()
    {
        _factory = new WebApplicationFactory<Program>().WithWebHostBuilder(b => b
            .UseSetting("Tars:Data:Connections:default:ConnectionString", $"Data Source={_database}")
            .UseSetting("urls", "http://127.0.0.1:0")
            .UseSetting("Tars:Web:Http:Webhooks:PollingInterval", "01:00:00")); // the test dispatches by hand
        _factory.UseKestrel();
        _factory.StartServer();
        _client = _factory.CreateClient();
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        _client.Dispose();
        await _factory.DisposeAsync();
    }

    [Fact]
    public async Task Sends_an_order_webhook_to_itself_with_both_schemes()
    {
        var ct = TestContext.Current.CancellationToken;
        var self = _client.BaseAddress!.ToString().TrimEnd('/');
        (await _client.PostAsJsonAsync("/endpoints", new { Url = $"{self}/hooks/standard", Scheme = "StandardWebhooks", Secret = StandardSecret }, ct)).EnsureSuccessStatusCode();
        (await _client.PostAsJsonAsync("/endpoints", new { Url = $"{self}/hooks/rfc", Scheme = "HttpSignatures", Secret = RfcSecret, KeyId = "example-rfc-key", Algorithm = "hmac-sha256" }, ct)).EnsureSuccessStatusCode();

        (await _client.PostAsync("/orders/42/paid", null, ct)).StatusCode.Should().Be(HttpStatusCode.Accepted);
        var sent = await _client.PostAsync("/dispatch", null, ct);
        JsonDocument.Parse(await sent.Content.ReadAsStringAsync(ct)).RootElement.GetProperty("sent").GetInt32().Should().Be(2);

        var received = JsonDocument.Parse(await _client.GetStringAsync("/received", ct)).RootElement.EnumerateArray().ToList();
        received.Select(r => r.GetProperty("source").GetString()).Should().BeEquivalentTo(["standard", "rfc"]);
        received.Select(r => r.GetProperty("id").GetString()).Distinct().Should().ContainSingle("both endpoints get the event id as webhook-id");
        received.Should().AllSatisfy(r =>
        {
            var body = JsonDocument.Parse(r.GetProperty("body").GetString()!).RootElement;
            body.GetProperty("type").GetString().Should().Be("orders.order-paid");
            body.GetProperty("data").GetProperty("orderId").GetString().Should().Be("42");
        });

        var again = await (await _client.PostAsync("/dispatch", null, ct)).Content.ReadFromJsonAsync<JsonElement>(ct);
        again.GetProperty("sent").GetInt32().Should().Be(0, "both were delivered");
    }

    [Fact]
    public async Task Refuses_an_unsigned_webhook()
    {
        var response = await _client.PostAsync("/hooks/standard", new StringContent("{}"), TestContext.Current.CancellationToken);
        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }
}
