using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Data.DI;
using Pottmayer.Tars.Data.Relational;
using Pottmayer.Tars.Data.Relational.DI;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore;
using Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore.DI;

namespace Pottmayer.Tars.Security.Tests.Unit.IdentityProvider;

/// <summary>The EF Core stores on SQLite, through the tars data pipeline.</summary>
public sealed class EntityFrameworkStoreTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2026, 12, 19, 12, 0, 0, TimeSpan.Zero);
    private readonly ProviderSqliteDatabase _database = new();
    private readonly ServiceProvider _services;

    public EntityFrameworkStoreTests()
    {
        var services = new ServiceCollection();
        _database.AddStores(services);
        _services = services.BuildServiceProvider();
    }

    public void Dispose()
    {
        _services.Dispose();
        _database.Dispose();
    }

    private T Store<T>() where T : notnull => _services.CreateScope().ServiceProvider.GetRequiredService<T>();

    [Fact]
    public async Task Clients_are_created_found_and_deleted()
    {
        var ct = TestContext.Current.CancellationToken;
        var store = Store<IClientStore>();
        var client = new ProviderClient
        {
            ClientId = "c1", Source = ProviderClientSource.Registered, ClientSecretHash = "hash",
            TokenEndpointAuthMethod = ClientAuthMethods.ClientSecretBasic, ClientName = "Claude",
            RedirectUris = ["https://claude.ai/api/mcp/auth_callback", "http://127.0.0.1/cb"],
            GrantTypes = [GrantTypes.AuthorizationCode, GrantTypes.RefreshToken], Scopes = [], DpopBoundAccessTokens = true, CreatedAt = Now,
        };
        await store.CreateAsync(client, ct);

        var found = await Store<IClientStore>().FindAsync("c1", ct);
        found.Should().BeEquivalentTo(client);
        found!.IsConfidential.Should().BeTrue();

        await store.DeleteAsync("c1", ct);
        (await store.FindAsync("c1", ct)).Should().BeNull();
    }

    [Fact]
    public async Task A_consent_is_replaced_listed_and_deleted()
    {
        var ct = TestContext.Current.CancellationToken;
        var store = Store<IConsentStore>();
        await store.SaveAsync(new ProviderConsent("alice", "c1", ["openid"], Now), ct);
        await store.SaveAsync(new ProviderConsent("alice", "c1", ["openid", "notes:read"], Now.AddHours(1)), ct);
        await store.SaveAsync(new ProviderConsent("alice", "c2", ["openid"], Now), ct);

        (await Store<IConsentStore>().FindAsync("alice", "c1", ct))!.Scopes.Should().Equal("openid", "notes:read");
        (await store.ListAsync("alice", ct)).Select(c => c.ClientId).Should().BeEquivalentTo(["c1", "c2"]);

        await store.DeleteAsync("alice", "c1", ct);
        (await store.FindAsync("alice", "c1", ct)).Should().BeNull();
    }

    [Fact]
    public async Task Artifacts_are_found_consumed_once_revoked_by_grant_and_pruned()
    {
        var ct = TestContext.Current.CancellationToken;
        var store = Store<IArtifactStore>();
        await store.SaveAsync(Artifact("g", "grant", expires: Now.AddDays(30)), ct);
        await store.SaveAsync(Artifact("code", "authorization_code", grant: "g", expires: Now.AddMinutes(1)) with { ReferenceId = "ref", Payload = "{}" }, ct);
        await store.SaveAsync(Artifact("device", "device_code", grant: "g", expires: Now.AddMinutes(10)) with { UserCode = "ABCD1234" }, ct);
        await store.SaveAsync(Artifact("i", "interaction", expires: Now.AddMinutes(-1)) with { Uid = "browser", UserCode = "ABCD1234" }, ct);

        (await store.FindByReferenceAsync("ref", ct))!.Id.Should().Be("code");
        (await store.FindByUserCodeAsync("ABCD1234", ct))!.Id.Should().Be("device", "an interaction is never found by its user code");
        (await store.FindByUidAsync("browser", ct))!.Id.Should().Be("i");
        (await store.ListAsync(grantId: "g", cancellationToken: ct)).Should().HaveCount(2);
        await store.SaveAsync((await store.FindAsync("i", ct))! with { Subject = "alice" }, ct);
        (await store.ListAsync(subject: "alice", cancellationToken: ct)).Should().ContainSingle().Which.Id.Should().Be("i");

        // Ten requests race for one code, each with its own scope and connection: one wins.
        var wins = await Task.WhenAll(Enumerable.Range(0, 10).Select(_ => Store<IArtifactStore>().TryConsumeAsync("code", Now, ct)));
        wins.Count(w => w).Should().Be(1);
        (await store.FindAsync("code", ct)).Should().BeEquivalentTo(new { Status = ArtifactStatuses.Redeemed, ConsumedAt = (DateTimeOffset?)Now });

        // Ten requests race to add one id: one wins, and an existing id is never replaced.
        var added = await Task.WhenAll(Enumerable.Range(0, 10).Select(_ => Store<IArtifactStore>().TryAddAsync(Artifact("once", "seen", expires: Now.AddMinutes(1)), ct)));
        added.Count(a => a).Should().Be(1);
        (await store.TryAddAsync(Artifact("g", "seen"), ct)).Should().BeFalse();
        (await store.FindAsync("g", ct))!.Kind.Should().Be("grant");
        await store.DeleteAsync("once", ct);

        (await store.RevokeGrantAsync("g", ct)).Should().Be(3);
        (await store.TryConsumeAsync("device", Now, ct)).Should().BeFalse("a revoked artifact can't be used");

        (await store.PruneAsync(Now, ct)).Should().Be(1);
        (await store.FindAsync("i", ct)).Should().BeNull();
        await store.DeleteAsync("g", ct);
        (await store.ListAsync(cancellationToken: ct)).Select(a => a.Id).Should().BeEquivalentTo(["code", "device"]);
    }

    private static ProviderArtifact Artifact(string id, string kind, string? grant = null, DateTimeOffset? expires = null)
        => new() { Id = id, Kind = kind, GrantId = grant, ClientId = "c1", CreatedAt = Now, ExpiresAt = expires };
}

