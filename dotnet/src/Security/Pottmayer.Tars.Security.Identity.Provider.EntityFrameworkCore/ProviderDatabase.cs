using Microsoft.EntityFrameworkCore;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using RelationalDataContext = Pottmayer.Tars.Data.Relational.DataContext.DataContext;

namespace Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore;

/// <summary>
/// Runs one store call in a data context of its own, saved before it returns: a consumed code or a revoked grant is
/// stored even when the call happens inside the application's unit of work, which may still roll back.
/// </summary>
internal sealed class ProviderDatabase(IDataContextFactory contexts, string databaseKey)
{
    public async Task<T> RunAsync<T>(Func<DbContext, CancellationToken, Task<T>> work, CancellationToken cancellationToken)
    {
        await using var context = await contexts.CreateIsolatedAsync(databaseKey, cancellationToken).ConfigureAwait(false);
        var db = (context as RelationalDataContext)?.DbContext
            ?? throw new InvalidOperationException($"The database '{databaseKey}' is not relational: the identity provider tables need EF Core.");
        var result = await work(db, cancellationToken).ConfigureAwait(false);
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return result;
    }

    public Task RunAsync(Func<DbContext, CancellationToken, Task> work, CancellationToken cancellationToken)
        => RunAsync<bool>(async (db, ct) => { await work(db, ct).ConfigureAwait(false); return true; }, cancellationToken);
}
