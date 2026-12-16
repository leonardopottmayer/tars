using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Pottmayer.Tars.Data.DI;
using Pottmayer.Tars.Data.Relational;
using Pottmayer.Tars.Data.Relational.DI;
using Pottmayer.Tars.Data.Relational.HealthChecks;

namespace Pottmayer.Tars.Data.Tests.Unit;

/// <summary>The relational readiness check, over SQLite through the app's own data pipeline.</summary>
public sealed class RelationalDataHealthCheckTests
{
    [Fact]
    public async Task A_database_that_answers_passes_and_one_that_does_not_fails()
    {
        var ct = TestContext.Current.CancellationToken;
        var missing = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"), "missing.db");
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Tars:Data:Connections:default:ConnectionString"] = "Data Source=:memory:",
            ["Tars:Data:Connections:broken:ConnectionString"] = $"Data Source={missing};Mode=ReadOnly",
        }).Build());
        services.AddLogging();
        services.AddTarsDataContextAccessor();
        services.AddTarsRelationalConfigurationConnectionResolver();
        services.AddTarsRelationalData<TestDb>((_, d) => new DbContextOptionsBuilder<TestDb>().UseSqlite(d.ConnectionString).Options);
        services.AddTarsRelationalData<TestDb>("broken", (_, d) => new DbContextOptionsBuilder<TestDb>().UseSqlite(d.ConnectionString).Options);
        services.AddHealthChecks().AddTarsRelationalDataCheck().AddTarsRelationalDataCheck("broken", "broken");
        await using var provider = services.BuildServiceProvider();

        var report = await provider.GetRequiredService<HealthCheckService>().CheckHealthAsync(ct);

        report.Entries["database"].Status.Should().Be(HealthStatus.Healthy, report.Entries["database"].Exception?.ToString() ?? report.Entries["database"].Description);
        report.Entries["broken"].Status.Should().Be(HealthStatus.Unhealthy);
    }

    private sealed class TestDb(DbContextOptions<TestDb> options) : RelationalDbContext(options);
}
