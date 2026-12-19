using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using OpenIddict.Abstractions;
using OpenIddict.Server;
using Pottmayer.Tars.Security.Identity.Jwt;
using Pottmayer.Tars.Security.Identity.Options;
using Pottmayer.Tars.Security.Identity.ProofOfPossession;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Endpoints;
using Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Handlers;
using Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Stores;
using Pottmayer.Tars.Security.Identity.Provider.Options;
using Pottmayer.Tars.Security.Identity.Provider.Protocol;
using static OpenIddict.Abstractions.OpenIddictConstants;
using OAuthGrantTypes = OpenIddict.Abstractions.OpenIddictConstants.GrantTypes;

namespace Pottmayer.Tars.Security.Identity.Provider.OpenIddict.DI;

public static class IdentityProviderOpenIddictDI
{
    /// <summary>
    /// The provider's protocol engine: OpenIddict, over the tars stores (<see cref="IClientDirectory"/>,
    /// <see cref="IArtifactStore"/>), with every feature of spec/identity-provider.md the
    /// <see cref="IdentityProviderOptions"/> turn on. Signs with the <see cref="SecurityIdentityOptions"/> JWT keys
    /// (ES256) under its issuer. Needs the Identity and provider options, the provider's pieces
    /// (<c>AddTarsIdentityProviderClientDirectory</c>, <c>AddTarsIdentityProviderInteractions</c>, the three stores),
    /// an <see cref="IProviderUserService"/>, an <c>IDpopReplayStore</c> and a <see cref="TimeProvider"/>. Map the endpoints with <c>MapTarsIdentityProviderProtocolEndpoints</c>.
    /// <paramref name="configure"/> reaches OpenIddict itself, for what tars doesn't configure (PKI roots for
    /// <c>tls_client_auth</c>: <c>EnablePublicKeyInfrastructureTlsClientAuthentication</c>).
    /// </summary>
    public static IServiceCollection AddTarsIdentityProviderOpenIddict(this IServiceCollection services, Action<OpenIddictServerBuilder>? configure = null)
    {
        services.AddOpenIddict()
            .AddCore(core => core
                .SetDefaultApplicationEntity<ProviderClient>()
                .SetDefaultAuthorizationEntity<TarsAuthorization>()
                .SetDefaultTokenEntity<TarsToken>()
                .SetDefaultScopeEntity<TarsScope>()
                .ReplaceApplicationStore<ProviderClient, TarsApplicationStore>(ServiceLifetime.Scoped)
                .ReplaceAuthorizationStore<TarsAuthorization, TarsAuthorizationStore>(ServiceLifetime.Scoped)
                .ReplaceTokenStore<TarsToken, TarsTokenStore>(ServiceLifetime.Scoped)
                .ReplaceScopeStore<TarsScope, TarsScopeStore>(ServiceLifetime.Scoped)
                .ReplaceApplicationManager<ProviderClient, TarsApplicationManager>()
                // The directory changes behind OpenIddict's back (registration, metadata documents).
                .DisableEntityCaching())
            .AddServer(server =>
            {
                server.SetAuthorizationEndpointUris(OpenIddictProviderPaths.Authorization)
                    .SetPushedAuthorizationEndpointUris(OpenIddictProviderPaths.PushedAuthorization)
                    .SetTokenEndpointUris(OpenIddictProviderPaths.Token)
                    .SetIntrospectionEndpointUris(OpenIddictProviderPaths.Introspection)
                    .SetRevocationEndpointUris(OpenIddictProviderPaths.Revocation)
                    .SetUserInfoEndpointUris(OpenIddictProviderPaths.UserInfo)
                    .SetDeviceAuthorizationEndpointUris(OpenIddictProviderPaths.DeviceAuthorization)
                    .SetEndUserVerificationEndpointUris(OpenIddictProviderPaths.Verification)
                    .SetJsonWebKeySetEndpointUris(OpenIddictProviderPaths.JsonWebKeySet)
                    .SetConfigurationEndpointUris(OpenIddictProviderPaths.OpenIdConfiguration, OpenIddictProviderPaths.AuthorizationServerMetadata);

                server.AllowAuthorizationCodeFlow().AllowRefreshTokenFlow().AllowClientCredentialsFlow()
                    .AllowDeviceAuthorizationFlow().AllowTokenExchangeFlow()
                    .RequireProofKeyForCodeExchange()
                    .DisableAccessTokenEncryption()
                    // Scopes are filtered by the authorization endpoint (dropped, not refused); resources and
                    // audiences by the catalog, not per client.
                    .DisableScopeValidation().IgnoreScopePermissions().IgnoreResourcePermissions().IgnoreAudiencePermissions()
                    .SetUserCodeCharset([.. DeviceUserCodes.Alphabet.Select(c => c.ToString())])
                    .SetUserCodeLength(DeviceUserCodes.Length)
                    .SetUserCodeDisplayFormat("{0}{1}{2}{3}-{4}{5}{6}{7}")
                    .SetRefreshTokenReuseLeeway(TimeSpan.Zero)
                    .EnableSelfSignedTlsClientAuthentication()
                    .UseClientCertificateBoundAccessTokens()
                    .UseClientCertificateBoundRefreshTokens();

                server.AddEventHandler(BindDpopProof.Descriptor)
                    .AddEventHandler(AttachDpopTokenType.Descriptor)
                    .AddEventHandler(AttachTarsTokenId.Descriptor)
                    .AddEventHandler(AllowExchangeBySubjectTokenHolder.Descriptor)
                    .AddEventHandler(KeepActorPrincipal.Descriptor)
                    .AddEventHandler(NormalizeUserCode.Descriptor)
                    .AddEventHandler(AttachProviderMetadata.Descriptor);

                // Resources compared as configured, not as Uri.AbsoluteUri (see ValidateConfiguredResources).
                server.RemoveEventHandler(OpenIddictServerHandlers.Authentication.ValidateResources.Descriptor)
                    .RemoveEventHandler(OpenIddictServerHandlers.Authentication.ValidatePushedResources.Descriptor)
                    .RemoveEventHandler(OpenIddictServerHandlers.Exchange.ValidateResources.Descriptor)
                    .AddEventHandler(ValidateConfiguredResources<OpenIddictServerEvents.ValidateAuthorizationRequestContext>.Replacing(OpenIddictServerHandlers.Authentication.ValidateResources.Descriptor))
                    .AddEventHandler(ValidateConfiguredResources<OpenIddictServerEvents.ValidatePushedAuthorizationRequestContext>.Replacing(OpenIddictServerHandlers.Authentication.ValidatePushedResources.Descriptor))
                    .AddEventHandler(ValidateConfiguredResources<OpenIddictServerEvents.ValidateTokenRequestContext>.Replacing(OpenIddictServerHandlers.Exchange.ValidateResources.Descriptor));

                server.UseAspNetCore()
                    .EnableAuthorizationEndpointPassthrough()
                    .EnableTokenEndpointPassthrough()
                    .EnableUserInfoEndpointPassthrough()
                    .EnableEndUserVerificationEndpointPassthrough();

                configure?.Invoke(server);
            });

        services.AddOptions<OpenIddictServerOptions>()
            .Configure<IOptions<IdentityProviderOptions>, IOptions<SecurityIdentityOptions>>((o, provider, identity) =>
                Apply(o, provider.Value, identity.Value.Jwt));
        return services;
    }

