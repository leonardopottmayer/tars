using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using OpenFeature.Constant;
using OpenFeature.Model;
using Pottmayer.Tars.FeatureFlags.Abstractions;
using Pottmayer.Tars.FeatureFlags.Configuration;
using Pottmayer.Tars.FeatureFlags.DI;

namespace Pottmayer.Tars.FeatureFlags.Tests.Unit;

public class FeatureFlagServiceTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ServiceProvider Build(params Action<FeatureFlagCatalogConfiguration>[] modules)
    {
        var services = new ServiceCollection();
        foreach (var declare in modules)
            services.AddTarsFeatureFlagDefinitions(declare);
        services.AddTarsFeatureFlagCatalog();
        services.AddTarsFeatureFlagService();
        services.AddTarsInMemoryFeatureFlagStore();
        return services.BuildServiceProvider();
    }

    private static ServiceProvider BuildFinances() => Build(
        f => f.Add("finances").Add("finances.import", parent: "finances"),
        f => f.Add("assistant.chat", defaultOn: false));

    private static async Task<(bool Value, string? Reason, string? Variant, ErrorType Error)> Resolve(
        ServiceProvider sp, string key, bool defaultValue = false)
    {
        var details = await new TarsFeatureProvider(sp.GetRequiredService<IFeatureFlags>())
            .ResolveBooleanValueAsync(key, defaultValue, cancellationToken: Ct);
        return (details.Value, details.Reason, details.Variant, details.ErrorType);
    }

    [Fact]
    public async Task Default_applies_while_no_override_is_stored()
    {
        using var sp = BuildFinances();

        (await Resolve(sp, "finances.import")).Should().Be((true, Reason.Default, "on", ErrorType.None));
        (await Resolve(sp, "assistant.chat", defaultValue: true)).Should().Be((false, Reason.Default, "off", ErrorType.None));
    }

    [Fact]
    public async Task Override_wins_over_the_default_once_invalidated()
    {
        using var sp = BuildFinances();
        var store = sp.GetRequiredService<InMemoryFeatureFlagStore>();
        (await Resolve(sp, "assistant.chat")).Value.Should().BeFalse();

        store.Set("assistant.chat", true);
        (await Resolve(sp, "assistant.chat")).Value.Should().BeFalse("the overrides are cached");

        sp.GetRequiredService<IFeatureFlags>().Invalidate();
        (await Resolve(sp, "assistant.chat")).Should().Be((true, Reason.Static, "on", ErrorType.None));
    }

    [Fact]
    public async Task Child_is_off_while_its_parent_is_off()
    {
        using var sp = BuildFinances();
        sp.GetRequiredService<InMemoryFeatureFlagStore>().Set("finances", false);

        (await Resolve(sp, "finances")).Should().Be((false, Reason.Static, "off", ErrorType.None));
        (await Resolve(sp, "finances.import")).Should().Be((false, Reason.Disabled, "off", ErrorType.None));
    }

    [Fact]
    public async Task Undeclared_key_answers_the_callers_default_as_not_found()
    {
        using var sp = BuildFinances();

        (await Resolve(sp, "finances.imprt", defaultValue: true)).Should().Be((true, Reason.Error, null, ErrorType.FlagNotFound));
    }

    [Fact]
    public async Task Types_other_than_boolean_answer_the_callers_default_as_a_mismatch()
    {
        using var sp = BuildFinances();
        var provider = new TarsFeatureProvider(sp.GetRequiredService<IFeatureFlags>());

        var text = await provider.ResolveStringValueAsync("finances", "x", cancellationToken: Ct);
        var number = await provider.ResolveIntegerValueAsync("finances", 7, cancellationToken: Ct);
        var structure = await provider.ResolveStructureValueAsync("finances", new Value("v"), cancellationToken: Ct);

        (text.Value, text.ErrorType).Should().Be(("x", ErrorType.TypeMismatch));
        (number.Value, number.ErrorType).Should().Be((7, ErrorType.TypeMismatch));
        structure.ErrorType.Should().Be(ErrorType.TypeMismatch);
    }

    [Fact]
    public async Task GetAll_reports_override_and_effective_state_and_ignores_undeclared_overrides()
    {
        using var sp = BuildFinances();
        var store = sp.GetRequiredService<InMemoryFeatureFlagStore>();
        store.Set("finances", false);
        store.Set("removed.flag", true);

        var states = await sp.GetRequiredService<IFeatureFlags>().GetAllAsync(Ct);

        states.Select(s => (s.Definition.Key, s.Override, s.Enabled)).Should().Equal(
            ("finances", false, false),
            ("finances.import", null, false),
            ("assistant.chat", null, false));
    }

    [Fact]
    public async Task Scoped_store_is_resolved_from_its_own_scope()
    {
        var services = new ServiceCollection();
        services.AddTarsFeatureFlagDefinitions(f => f.Add("notes"));
        services.AddTarsFeatureFlagCatalog();
        services.AddTarsFeatureFlagService();
        services.AddScoped<IFeatureFlagStore, OffStore>();
        using var sp = services.BuildServiceProvider(new ServiceProviderOptions { ValidateScopes = true });

        (await sp.GetRequiredService<IFeatureFlags>().GetAllAsync(Ct)).Single().Enabled.Should().BeFalse();
    }

    [Theory]
    [InlineData("duplicate", "*'a' is declared more than once*")]
    [InlineData("missing-parent", "*'b' has parent 'nope'*")]
    [InlineData("cycle", "*parent cycle*")]
    [InlineData("blank", "*blank key*")]
    public void Invalid_catalog_fails_with_the_rule_in_the_message(string scenario, string message)
    {
        Action<FeatureFlagCatalogConfiguration> declare = scenario switch
        {
            "duplicate" => f => f.Add("a").Add("a"),
            "missing-parent" => f => f.Add("b", parent: "nope"),
            "cycle" => f => f.Add("x", parent: "y").Add("y", parent: "x"),
            _ => f => f.Add(" "),
        };
        using var sp = Build(declare);

        var act = () => sp.GetRequiredService<IFeatureFlagCatalog>();

        act.Should().Throw<OptionsValidationException>().WithMessage(message);
    }

    private sealed class OffStore : IFeatureFlagStore
    {
        public Task<IReadOnlyDictionary<string, bool>> GetOverridesAsync(CancellationToken cancellationToken = default)
            => Task.FromResult<IReadOnlyDictionary<string, bool>>(new Dictionary<string, bool> { ["notes"] = false });
    }
}
