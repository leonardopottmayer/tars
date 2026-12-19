using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Options;
using Pottmayer.Tars.Security.Identity.Provider.Protocol;

namespace Pottmayer.Tars.Security.Identity.Provider.Clients;

/// <summary>
/// Fetches and caches Client ID Metadata Documents as spec/identity-provider.md says: GET with no redirects, a time
/// and size limit, public addresses only, the document's <c>client_id</c> equal to its URL, no shared secrets.
/// </summary>
public sealed class ClientIdMetadataDocumentFetcher(
    IHttpClientFactory httpClients, IOptionsMonitor<IdentityProviderOptions> options, TimeProvider time)
{
    /// <summary>The named <see cref="HttpClient"/>; register it with <see cref="PublicAddressGuard.CreateHandler"/>.</summary>
    public const string HttpClientName = "Tars.IdentityProvider.ClientIdMetadataDocuments";

    private static readonly string[] AllowedGrantTypes = [GrantTypes.AuthorizationCode, GrantTypes.RefreshToken];
    private readonly ConcurrentDictionary<string, (ProviderClient Client, DateTimeOffset Until)> _cache = new(StringComparer.Ordinal);

    /// <summary>The client the document at <paramref name="url"/> describes, or <c>null</c> when it is refused.</summary>
    public async Task<ProviderClient?> FetchAsync(string url, CancellationToken cancellationToken = default)
    {
        var o = options.CurrentValue.ClientIdMetadataDocuments;
        if (!o.Enabled || !ClientIdMetadataDocumentUrls.IsValid(url))
            return null;

        var now = time.GetUtcNow();
        if (_cache.TryGetValue(url, out var cached) && cached.Until > now)
            return cached.Client;

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(o.FetchTimeout);
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            using var response = await httpClients.CreateClient(HttpClientName)
                .SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            if (!response.IsSuccessStatusCode)
                return null;

            var body = await ReadLimitedAsync(response.Content, o.MaxBytes, timeout.Token);
            if (body is null)
                return null;

            using var document = JsonDocument.Parse(body);
            if (!document.RootElement.TryGetProperty("client_id", out var id) || id.GetString() != url)
                return null;

            var (client, error) = ClientMetadata.Parse(document.RootElement, url, ProviderClientSource.MetadataDocument,
                ClientAuthMethods.None, AllowedGrantTypes, allowSecrets: false, now);
            if (error is not null)
                return null;

            var maxAge = response.Headers.CacheControl?.MaxAge ?? TimeSpan.Zero;
            var lifetime = maxAge < o.MinCacheDuration ? o.MinCacheDuration : maxAge > o.MaxCacheDuration ? o.MaxCacheDuration : maxAge;
            _cache[url] = (client!, now + lifetime);
            return client;
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException or JsonException)
        {
            return null;
        }
    }

    private static async Task<byte[]?> ReadLimitedAsync(HttpContent content, int maxBytes, CancellationToken cancellationToken)
    {
        if (content.Headers.ContentLength > maxBytes)
            return null;
        await using var stream = await content.ReadAsStreamAsync(cancellationToken);
        var buffer = new byte[maxBytes + 1];
        var read = 0;
        int n;
        while (read < buffer.Length && (n = await stream.ReadAsync(buffer.AsMemory(read), cancellationToken)) > 0)
            read += n;
        return read > maxBytes ? null : buffer[..read];
    }
}
