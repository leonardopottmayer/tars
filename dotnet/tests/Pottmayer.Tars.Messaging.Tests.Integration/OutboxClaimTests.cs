using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage;
using Pottmayer.Tars.Messaging.EntityFrameworkCore.Outbox;

namespace Pottmayer.Tars.Messaging.Tests.Integration;

/// <summary>
/// The relay's claim against real databases. Each one runs when its connection string is set
/// (POSTGRES_CONNECTION, SQLSERVER_CONNECTION, MYSQL_CONNECTION, ORACLE_CONNECTION); SQLite always runs, on a file.
/// </summary>
public sealed class OutboxClaimTests
{
    public static TheoryData<string> Databases => ["postgres", "sqlserver", "mysql", "oracle", "sqlite"];

    [Theory]
    [MemberData(nameof(Databases))]
    public async Task Each_due_message_goes_to_one_relay_and_stays_hidden_while_leased(string database)
    {
        var open = Open(database);
        Assert.SkipWhen(open is null, $"No connection string for {database}.");
        var table = "tars_outbox_" + Guid.NewGuid().ToString("N")[..8];
        var ct = TestContext.Current.CancellationToken;

        await using (var db = open!(table))
        {
            await db.GetService<IRelationalDatabaseCreator>().CreateTablesAsync(ct);
            for (var i = 0; i < 10; i++)
                db.Add(OutboxMessage.Enqueue(Guid.NewGuid(), "tests.thing-happened", 1, "{}", null, DateTimeOffset.UtcNow, TimeProvider.System));
            await db.SaveChangesAsync(ct);
        }
        var now = DateTimeOffset.UtcNow; // every message is due from here

        // Three relays at once, each on its own connection.
        var batches = await Task.WhenAll(Enumerable.Range(0, 3).Select(async _ =>
        {
            await using var db = open!(table);
            var dialect = OutboxDialects.For(db.Database.ProviderName);
            dialect.Should().NotBeNull();
            return await OutboxLease.ClaimAsync(db, dialect!, now.AddSeconds(1), now.AddMinutes(1), 4, ct);
        }));
        var claimed = batches.SelectMany(b => b).Select(m => m.Id).ToList();
        claimed.Should().OnlyHaveUniqueItems();

        await using (var db = open!(table))
        {
            var dialect = OutboxDialects.For(db.Database.ProviderName)!;
            var rest = await OutboxLease.ClaimAsync(db, dialect, now.AddSeconds(1), now.AddMinutes(1), 10, ct);
            (claimed.Count + rest.Count).Should().Be(10);
            rest.Select(m => m.Id).Should().NotIntersectWith(claimed);

            (await OutboxLease.ClaimAsync(db, dialect, now.AddSeconds(30), now.AddMinutes(1), 10, ct)).Should().BeEmpty();
            var again = await OutboxLease.ClaimAsync(db, dialect, now.AddMinutes(2), now.AddMinutes(3), 10, ct);
            again.Should().HaveCount(10);
            again.Should().AllSatisfy(m => m.Payload.Should().Be("{}"));
        }
    }

    private static Func<string, OutboxDb>? Open(string database)
    {
        Func<DbContextOptionsBuilder, DbContextOptionsBuilder>? use = database switch
        {
            "postgres" => Env("POSTGRES_CONNECTION") is { } cs ? o => o.UseNpgsql(cs) : null,
            "sqlserver" => Env("SQLSERVER_CONNECTION") is { } cs ? o => o.UseSqlServer(cs) : null,
            "mysql" => Env("MYSQL_CONNECTION") is { } cs ? o => o.UseMySQL(cs) : null,
            "oracle" => Env("ORACLE_CONNECTION") is { } cs ? o => o.UseOracle(cs) : null,
            "sqlite" => o => o.UseSqlite($"Data Source={SqliteFile};Default Timeout=30"),
            _ => null,
        };
        return use is null ? null : table => new OutboxDb(use(new DbContextOptionsBuilder()).Options, table);
    }

    private static readonly string SqliteFile = Path.Combine(Path.GetTempPath(), $"tars-outbox-{Guid.NewGuid():N}.db");

    private static string? Env(string name) => Environment.GetEnvironmentVariable(name) is { Length: > 0 } value ? value : null;

    private sealed class OutboxDb(DbContextOptions options, string table) : DbContext(options)
    {
        protected override void OnModelCreating(ModelBuilder modelBuilder) => modelBuilder.AddTarsOutbox(table: table);

        // Each table name is a different model.
        protected override void OnConfiguring(DbContextOptionsBuilder optionsBuilder)
            => optionsBuilder.ReplaceService<IModelCacheKeyFactory, TableModelCacheKey>();

        public string Table => table;
    }

    private sealed class TableModelCacheKey : IModelCacheKeyFactory
    {
        public object Create(DbContext context, bool designTime) => (((OutboxDb)context).Table, designTime);
    }
}
