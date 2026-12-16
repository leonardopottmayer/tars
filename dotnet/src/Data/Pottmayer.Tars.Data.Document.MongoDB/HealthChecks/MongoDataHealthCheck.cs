using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using MongoDB.Bson;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Data.Abstractions.Keys;
using Pottmayer.Tars.Data.Document.MongoDB.DataContext;

namespace Pottmayer.Tars.Data.Document.MongoDB.HealthChecks;

/// <summary>Readiness of a MongoDB database: a <c>ping</c> through the same factory the app uses.</summary>
internal sealed class MongoDataHealthCheck(IServiceScopeFactory scopes, string databaseKey) : IHealthCheck
{
    public async Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
    {
        await using var scope = scopes.CreateAsyncScope();
        var factory = scope.ServiceProvider.GetServices<IKeyedDataContextFactory>().FirstOrDefault(f => f.DatabaseKey == databaseKey)
            ?? throw new InvalidOperationException($"No MongoDB database '{databaseKey}' is registered with AddTarsMongoData.");
        await using var data = await factory.CreateIsolatedAsync(cancellationToken);
        if (data is not MongoDataContext mongo)
            return new HealthCheckResult(context.Registration.FailureStatus, $"Database '{databaseKey}' is not a MongoDB one.");
        await mongo.Database.RunCommandAsync<BsonDocument>(new BsonDocument("ping", 1), cancellationToken: cancellationToken);
        return HealthCheckResult.Healthy();
    }
}

/// <summary>Registers the MongoDB database check.</summary>
public static class MongoDataHealthChecksDI
{
    /// <summary>
    /// Checks the MongoDB database registered under <paramref name="databaseKey"/> answers a ping. Runs outside any
    /// request, so a database resolved per tenant is checked as resolved without one.
    /// </summary>
    public static IHealthChecksBuilder AddTarsMongoDataCheck(this IHealthChecksBuilder builder, string databaseKey = DataKeys.Default, string name = "mongodb")
    {
        ArgumentNullException.ThrowIfNull(builder);
        return builder.Add(new HealthCheckRegistration(name, sp => new MongoDataHealthCheck(sp.GetRequiredService<IServiceScopeFactory>(), databaseKey), null, null));
    }
}
