namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Outbox;

/// <summary>The dialects Tars knows, by EF Core provider.</summary>
public static class OutboxDialects
{
    /// <summary>PostgreSQL: <c>FOR UPDATE SKIP LOCKED</c>.</summary>
    public static IOutboxDialect PostgreSql { get; } = new Dialect((t, id, w, o, n) => $"SELECT * FROM {t} WHERE {w} ORDER BY {o} LIMIT {n} FOR UPDATE SKIP LOCKED");

    /// <summary>MySQL 8 and MariaDB 10.6 or later: <c>FOR UPDATE SKIP LOCKED</c>.</summary>
    public static IOutboxDialect MySql { get; } = PostgreSql;

    /// <summary>SQL Server and Azure SQL: <c>UPDLOCK, READPAST</c>.</summary>
    public static IOutboxDialect SqlServer { get; } = new Dialect((t, id, w, o, n) => $"SELECT TOP ({n}) * FROM {t} WITH (UPDLOCK, READPAST, ROWLOCK) WHERE {w} ORDER BY {o}");

    /// <summary>
    /// SQLite: no lock clause. It has one writer at a time, and Microsoft.Data.Sqlite starts transactions with
    /// <c>BEGIN IMMEDIATE</c>, so a second relay waits until the first has claimed.
    /// </summary>
    public static IOutboxDialect Sqlite { get; } = new Dialect((t, id, w, o, n) => $"SELECT * FROM {t} WHERE {w} ORDER BY {o} LIMIT {n}");

    /// <summary>Oracle 12c or later: <c>FOR UPDATE SKIP LOCKED</c>, with the limit in a subquery (Oracle refuses it next to the lock).</summary>
    public static IOutboxDialect Oracle { get; } = new Dialect((t, id, w, o, n) =>
        $"SELECT * FROM {t} WHERE {id} IN (SELECT {id} FROM (SELECT {id} FROM {t} WHERE {w} ORDER BY {o}) WHERE ROWNUM <= {n}) FOR UPDATE SKIP LOCKED");

    private static readonly Dictionary<string, IOutboxDialect> ByProvider = new(StringComparer.Ordinal)
    {
        ["Npgsql.EntityFrameworkCore.PostgreSQL"] = PostgreSql,
        ["Microsoft.EntityFrameworkCore.SqlServer"] = SqlServer,
        ["MySql.EntityFrameworkCore"] = MySql,
        ["Pomelo.EntityFrameworkCore.MySql"] = MySql,
        ["Microsoft.EntityFrameworkCore.Sqlite"] = Sqlite,
        ["Oracle.EntityFrameworkCore"] = Oracle,
    };

    /// <summary>The dialect Tars knows for <paramref name="providerName"/>, or null.</summary>
    public static IOutboxDialect? For(string? providerName)
        => providerName is not null && ByProvider.TryGetValue(providerName, out var dialect) ? dialect : null;

    private sealed class Dialect(Func<string, string, string, string, int, string> select) : IOutboxDialect
    {
        public string SelectAndLock(string table, string id, string where, string orderBy, int batchSize)
            => select(table, id, where, orderBy, batchSize);
    }
}
