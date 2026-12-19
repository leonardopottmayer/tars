using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore;
using Microsoft.AspNetCore.Http.Extensions;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using OpenIddict.Abstractions;
using OpenIddict.Server;
using Pottmayer.Tars.Security.Identity.Abstractions.Stores;
using Pottmayer.Tars.Security.Identity.ProofOfPossession;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Endpoints;
using Pottmayer.Tars.Security.Identity.Provider.Options;
using Pottmayer.Tars.Security.Identity.Provider.Protocol;
using static OpenIddict.Abstractions.OpenIddictConstants;
using static OpenIddict.Server.OpenIddictServerEvents;

namespace Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Handlers;

/// <summary>
/// DPoP (RFC 9449) at the token endpoint, which OpenIddict lacks: a valid <c>DPoP</c> proof binds the access token to its
/// key (<c>cnf.jkt</c>), and a public client's refresh token to the same key.
/// </summary>
public sealed class BindDpopProof(IClientDirectory clients, IDpopReplayStore replays, IOptions<IdentityProviderOptions> options, TimeProvider time)
    : IOpenIddictServerHandler<ProcessSignInContext>
{
    /// <summary>The private claim that binds a refresh token to the key.</summary>
    public const string BoundKeyClaim = "tars_dpop_jkt";

    /// <summary>The transaction property telling the response its token type is <c>DPoP</c>.</summary>
    public const string BoundProperty = "tars:dpop_bound";

    public static OpenIddictServerHandlerDescriptor Descriptor { get; } = OpenIddictServerHandlerDescriptor.CreateBuilder<ProcessSignInContext>()
        .UseScopedHandler<BindDpopProof>()
        .SetOrder(OpenIddictServerHandlers.GenerateAccessToken.Descriptor.Order - 500)
        .SetType(OpenIddictServerHandlerType.Custom)
        .Build();

    public async ValueTask HandleAsync(ProcessSignInContext context)
    {
        if (context.EndpointType != OpenIddictServerEndpointType.Token || context.AccessTokenPrincipal is null)
            return;

        var http = context.Transaction.GetHttpRequest()!;
        var proof = http.Headers["DPoP"].ToString();
        var bound = context.Principal?.GetClaim(BoundKeyClaim);
        var client = context.ClientId is null ? null : await clients.FindAsync(context.ClientId, context.CancellationToken);

        if (string.IsNullOrEmpty(proof))
        {
            if (client?.DpopBoundAccessTokens == true || bound is not null)
                context.Reject("invalid_dpop_proof", "This client's tokens must be bound with a DPoP proof.");
            return;
        }

        var now = time.GetUtcNow();
        var lifetime = options.Value.Lifetimes.DpopProof;
        var result = await DpopProofs.ValidateAsync(proof, "POST", new Uri(http.GetEncodedUrl()), now, lifetime);
        if (!result.IsValid || !await replays.TryUseAsync(result.Jti!, now + lifetime + lifetime, context.CancellationToken))
        {
            context.Reject("invalid_dpop_proof", result.Error ?? "The DPoP proof was already used.");
            return;
        }
        if (bound is not null && bound != result.Jkt)
        {
            context.Reject("invalid_dpop_proof", "The refresh token is bound to another key.");
            return;
        }

        context.AccessTokenPrincipal.AddClaim("cnf", JsonSerializer.Serialize(new Dictionary<string, string> { ["jkt"] = result.Jkt! }), JsonClaimValueTypes.Json);
        if (client is { IsConfidential: false } && context.RefreshTokenPrincipal is { } refresh && refresh.GetClaim(BoundKeyClaim) is null)
            refresh.AddClaim(BoundKeyClaim, result.Jkt!);
        context.Transaction.Properties[BoundProperty] = true;
    }
}

