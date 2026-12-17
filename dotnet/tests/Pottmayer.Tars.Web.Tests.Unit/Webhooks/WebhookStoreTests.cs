using System.Text;
using AwesomeAssertions;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Moq;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Messaging.EntityFrameworkCore.Outbox;
using Pottmayer.Tars.Security.DataProtection.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Delivery;
using Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore;

namespace Pottmayer.Tars.Web.Tests.Unit.Webhooks;

/// <summary>The webhook tables on SQLite, and the publisher's fan-out.</summary>
public sealed class WebhookStoreTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2026, 12, 17, 13, 0, 0, TimeSpan.Zero);
    private readonly SqliteConnection _connection = new("Data Source=:memory:");

    public WebhookStoreTests() => _connection.Open();

    public void Dispose() => _connection.Dispose();

    [Fact]
    public async Task Claims_due_messages_once_and_records_their_outcome()
    {
        var ct = TestContext.Current.CancellationToken;
        WebhookEndpoint endpoint;
        await using (var db = Open())
        {
            await db.Database.EnsureCreatedAsync(ct);
            endpoint = WebhookEndpoint.Create("https://hooks.example.com/a", WebhookScheme.StandardWebhooks, "whsec_x", new Protector(), new Clock());
            db.Add(endpoint);
            db.Add(WebhookMessage.Create(endpoint.Id, Guid.CreateVersion7(), "orders.order-paid", [1, 2, 3], Now));
            db.Add(WebhookMessage.Create(endpoint.Id, Guid.CreateVersion7(), "orders.order-paid", [4], Now.AddMinutes(10)));
            await db.SaveChangesAsync(ct);
        }

        IReadOnlyList<WebhookDelivery> leased;
        await using (var db = Open())
        {
            leased = await WebhookLease.ClaimAsync(db, OutboxDialects.Sqlite, Now, Now.AddMinutes(5), 10, ct);
            leased.Should().ContainSingle();
            leased[0].Body.Should().Equal(1, 2, 3);
            leased[0].Endpoint.Should().BeEquivalentTo(new { endpoint.Id, endpoint.Url, ProtectedSecret = "protected:whsec_x", Disabled = false });

            (await WebhookLease.ClaimAsync(db, OutboxDialects.Sqlite, Now.AddMinutes(1), Now.AddMinutes(5), 10, ct))
                .Should().BeEmpty("the first message is leased and the second is not due");
        }

        await using (var db = Open())
        {
            await WebhookLease.RecordAsync(db, [new WebhookDeliveryResult(leased[0].MessageId, endpoint.Id, Now, false, null, true, 410, "gone")], ct);
            await db.SaveChangesAsync(ct);
        }

        await using (var db = Open())
        {
            var message = await db.Set<WebhookMessage>().SingleAsync(m => m.Id == leased[0].MessageId, ct);
            message.Should().BeEquivalentTo(new { Attempts = 1, Status = WebhookMessageStatus.Failed, NextAttemptAt = (DateTimeOffset?)null, LastStatusCode = (int?)410, LastError = "gone" });
            var stored = await db.Set<WebhookEndpoint>().SingleAsync(ct);
            stored.Should().BeEquivalentTo(new { IsEnabled = false, DisabledAt = (DateTimeOffset?)Now, FailingSince = (DateTimeOffset?)Now });

            (await WebhookLease.ClaimAsync(db, OutboxDialects.Sqlite, Now.AddMinutes(20), Now.AddMinutes(25), 10, ct))
                .Should().ContainSingle("a failed message is never claimed again").Which.Endpoint.Disabled.Should().BeTrue();
        }
    }

    [Fact]
    public void A_message_ends_delivered_or_failed()
    {
        var message = WebhookMessage.Create(Guid.CreateVersion7(), Guid.CreateVersion7(), "t", [], Now);
        message.Record(new(message.Id, message.EndpointId, Now, false, null, false, 500, "boom"));
        message.Should().BeEquivalentTo(new { Status = WebhookMessageStatus.Failed, NextAttemptAt = (DateTimeOffset?)null, Attempts = 1 });

        message.Resend(new Clock());
        message.Should().BeEquivalentTo(new { Status = WebhookMessageStatus.Pending, NextAttemptAt = (DateTimeOffset?)Now, Attempts = 0 });

        message.Record(new(message.Id, message.EndpointId, Now, true, null, false, 204, null));
        message.Should().BeEquivalentTo(new { Status = WebhookMessageStatus.Delivered, DeliveredAt = (DateTimeOffset?)Now, Attempts = 1 });
    }

    [Fact]
    public void An_endpoint_validates_what_it_is_given()
    {
        var create = (string url, WebhookScheme scheme, string? keyId) => () => WebhookEndpoint.Create(url, scheme, "s", new Protector(), new Clock(), keyId: keyId, algorithm: keyId is null ? null : "ed25519");
        create("ftp://x", WebhookScheme.StandardWebhooks, null).Should().Throw<ArgumentException>();
        create("https://x", WebhookScheme.HttpSignatures, null).Should().Throw<ArgumentException>();
        create("https://x", WebhookScheme.HttpSignatures, "key-1").Should().NotThrow();

        var endpoint = WebhookEndpoint.Create("https://x", WebhookScheme.StandardWebhooks, "s", new Protector(), new Clock(), ["a.b", "c.d"]);
        endpoint.Subscribes("a.b").Should().BeTrue();
        endpoint.Subscribes("e.f").Should().BeFalse();
        endpoint.Subscribe(null);
        endpoint.Subscribes("e.f").Should().BeTrue();
    }

    [Fact]
    public async Task Publishes_one_message_per_enabled_subscribed_endpoint_with_one_body()
    {
        var ct = TestContext.Current.CancellationToken;
        var clock = new Clock();
        var a = WebhookEndpoint.Create("https://a", WebhookScheme.StandardWebhooks, "s", new Protector(), clock, ["orders.order-paid"]);
        var b = WebhookEndpoint.Create("https://b", WebhookScheme.StandardWebhooks, "s", new Protector(), clock);
        var other = WebhookEndpoint.Create("https://c", WebhookScheme.StandardWebhooks, "s", new Protector(), clock, ["orders.order-shipped"]);
        var off = WebhookEndpoint.Create("https://d", WebhookScheme.StandardWebhooks, "s", new Protector(), clock);
        off.Disable(clock);

        var endpoints = new Mock<IWebhookEndpointRepository>();
        endpoints.Setup(r => r.ListAsync("acme", It.IsAny<CancellationToken>())).ReturnsAsync([a, b, other, off]);
        var added = new List<WebhookMessage>();
        var messages = new Mock<IWebhookMessageRepository>();
        messages.Setup(r => r.AddAsync(It.IsAny<WebhookMessage>(), It.IsAny<CancellationToken>()))
            .Callback<WebhookMessage, CancellationToken>((m, _) => added.Add(m)).Returns(Task.CompletedTask);
        var context = new Mock<IDataContext>();
        context.Setup(c => c.AcquireRepository<IWebhookEndpointRepository>()).Returns(endpoints.Object);
        context.Setup(c => c.AcquireRepository<IWebhookMessageRepository>()).Returns(messages.Object);
        var accessor = new Mock<IDataContextAccessor>();
        accessor.Setup(x => x.Current).Returns(context.Object);

        var id = Guid.CreateVersion7();
        await new EntityFrameworkWebhookPublisher(accessor.Object, new JsonWebhookPayloadSerializer(), clock)
            .PublishAsync(new WebhookEvent(id, "orders.order-paid", 1, Now, new { OrderId = "42", Total = 149.90m }), "acme", ct);

        added.Select(m => m.EndpointId).Should().Equal(a.Id, b.Id);
        added.Should().AllSatisfy(m => m.WebhookId.Should().Be(id));
        added[0].Body.Should().BeSameAs(added[1].Body);
        Encoding.UTF8.GetString(added[0].Body).Should().Be(
            """{"type":"orders.order-paid","version":1,"timestamp":"2026-12-17T13:00:00Z","data":{"orderId":"42","total":"149.90"}}""");
    }

    [Fact]
    public async Task Refuses_to_publish_outside_a_unit_of_work()
    {
        var publisher = new EntityFrameworkWebhookPublisher(Mock.Of<IDataContextAccessor>(), new JsonWebhookPayloadSerializer(), new Clock());
        await FluentActions.Awaiting(() => publisher.PublishAsync(new WebhookEvent(Guid.CreateVersion7(), "t", 1, Now, null), cancellationToken: TestContext.Current.CancellationToken))
            .Should().ThrowAsync<InvalidOperationException>();
    }

    private WebhookDb Open() => new(new DbContextOptionsBuilder().UseSqlite(_connection).Options);

    private sealed class WebhookDb(DbContextOptions options) : DbContext(options)
    {
        protected override void OnModelCreating(ModelBuilder modelBuilder) => modelBuilder.AddTarsWebhooks();
    }

    private sealed class Clock : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class Protector : ISecretProtector
    {
        public string Protect(string plaintext) => throw new NotSupportedException();
        public string Unprotect(string ciphertext) => throw new NotSupportedException();
        public string Protect(string plaintext, string context) => "protected:" + plaintext;
        public string Unprotect(string ciphertext, string context) => ciphertext["protected:".Length..];
    }
}
