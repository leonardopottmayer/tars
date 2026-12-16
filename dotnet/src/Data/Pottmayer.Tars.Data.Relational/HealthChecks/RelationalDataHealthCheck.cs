using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Data.Abstractions.Keys;
using RelationalDataContext = Pottmayer.Tars.Data.Relational.DataContext.DataContext;

namespace Pottmayer.Tars.Data.Relational.HealthChecks;

/// <summary>Readiness of a relational database: opens a connection through the same factory the app uses.</summary>
internal sealed class RelationalDataHealthCheck(IServiceScopeFactory scopes, string databaseKey) : IHealthCheck
{
    public async Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
    {
        await using var scope = scopes.CreateAsyncScope();
        var factory = scope.ServiceProvider.GetServices<IKeyedDataContextFactory>().FirstOrDefault(f => f.DatabaseKey == databaseKey)
            ?? throw new InvalidOperationException($"No relational database '{databaseKey}' is registered with AddTarsRelationalData.");
        await using var data = await factory.CreateIsolatedAsync(cancellationToken);
        return data is RelationalDataContext relational && await relational.DbContext.Database.CanConnectAsync(cancellationToken)
            ? HealthCheckResult.Healthy()
            : new HealthCheckResult(context.Registration.FailureStatus, "Cannot connect.");
    }
}

/// <summary>Registers the relational database check.</summary>
public static class RelationalDataHealthChecksDI
{
    /// <summary>
    /// Checks the database registered under <paramref name="databaseKey"/> answers. Runs outside any request, so a
    /// database resolved per tenant is checked as resolved without one.
    /// </summary>
    public static IHealthChecksBuilder AddTarsRelationalDataCheck(this IHealthChecksBuilder builder, string databaseKey = DataKeys.Default, string name = "database")
    {
        ArgumentNullException.ThrowIfNull(builder);
        return builder.Add(new HealthCheckRegistration(name, sp => new RelationalDataHealthCheck(sp.GetRequiredService<IServiceScopeFactory>(), databaseKey), null, null));
    }
}
