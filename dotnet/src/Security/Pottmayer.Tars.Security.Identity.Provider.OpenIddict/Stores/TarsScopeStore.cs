using System.Collections.Immutable;
using System.Globalization;
using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.Extensions.Options;
using OpenIddict.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Options;
using Pottmayer.Tars.Security.Identity.Provider.Protocol;

namespace Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Stores;

/// <summary>OpenIddict's scopes: the standard ones and <see cref="IdentityProviderOptions.Scopes"/>. Read-only.</summary>
public sealed class TarsScopeStore(IOptions<IdentityProviderOptions> options) : IOpenIddictScopeStore<TarsScope>
{
    private IEnumerable<TarsScope> All()
        => StandardScopes.All.Select(s => new TarsScope(s, StandardScopes.Descriptions.GetValueOrDefault(s), []))
            .Concat(options.Value.Scopes.Select(s => new TarsScope(s.Name, s.Description, [.. s.Resources])));

    public ValueTask<TarsScope?> FindByNameAsync(string name, CancellationToken cancellationToken) => new(All().FirstOrDefault(s => s.Name == name));
    public ValueTask<TarsScope?> FindByIdAsync(string identifier, CancellationToken cancellationToken) => FindByNameAsync(identifier, cancellationToken);

    public async IAsyncEnumerable<TarsScope> FindByNamesAsync(ImmutableArray<string> names, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await Task.CompletedTask;
        foreach (var s in All().Where(s => names.Contains(s.Name)))
            yield return s;
    }

    public async IAsyncEnumerable<TarsScope> FindByResourceAsync(string resource, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await Task.CompletedTask;
        foreach (var s in All().Where(s => s.Resources.Contains(resource)))
            yield return s;
    }

    public async IAsyncEnumerable<TarsScope> ListAsync(int? count, int? offset, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await Task.CompletedTask;
        foreach (var s in All().Skip(offset ?? 0).Take(count ?? int.MaxValue))
            yield return s;
    }

    public ValueTask<long> CountAsync(CancellationToken cancellationToken) => new(All().LongCount());

    public ValueTask<string?> GetIdAsync(TarsScope scope, CancellationToken cancellationToken) => new(scope.Name);
    public ValueTask<string?> GetNameAsync(TarsScope scope, CancellationToken cancellationToken) => new(scope.Name);
    public ValueTask<string?> GetDescriptionAsync(TarsScope scope, CancellationToken cancellationToken) => new(scope.Description);
    public ValueTask<ImmutableDictionary<CultureInfo, string>> GetDescriptionsAsync(TarsScope scope, CancellationToken cancellationToken) => new(ImmutableDictionary<CultureInfo, string>.Empty);
    public ValueTask<string?> GetDisplayNameAsync(TarsScope scope, CancellationToken cancellationToken) => new(scope.Name);
    public ValueTask<ImmutableDictionary<CultureInfo, string>> GetDisplayNamesAsync(TarsScope scope, CancellationToken cancellationToken) => new(ImmutableDictionary<CultureInfo, string>.Empty);
    public ValueTask<ImmutableDictionary<string, JsonElement>> GetPropertiesAsync(TarsScope scope, CancellationToken cancellationToken) => new(ImmutableDictionary<string, JsonElement>.Empty);
    public ValueTask<ImmutableArray<string>> GetResourcesAsync(TarsScope scope, CancellationToken cancellationToken) => new(scope.Resources);

    public ValueTask<TarsScope> InstantiateAsync(CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask CreateAsync(TarsScope scope, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask UpdateAsync(TarsScope scope, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask DeleteAsync(TarsScope scope, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetDescriptionAsync(TarsScope scope, string? description, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetDescriptionsAsync(TarsScope scope, ImmutableDictionary<CultureInfo, string> descriptions, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetDisplayNameAsync(TarsScope scope, string? name, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetDisplayNamesAsync(TarsScope scope, ImmutableDictionary<CultureInfo, string> names, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetNameAsync(TarsScope scope, string? name, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetPropertiesAsync(TarsScope scope, ImmutableDictionary<string, JsonElement> properties, CancellationToken cancellationToken) => throw ReadOnly();
    public ValueTask SetResourcesAsync(TarsScope scope, ImmutableArray<string> resources, CancellationToken cancellationToken) => throw ReadOnly();

    public ValueTask<long> CountAsync<TResult>(Func<IQueryable<TarsScope>, IQueryable<TResult>> query, CancellationToken cancellationToken)
        => new(query(All().AsQueryable()).LongCount());

    public ValueTask<TResult?> GetAsync<TState, TResult>(Func<IQueryable<TarsScope>, TState, IQueryable<TResult>> query, TState state, CancellationToken cancellationToken)
        => new(query(All().AsQueryable(), state).FirstOrDefault());

    public async IAsyncEnumerable<TResult> ListAsync<TState, TResult>(Func<IQueryable<TarsScope>, TState, IQueryable<TResult>> query, TState state, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await Task.CompletedTask;
        foreach (var r in query(All().AsQueryable(), state))
            yield return r;
    }

    private static NotSupportedException ReadOnly() => new("Tars scopes come from IdentityProviderOptions.Scopes.");
}
