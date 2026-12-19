using System.Security.Cryptography.X509Certificates;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using OpenIddict.Abstractions;
using OpenIddict.Core;
using Pottmayer.Tars.Security.Identity.ProofOfPossession;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Stores;

/// <summary>
/// OpenIddict's application manager with the tars rules: secrets are <see cref="ClientSecretHashes"/>, and a
/// <c>tls_client_auth</c> certificate must also carry the client's registered subject DN.
/// </summary>
public sealed class TarsApplicationManager(
    IOpenIddictApplicationCache<ProviderClient> cache,
    ILogger<OpenIddictApplicationManager<ProviderClient>> logger,
    IOptionsMonitor<OpenIddictCoreOptions> options,
    IOpenIddictApplicationStore<ProviderClient> store)
    : OpenIddictApplicationManager<ProviderClient>(cache, logger, options, store)
{
    protected override ValueTask<bool> ValidateClientSecretAsync(string secret, string comparand, CancellationToken cancellationToken = default)
        => new(ClientSecretHashes.Verify(secret, comparand));

    public override async ValueTask<bool> ValidatePublicKeyInfrastructureTlsClientCertificateAsync(
        ProviderClient application, X509Certificate2 certificate, X509ChainPolicy policy, CancellationToken cancellationToken = default)
        => application.TlsClientAuthSubjectDn is { } dn
            && ClientCertificates.SubjectMatches(certificate, dn)
            && await base.ValidatePublicKeyInfrastructureTlsClientCertificateAsync(application, certificate, policy, cancellationToken);
}
