namespace Pottmayer.Tars.Messaging.EntityFrameworkCore.Outbox;

/// <summary>
/// What differs between databases when the relay claims due messages: how a query locks the rows it reads and
/// skips the rows another relay holds. Tars knows PostgreSQL, SQL Server, MySQL, SQLite and Oracle
/// (<see cref="OutboxDialects"/>); for another database, implement this and return it from your
/// <see cref="IOutboxDialectResolver"/>.
/// </summary>
public interface IOutboxDialect
{
    /// <summary>
    /// A SELECT of every column of <paramref name="table"/>, for at most <paramref name="batchSize"/> rows matching
    /// <paramref name="where"/> in <paramref name="orderBy"/> order, that locks them until the transaction ends and
    /// skips rows another transaction holds. Identifiers come already delimited; <paramref name="where"/> holds the
    /// parameter <c>{0}</c>, which must stay in the result.
    /// </summary>
    string SelectAndLock(string table, string id, string where, string orderBy, int batchSize);
}