    /// <summary>
    /// Reads the client certificate from the <c>Client-Cert</c> header (RFC 9440) a reverse proxy sets. Only behind a proxy
    /// that strips the header from client requests; the application calls <c>app.UseCertificateForwarding()</c>.
    /// </summary>
    public static IServiceCollection AddTarsIdentityProviderClientCertificateHeader(this IServiceCollection services)
        => services.AddCertificateForwarding(o =>
        {
            o.CertificateHeader = ClientCertificates.HeaderName;
            o.HeaderConverter = ClientCertificates.FromHeader!;
        });

    private static void Apply(OpenIddictServerOptions o, IdentityProviderOptions p, JwtOptions jwt)
    {
        o.Issuer = new Uri(jwt.Issuer);
        if (JwtKeys.SigningCredentials(jwt) is { } signing)
            o.SigningCredentials.Add(signing);
        o.EncryptionCredentials.Add(new EncryptingCredentials(new SymmetricSecurityKey(Convert.FromBase64String(p.EncryptionKey)),
            SecurityAlgorithms.Aes256KW, SecurityAlgorithms.Aes256CbcHmacSha512));

        o.AccessTokenLifetime = jwt.AccessTokenLifetime;
        o.AuthorizationCodeLifetime = p.Lifetimes.AuthorizationCode;
        o.RequestTokenLifetime = p.Lifetimes.PushedAuthorizationRequest;
        o.IdentityTokenLifetime = p.Lifetimes.IdToken;
        // Each rotation gets the idle lifetime; the absolute one is checked from auth_time at the token endpoint.
        o.RefreshTokenLifetime = p.Lifetimes.RefreshTokenIdle;
        o.DeviceCodeLifetime = p.Lifetimes.DeviceCode;
        o.UserCodeLifetime = p.Lifetimes.DeviceCode;

        o.CodeChallengeMethods.Remove(CodeChallengeMethods.Plain);
        o.ResponseModes.Remove(ResponseModes.Fragment);
        foreach (var resource in p.Resources)
            o.Resources.Add(new Uri(resource.Uri));
        o.RequirePushedAuthorizationRequests = p.Features.RequirePushedAuthorizationRequests;

        if (!p.Features.ClientCredentials) o.GrantTypes.Remove(OAuthGrantTypes.ClientCredentials);
        if (!p.Features.TokenExchange) o.GrantTypes.Remove(OAuthGrantTypes.TokenExchange);
        if (!p.Features.DeviceAuthorization)
        {
            o.GrantTypes.Remove(OAuthGrantTypes.DeviceCode);
            o.DeviceAuthorizationEndpointUris.Clear();
            o.EndUserVerificationEndpointUris.Clear();
        }
        if (!p.Features.PushedAuthorizationRequests) o.PushedAuthorizationEndpointUris.Clear();
        if (!p.Features.Introspection) o.IntrospectionEndpointUris.Clear();
        if (!p.Features.Revocation) o.RevocationEndpointUris.Clear();

        if (p.MutualTls.EndpointAliasBaseUrl is { } alias)
        {
            var root = new Uri(alias.TrimEnd('/') + "/");
            o.MtlsTokenEndpointAliasUri = new Uri(root, OpenIddictProviderPaths.Token.TrimStart('/'));
            o.MtlsIntrospectionEndpointAliasUri = new Uri(root, OpenIddictProviderPaths.Introspection.TrimStart('/'));
            o.MtlsRevocationEndpointAliasUri = new Uri(root, OpenIddictProviderPaths.Revocation.TrimStart('/'));
            o.MtlsPushedAuthorizationEndpointAliasUri = new Uri(root, OpenIddictProviderPaths.PushedAuthorization.TrimStart('/'));
            o.MtlsDeviceAuthorizationEndpointAliasUri = new Uri(root, OpenIddictProviderPaths.DeviceAuthorization.TrimStart('/'));
            o.MtlsUserInfoEndpointAliasUri = new Uri(root, OpenIddictProviderPaths.UserInfo.TrimStart('/'));
        }
    }
}
