using Pottmayer.Tars.Multitenancy.Abstractions.Resolvers;

namespace Pottmayer.Tars.Multitenancy.AspNetCore.Resolvers;

/// <summary>
/// Resolves tenant from the subdomain of the HTTP request host, as spec/headers.md says: the one label in
/// front of the base domain, the host in lowercase (with base domain "app.example.com",
/// "acme.app.example.com" → "acme"; "app.example.com" and "x.acme.app.example.com" → none).
/// Without a base domain it takes the first label of a host with three or more (the earlier rule, which
/// reads "app.example.com" as tenant "app": set the base domain).
/// Reads from <see cref="TenantHttpRequestData"/> placed in <see cref="TenantResolutionRequest.Items"/> by the middleware.
/// </summary>
public sealed class SubdomainTenantResolver(string? baseDomain = null) : ITenantResolver
{
    private readonly string? _suffix = string.IsNullOrWhiteSpace(baseDomain) ? null : "." + baseDomain.Trim().ToLowerInvariant();

    /// <inheritdoc/>
    public ValueTask<TenantResolutionResult> ResolveAsync(
        TenantResolutionRequest request,
        CancellationToken cancellationToken = default)
    {
        if (!request.Items.TryGetValue(TenantResolutionHttpKeys.HttpRequestData, out var obj) ||
            obj is not TenantHttpRequestData data)
            return ValueTask.FromResult(TenantResolutionResult.Unresolved());

        var subdomain = ExtractSubdomain(data.Host);
        if (string.IsNullOrWhiteSpace(subdomain))
            return ValueTask.FromResult(TenantResolutionResult.Unresolved());

        return ValueTask.FromResult(TenantResolutionResult.Resolved(subdomain));
    }

    private string? ExtractSubdomain(string? host)
    {
        if (string.IsNullOrWhiteSpace(host))
            return null;
        if (_suffix is not null)
        {
            var lower = host.ToLowerInvariant();
            if (!lower.EndsWith(_suffix, StringComparison.Ordinal))
                return null;
            var label = lower[..^_suffix.Length];
            return label.Length == 0 || label.Contains('.') ? null : label;
        }

        var parts = host.Split('.');
        return parts.Length >= 3 ? parts[0] : null;
    }
}
