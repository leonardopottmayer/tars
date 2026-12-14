using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Multitenancy.Abstractions.Context;
using Pottmayer.Tars.Multitenancy.Abstractions.Execution;
using Pottmayer.Tars.Multitenancy.Abstractions.Resolvers;
using Pottmayer.Tars.Multitenancy.Catalog;
using Pottmayer.Tars.Multitenancy.Context;
using Pottmayer.Tars.Multitenancy.DI;
using Pottmayer.Tars.Multitenancy.Execution;
using Pottmayer.Tars.Multitenancy.Resolvers;

namespace Pottmayer.Tars.Multitenancy.Tests.Unit;

public class PipelineAndExecutionTests
{
    [Fact]
    public async Task Granular_registrations_resolve_multitenancy_services()
    {
        var services = new ServiceCollection();
        services.AddTarsTenantContextAccessor();
        services.AddTarsTenantContextFactory();
        services.AddTarsTenantExecutionScopeFactory();
        services.AddTarsTenantExecutionRunner();
        services.AddTarsTenantResolution(configuration => configuration.AddResolver(new StaticTenantResolver("acme")));

        await using var provider = services.BuildServiceProvider();
        await using var scope = provider.CreateAsyncScope();

        provider.GetRequiredService<ITenantContextAccessor>().Should().NotBeNull();
        provider.GetRequiredService<ITenantContextFactory>().Should().NotBeNull();
        provider.GetRequiredService<ITenantExecutionScopeFactory>().Should().NotBeNull();
        scope.ServiceProvider.GetRequiredService<ITenantExecutionRunner>().Should().NotBeNull();

        var result = await provider.GetRequiredService<ITenantResolverPipeline>()
            .ResolveAsync(new TenantResolutionRequest(), TestContext.Current.CancellationToken);

        result.TenantKey.Should().Be("acme");
    }

    [Fact]
    public async Task Pipeline_returns_the_tenant_every_resolving_source_agrees_on()
    {
        var pipeline = new TenantResolverPipeline(
        [
            new NullTenantResolver(),
            new StaticTenantResolver("first"),
            new StaticTenantResolver("first"),
        ]);

        var result = await pipeline.ResolveAsync(new TenantResolutionRequest(), TestContext.Current.CancellationToken);

        result.IsResolved.Should().BeTrue();
        result.TenantKey.Should().Be("first");
    }

    [Fact]
    public async Task Pipeline_and_composite_refuse_sources_that_disagree()
    {
        ITenantResolver[] resolvers = [new StaticTenantResolver("first"), new StaticTenantResolver("second")];
        var ct = TestContext.Current.CancellationToken;

        (await new TenantResolverPipeline(resolvers).ResolveAsync(new TenantResolutionRequest(), ct)).IsMismatch.Should().BeTrue();
        (await new CompositeTenantResolver(resolvers).ResolveAsync(new TenantResolutionRequest(), ct)).IsMismatch.Should().BeTrue();
        var nested = new TenantResolverPipeline([new CompositeTenantResolver(resolvers), new StaticTenantResolver("first")]);
        (await nested.ResolveAsync(new TenantResolutionRequest(), ct)).IsMismatch.Should().BeTrue();
    }

    [Fact]
    public async Task Pipeline_unresolved_when_no_resolver_matches()
    {
        var pipeline = new TenantResolverPipeline([new NullTenantResolver(), new NullTenantResolver()]);

        var result = await pipeline.ResolveAsync(new TenantResolutionRequest(), TestContext.Current.CancellationToken);

        result.IsResolved.Should().BeFalse();
    }

    [Fact]
    public async Task InMemoryCatalog_lists_all_tenants()
    {
        var catalog = new InMemoryTenantCatalog(["a", "b", "c"]);

        var keys = new List<string?>();
        await foreach (var t in catalog.ListAsync(TestContext.Current.CancellationToken))
            keys.Add(t.TenantKey);

        keys.Should().Equal("a", "b", "c");
    }

    [Fact]
    public async Task Runner_sets_ambient_context_during_work_and_restores_after()
    {
        var accessor = new TenantContextAccessor();
        var provider = new ServiceCollection().BuildServiceProvider();
        var runner = new TenantExecutionRunner(provider, accessor);
        string? observed = null;

        await runner.RunForTenantAsync(TenantContext.Create("acme"), (sp, ct) => { observed = accessor.Current?.TenantKey; return Task.CompletedTask; }, TestContext.Current.CancellationToken);

        observed.Should().Be("acme");
        accessor.Current.Should().BeNull();
    }

    [Fact]
    public async Task Runner_iterates_every_tenant()
    {
        var accessor = new TenantContextAccessor();
        var provider = new ServiceCollection().BuildServiceProvider();
        var runner = new TenantExecutionRunner(provider, accessor);
        var catalog = new InMemoryTenantCatalog(["a", "b"]);
        var seen = new List<string?>();

        await runner.RunForEachTenantAsync(catalog.ListAsync(TestContext.Current.CancellationToken), (sp, tenant, ct) => { lock (seen) seen.Add(tenant.TenantKey); return Task.CompletedTask; }, cancellationToken: TestContext.Current.CancellationToken);

        seen.Should().BeEquivalentTo("a", "b");
    }
}
