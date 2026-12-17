using OpenFeature;
using OpenFeature.Constant;
using OpenFeature.Model;
using Pottmayer.Tars.FeatureFlags.Abstractions;

namespace Pottmayer.Tars.FeatureFlags;

/// <summary>
/// The OpenFeature provider over the Tars flags: boolean, global (the evaluation context is ignored),
/// resolved from <see cref="IFeatureFlags"/> and its cached overrides.
/// </summary>
/// <remarks>
/// The reason says why a flag has its value: <see cref="Reason.Static"/> for a stored override,
/// <see cref="Reason.Default"/> for the declared default, <see cref="Reason.Disabled"/> when an
/// ancestor is off. The variant is <c>on</c> or <c>off</c>. An undeclared key answers the caller's
/// default with <see cref="ErrorType.FlagNotFound"/>, and any type but boolean with
/// <see cref="ErrorType.TypeMismatch"/>.
/// </remarks>
public sealed class TarsFeatureProvider(IFeatureFlags flags) : FeatureProvider
{
    private static readonly Metadata ProviderMetadata = new("Tars");

    /// <inheritdoc />
    public override Metadata GetMetadata() => ProviderMetadata;

    /// <inheritdoc />
    public override async Task<ResolutionDetails<bool>> ResolveBooleanValueAsync(
        string flagKey, bool defaultValue, EvaluationContext? context = null, CancellationToken cancellationToken = default)
    {
        // ponytail: a linear search over the declared flags; index them if a catalog ever holds thousands.
        var state = (await flags.GetAllAsync(cancellationToken)).FirstOrDefault(s => s.Definition.Key == flagKey);
        if (state is null)
            return new ResolutionDetails<bool>(flagKey, defaultValue, ErrorType.FlagNotFound, Reason.Error,
                errorMessage: $"Feature flag '{flagKey}' is not declared. Declare it with AddTarsFeatureFlagDefinitions.");

        var own = state.Override ?? state.Definition.DefaultEnabled;
        var reason = own && !state.Enabled ? Reason.Disabled : state.Override is null ? Reason.Default : Reason.Static;
        return new ResolutionDetails<bool>(flagKey, state.Enabled, reason: reason, variant: state.Enabled ? "on" : "off");
    }

    /// <inheritdoc />
    public override Task<ResolutionDetails<string>> ResolveStringValueAsync(
        string flagKey, string defaultValue, EvaluationContext? context = null, CancellationToken cancellationToken = default)
        => Mismatch(flagKey, defaultValue);

    /// <inheritdoc />
    public override Task<ResolutionDetails<int>> ResolveIntegerValueAsync(
        string flagKey, int defaultValue, EvaluationContext? context = null, CancellationToken cancellationToken = default)
        => Mismatch(flagKey, defaultValue);

    /// <inheritdoc />
    public override Task<ResolutionDetails<double>> ResolveDoubleValueAsync(
        string flagKey, double defaultValue, EvaluationContext? context = null, CancellationToken cancellationToken = default)
        => Mismatch(flagKey, defaultValue);

    /// <inheritdoc />
    public override Task<ResolutionDetails<Value>> ResolveStructureValueAsync(
        string flagKey, Value defaultValue, EvaluationContext? context = null, CancellationToken cancellationToken = default)
        => Mismatch(flagKey, defaultValue);

    private static Task<ResolutionDetails<T>> Mismatch<T>(string flagKey, T defaultValue) =>
        Task.FromResult(new ResolutionDetails<T>(flagKey, defaultValue, ErrorType.TypeMismatch, Reason.Error,
            errorMessage: "Tars feature flags are boolean."));
}