/// <summary>A SQLite file with the provider's tables, and the registrations that put the EF Core stores on it.</summary>
internal sealed class ProviderSqliteDatabase : IDisposable
{
    private readonly string _path = Path.Combine(Path.GetTempPath(), $"tars-idp-{Guid.NewGuid():N}.db");

    public ProviderSqliteDatabase()
    {
        using var db = new ProviderDb(Options());
        db.Database.EnsureCreated();
    }

    private string ConnectionString => $"Data Source={_path};Pooling=False;Default Timeout=30";

    private DbContextOptions<ProviderDb> Options() => new DbContextOptionsBuilder<ProviderDb>().UseSqlite(ConnectionString).Options;

    public void AddStores(IServiceCollection services)
    {
        services.AddSingleton<IConfiguration>(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Tars:Data:Connections:default:ConnectionString"] = ConnectionString,
        }).Build());
        services.AddLogging();
        services.AddTarsDataContextAccessor();
        services.AddTarsDataContextFactory();
        services.AddTarsRelationalConfigurationConnectionResolver();
        services.AddTarsRelationalData<ProviderDb>((_, d) => new DbContextOptionsBuilder<ProviderDb>().UseSqlite(d.ConnectionString).Options);
        services.AddTarsIdentityProviderEntityFrameworkClientStore();
        services.AddTarsIdentityProviderEntityFrameworkConsentStore();
        services.AddTarsIdentityProviderEntityFrameworkArtifactStore();
    }

    public int Count()
    {
        using var db = new ProviderDb(Options());
        return db.Set<ProviderArtifact>().Count();
    }

    public void Dispose() => File.Delete(_path);

    public sealed class ProviderDb(DbContextOptions<ProviderDb> options) : RelationalDbContext(options)
    {
        protected override void OnModelCreating(ModelBuilder modelBuilder) => modelBuilder.AddTarsIdentityProvider();
    }
}