/// <summary>A DPoP-bound token answers <c>token_type</c> <c>DPoP</c>.</summary>
public sealed class AttachDpopTokenType : IOpenIddictServerHandler<ApplyTokenResponseContext>
{
    public static OpenIddictServerHandlerDescriptor Descriptor { get; } = OpenIddictServerHandlerDescriptor.CreateBuilder<ApplyTokenResponseContext>()
        .UseSingletonHandler<AttachDpopTokenType>()
        .SetOrder(int.MinValue + 100_000)
        .SetType(OpenIddictServerHandlerType.Custom)
        .Build();

    public ValueTask HandleAsync(ApplyTokenResponseContext context)
    {
        if (context.Response.AccessToken is not null && context.Transaction.Properties.ContainsKey(BindDpopProof.BoundProperty))
            context.Response.TokenType = "DPoP";
        return default;
    }
}

/// <summary>Keeps the actor token's principal of a token exchange for the token endpoint (the <c>act</c> claim).</summary>
public sealed class KeepActorPrincipal : IOpenIddictServerHandler<HandleTokenRequestContext>
{
    public static OpenIddictServerHandlerDescriptor Descriptor { get; } = OpenIddictServerHandlerDescriptor.CreateBuilder<HandleTokenRequestContext>()
        .UseSingletonHandler<KeepActorPrincipal>()
        .SetOrder(int.MinValue + 100_000)
        .SetType(OpenIddictServerHandlerType.Custom)
        .Build();

    public ValueTask HandleAsync(HandleTokenRequestContext context)
    {
        if (context.ActorTokenPrincipal is { } actor)
            context.Transaction.SetProperty(OpenIddictProviderEndpoints.ActorPrincipalProperty, actor);
        return default;
    }
}

/// <summary>
/// An access token's <c>jti</c> is 32 lowercase hex characters (spec/tokens.md), not OpenIddict's GUID: the id of its
/// artifact, so revoking by <c>jti</c> finds it.
/// </summary>
public sealed class AttachTarsTokenId : IOpenIddictServerHandler<GenerateTokenContext>
{
    public static OpenIddictServerHandlerDescriptor Descriptor { get; } = OpenIddictServerHandlerDescriptor.CreateBuilder<GenerateTokenContext>()
        .UseSingletonHandler<AttachTarsTokenId>()
        .SetOrder(OpenIddictServerHandlers.Protection.GenerateIdentityModelToken.Descriptor.Order + 1)
        .SetType(OpenIddictServerHandlerType.Custom)
        .Build();

    public ValueTask HandleAsync(GenerateTokenContext context)
    {
        // OpenIddict writes its GUID while it signs, so the token is signed again with the tars jti.
        if (context.TokenType != TokenTypeIdentifiers.AccessToken || context.SecurityTokenDescriptor is not { } descriptor)
            return default;
        descriptor.Claims = new Dictionary<string, object>(descriptor.Claims ?? new Dictionary<string, object>())
        {
            [Claims.JwtId] = context.Principal.GetTokenId() is { Length: 32 } id ? id : Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16)),
        };
        context.Token = context.SecurityTokenHandler.CreateToken(descriptor);
        return default;
    }
}

/// <summary>
/// RFC 8693 lets the provider decide who may exchange a token; tars lets any client allowed the grant (spec, "Token
/// exchange"). OpenIddict only accepts a subject token issued to the client or meant for it, so the client is made a
/// presenter of the subject token before that check.
/// </summary>
public sealed class AllowExchangeBySubjectTokenHolder : IOpenIddictServerHandler<ValidateTokenRequestContext>
{
    public static OpenIddictServerHandlerDescriptor Descriptor { get; } = OpenIddictServerHandlerDescriptor.CreateBuilder<ValidateTokenRequestContext>()
        .UseSingletonHandler<AllowExchangeBySubjectTokenHolder>()
        .SetOrder(OpenIddictServerHandlers.Exchange.ValidateAuthentication.Descriptor.Order + 1)
        .SetType(OpenIddictServerHandlerType.Custom)
        .Build();

