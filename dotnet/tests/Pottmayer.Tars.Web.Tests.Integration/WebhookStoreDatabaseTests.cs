using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;
using Pottmayer.Tars.Messaging.EntityFrameworkCore.Outbox;
using Pottmayer.Tars.Security.DataProtection.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore;

namespace Pottmayer.Tars.Web.Tests.Integration;

/// <summary>
/// The webhook tables against real databases: PostgreSQL with the DDL the package ships (when POSTGRES_CONNECTION is
/// set), and SQLite, always, on a file.
/// </summary>
public sealed class WebhookStoreDatabaseTests
{
    public static TheoryData<string> Databases => ["postgres", "sqlite"];

    [Theory]
    [MemberData(nameof(Databases))]
    public async Task Claims_records_and_purges_on_a_real_database(string database)
    {
        var ct = TestContext.Current.CancellationToken;
        var open = await PrepareAsync(database, ct);
        Assert.SkipWhen(open is null, $"No connection string for {database}.");
        var now = DateTimeOffset.UtcNow;
        var clock = new FixedClock(now);

        WebhookEndpoint endpoint;
        await using (var db = open!())
        {
            endpoint = WebhookEndpoint.Create("https://hooks.example.com/a", WebhookScheme.StandardWebhooks, "whsec_x", new Protector(), clock);
            db.Add(endpoint);
            for (var i = 0; i < 10; i++)
                db.Add(WebhookMessage.Create(endpoint.Id, Guid.CreateVersion7(), "orders.order-paid", [(byte)i], now));
            await db.SaveChangesAsync(ct);
        }

        // Three dispatchers at once, each on its own connection: every message goes to one of them.
        var batches = await Task.WhenAll(Enumerable.Range(0, 3).Select(async _ =>
        {
            await using var db = open!();
            return await WebhookLease.ClaimAsync(db, Dialect(db), now.AddSeconds(1), now.AddMinutes(5), 4, ct);
        }));
        var claimed = batches.SelectMany(b => b).ToList();
        claimed.Select(d => d.MessageId).Should().OnlyHaveUniqueItems();
        claimed.Should().AllSatisfy(d => d.Endpoint.Url.Should().Be(endpoint.Url));
        await using (var db = open!())
        {
            var rest = await WebhookLease.ClaimAsync(db, Dialect(db), now.AddSeconds(1), now.AddMinutes(5), 10, ct);
            (claimed.Count + rest.Count).Should().Be(10);
            claimed.AddRange(rest);
            (await WebhookLease.ClaimAsync(db, Dialect(db), now.AddMinutes(1), now.AddMinutes(5), 10, ct)).Should().BeEmpty("all are leased");
        }

        // Eight delivered (six long ago, two minutes ago), then two failing twice: the endpoint keeps its first failure.
        var delivered = claimed.Take(8).ToList();
        var failing = claimed.Skip(8).ToList();
        await using (var db = open!())
        {
            List<WebhookDeliveryResult> results =
            [
                .. delivered.Select((d, i) => new WebhookDeliveryResult(d.MessageId, endpoint.Id, i < 6 ? now.AddDays(-8) : now.AddMinutes(-3), true, null, false, 204, null)),
                .. failing.Select(d => new WebhookDeliveryResult(d.MessageId, endpoint.Id, now.AddMinutes(-2), false, now.AddMinutes(-1), false, 500, "boom")),
            ];
            await WebhookLease.RecordAsync(db, results, ct);
            await db.SaveChangesAsync(ct);
        }
        await using (var db = open!())
        {
            var again = await WebhookLease.ClaimAsync(db, Dialect(db), now, now.AddMinutes(5), 10, ct);
            again.Select(d => d.MessageId).Should().BeEquivalentTo(failing.Select(d => d.MessageId), "only the failed ones are due again");
            await WebhookLease.RecordAsync(db, failing.Select(d => new WebhookDeliveryResult(d.MessageId, endpoint.Id, now, false, null, false, 500, "boom")).ToList(), ct);
            await db.SaveChangesAsync(ct);
        }
        await using (var db = open!())
        {
            var stored = await db.Set<WebhookEndpoint>().SingleAsync(ct);
            stored.FailingSince.Should().BeCloseTo(now.AddMinutes(-2), TimeSpan.FromMilliseconds(1), "a later failure keeps the first one");
            (await db.Set<WebhookMessage>().CountAsync(m => m.Status == WebhookMessageStatus.Failed, ct)).Should().Be(2);
        }

        // One old delivery is resent: pending again, it keeps its old delivered_at and must survive the purge.
        await using (var db = open!())
        {
            var resent = await db.Set<WebhookMessage>().SingleAsync(m => m.Id == delivered[0].MessageId, ct);
            resent.Resend(clock);
            await db.SaveChangesAsync(ct);
        }

        // The purge takes the other five old deliveries in batches, and keeps the recent, resent and failed ones.
        var purged = 0;
        for (var pass = 0; pass < 3; pass++)
        {
            await using var db = open!();
            purged += await WebhookLease.PurgeAsync(db, now.AddDays(-7), 4, ct);
            await db.SaveChangesAsync(ct);
        }
        purged.Should().Be(5);
        await using (var db = open!())
        {
            var left = await db.Set<WebhookMessage>().ToListAsync(ct);
            left.Should().HaveCount(5);
            left.Count(m => m.Status == WebhookMessageStatus.Delivered).Should().Be(2);
            left.Should().ContainSingle(m => m.Id == delivered[0].MessageId).Which.Status.Should().Be(WebhookMessageStatus.Pending);
        }
    }

    private static IOutboxDialect Dialect(DbContext db) => OutboxDialects.For(db.Database.ProviderName)!;

    // A fresh schema (PostgreSQL, from the shipped DDL) or file (SQLite) per test.
    private static async Task<Func<WebhookDb>?> PrepareAsync(string database, CancellationToken ct)
    {
        switch (database)
        {
            case "postgres":
                if (Environment.GetEnvironmentVariable("POSTGRES_CONNECTION") is not { Length: > 0 } cs)
                    return null;
                var schema = "tars_webhooks_" + Guid.NewGuid().ToString("N")[..8];
                var ddl = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "webhooks.postgres.sql"), ct);
                await using (var connection = new NpgsqlConnection(cs))
                {
                    await connection.OpenAsync(ct);
                    await using var command = new NpgsqlCommand($"create schema {schema};\n{ddl.Replace("{schema}", schema)}", connection);
                    await command.ExecuteNonQueryAsync(ct);
                }
                return () => new WebhookDb(new DbContextOptionsBuilder().UseNpgsql(cs).Options, schema);

            case "sqlite":
                var file = Path.Combine(Path.GetTempPath(), $"tars-webhooks-{Guid.NewGuid():N}.db");
                Func<WebhookDb> open = () => new WebhookDb(new DbContextOptionsBuilder().UseSqlite($"Data Source={file};Default Timeout=30").Options, null);
                await using (var db = open())
                    await db.GetService<IRelationalDatabaseCreator>().CreateTablesAsync(ct);
                return open;

            default:
                return null;
        }
    }

    private sealed class WebhookDb(DbContextOptions options, string? schema) : DbContext(options)
    {
        protected override void OnModelCreating(ModelBuilder modelBuilder) => modelBuilder.AddTarsWebhooks(schema);
    }

    private sealed class FixedClock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }

    private sealed class Protector : ISecretProtector
    {
        public string Protect(string plaintext) => plaintext;
        public string Unprotect(string ciphertext) => ciphertext;
        public string Protect(string plaintext, string context) => plaintext;
        public string Unprotect(string ciphertext, string context) => ciphertext;
    }
}