    public ValueTask HandleAsync(ValidateTokenRequestContext context)
    {
        if (context.Request.IsTokenExchangeGrantType() && context.SubjectTokenPrincipal is { } subject && context.ClientId is { } client)
            subject.SetPresenters(subject.GetPresenters().Add(client));
        return default;
    }
}

/// <summary>What the user typed is normalized before OpenIddict looks the code up: uppercase, only the alphabet.</summary>
public sealed class NormalizeUserCode : IOpenIddictServerHandler<ExtractEndUserVerificationRequestContext>
{
    public static OpenIddictServerHandlerDescriptor Descriptor { get; } = OpenIddictServerHandlerDescriptor.CreateBuilder<ExtractEndUserVerificationRequestContext>()
        .UseSingletonHandler<NormalizeUserCode>()
        .SetOrder(int.MaxValue - 100_000)
        .SetType(OpenIddictServerHandlerType.Custom)
        .Build();

    public ValueTask HandleAsync(ExtractEndUserVerificationRequestContext context)
    {
        if (context.Request?.UserCode is { } code)
            context.Request.UserCode = DeviceUserCodes.Normalize(code);
        return default;
    }
}

/// <summary>The metadata OpenIddict doesn't publish itself: registration, DPoP and Client ID Metadata Documents.</summary>
public sealed class AttachProviderMetadata(IOptions<IdentityProviderOptions> options) : IOpenIddictServerHandler<HandleConfigurationRequestContext>
{
    public static OpenIddictServerHandlerDescriptor Descriptor { get; } = OpenIddictServerHandlerDescriptor.CreateBuilder<HandleConfigurationRequestContext>()
        .UseScopedHandler<AttachProviderMetadata>()
        .SetOrder(int.MaxValue - 100_000)
        .SetType(OpenIddictServerHandlerType.Custom)
        .Build();

    public ValueTask HandleAsync(HandleConfigurationRequestContext context)
    {
        var o = options.Value;
        if (o.Registration.Mode != RegistrationMode.Off)
            context.Metadata["registration_endpoint"] = new Uri(context.BaseUri!, "connect/register").AbsoluteUri;
        if (o.Features.Dpop)
            context.Metadata["dpop_signing_alg_values_supported"] = JsonSerializer.SerializeToElement(new[] { "ES256" });
        context.Metadata["client_id_metadata_document_supported"] = o.ClientIdMetadataDocuments.Enabled;
        context.Metadata["authorization_response_iss_parameter_supported"] = true;
        return default;
    }
}

/// <summary>
/// A <c>resource</c> must be one the application configured, compared as configured (spec, "Resources and audience").
/// Replaces OpenIddict's check, which compares with <see cref="Uri.AbsoluteUri"/>: that adds a <c>/</c> to a URI without
/// a path, so <c>https://api.example</c> was refused even when configured.
/// </summary>
public sealed class ValidateConfiguredResources<TContext>(IOptions<IdentityProviderOptions> options) : IOpenIddictServerHandler<TContext>
    where TContext : BaseValidatingContext
{
    /// <summary>In place of <paramref name="replaced"/>, at its order.</summary>
    public static OpenIddictServerHandlerDescriptor Replacing(OpenIddictServerHandlerDescriptor replaced) => OpenIddictServerHandlerDescriptor.CreateBuilder<TContext>()
        .AddFilter<OpenIddictServerHandlerFilters.RequireResourceValidationEnabled>()
        .UseSingletonHandler<ValidateConfiguredResources<TContext>>()
        .SetOrder(replaced.Order)
        .SetType(OpenIddictServerHandlerType.Custom)
        .Build();

    public ValueTask HandleAsync(TContext context)
    {
        if (context.Transaction.Request is { } request && request.GetResources().Except(options.Value.Resources.Select(r => r.Uri), StringComparer.Ordinal).Any())
            context.Reject(Errors.InvalidTarget, "One of the specified 'resource' parameters is not a resource of this provider.");
        return default;
    }
}
