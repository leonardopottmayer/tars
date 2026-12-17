using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Signatures.DI;
using Pottmayer.Tars.Web.Http.Signatures.DI;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Delivery;

namespace Pottmayer.Tars.Web.Http.Webhooks.DI;

/// <summary>
/// Webhook signing and verification, one piece at a time. Each scheme needs its algorithms registered:
/// <c>AddTarsSignatureHmacSha256</c> for Standard Webhooks <c>v1</c>, <c>AddTarsSignatureEd25519BouncyCastle</c>
/// for <c>v2a</c>, and whichever the RFC 9421 keys use. The RFC 9421 verifier also needs an
/// <c>ISignatureKeyResolver</c> (<c>AddTarsSignatureKeys</c>, or the application's own).
/// </summary>
/// <remarks>
/// Sending composes the serializer, the retry policy, the sender (with the signer of each scheme its endpoints
/// use, and an <c>ISecretProtector</c>) and the dispatcher, which needs an <see cref="IWebhookDeliveryStore"/>
/// (<c>AddTarsWebhookStore</c> from <c>Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore</c>, or the
/// application's own). Any piece registered before these wins.
/// </remarks>
public static class WebhooksDI
{
    /// <summary>Binds <see cref="WebhooksOptions"/> (default section <c>Tars:Web:Http:Webhooks</c>), validated at startup.</summary>
    public static OptionsBuilder<WebhooksOptions> AddTarsWebhooksOptions(
        this IHostApplicationBuilder builder,
        string? sectionName = null,
        Action<WebhooksOptions>? configure = null)
    {
        var ob = builder.Services
            .AddOptions<WebhooksOptions>()
            .Bind(builder.Configuration.GetSection(sectionName ?? WebhooksOptions.SectionName))
            .Validate(o => o.IsValid(), WebhooksOptions.ValidationErrorMessage)
            .ValidateOnStart();
        if (configure is not null)
            ob.Configure(configure);
        return ob;
    }

    /// <summary>Registers <see cref="StandardWebhookSigner"/> as the <see cref="IStandardWebhookSigner"/>.</summary>
    public static IServiceCollection AddTarsStandardWebhookSigner(this IServiceCollection services)
    {
        services.AddTarsSignatureAlgorithmCatalog();
        services.TryAddSingleton<IStandardWebhookSigner, StandardWebhookSigner>();
        return services;
    }

    /// <summary>Registers <see cref="StandardWebhookVerifier"/> as the <see cref="IStandardWebhookVerifier"/>.</summary>
    public static IServiceCollection AddTarsStandardWebhookVerifier(this IServiceCollection services)
    {
        services.AddTarsSignatureAlgorithmCatalog();
        services.TryAddSingleton(TimeProvider.System);
        services.AddOptions();
        services.TryAddSingleton<IStandardWebhookVerifier, StandardWebhookVerifier>();
        return services;
    }

    /// <summary>Registers the RFC 9421 webhook profile: <see cref="HttpSignatureWebhookProfile.Default"/> unless one is registered first.</summary>
    public static IServiceCollection AddTarsHttpSignatureWebhookProfile(this IServiceCollection services)
    {
        services.TryAddSingleton(HttpSignatureWebhookProfile.Default);
        return services;
    }

    /// <summary>Registers <see cref="HttpSignatureWebhookSigner"/> as the <see cref="IHttpSignatureWebhookSigner"/>.</summary>
    public static IServiceCollection AddTarsHttpSignatureWebhookSigner(this IServiceCollection services)
    {
        services.AddTarsHttpMessageSigner();
        services.AddTarsHttpSignatureWebhookProfile();
        services.TryAddSingleton<IHttpSignatureWebhookSigner, HttpSignatureWebhookSigner>();
        return services;
    }

    /// <summary>Registers <see cref="HttpSignatureWebhookVerifier"/> as the <see cref="IHttpSignatureWebhookVerifier"/>.</summary>
    public static IServiceCollection AddTarsHttpSignatureWebhookVerifier(this IServiceCollection services)
    {
        services.AddTarsHttpMessageVerifier();
        services.AddTarsHttpSignatureWebhookProfile();
        services.AddOptions();
        services.TryAddSingleton<IHttpSignatureWebhookVerifier, HttpSignatureWebhookVerifier>();
        return services;
    }

    /// <summary>Registers <see cref="JsonWebhookPayloadSerializer"/> as the <see cref="IWebhookPayloadSerializer"/>.</summary>
    public static IServiceCollection AddTarsWebhookPayloadSerializer(this IServiceCollection services)
    {
        services.TryAddSingleton<IWebhookPayloadSerializer>(new JsonWebhookPayloadSerializer());
        return services;
    }

    /// <summary>Registers <see cref="StandardWebhookRetryPolicy"/>, spec/webhooks.md's outcomes and schedule, as the <see cref="IWebhookRetryPolicy"/>.</summary>
    public static IServiceCollection AddTarsWebhookRetryPolicy(this IServiceCollection services)
    {
        services.AddOptions();
        services.TryAddSingleton<IWebhookRetryPolicy, StandardWebhookRetryPolicy>();
        return services;
    }

    /// <summary>
    /// Registers <see cref="HttpWebhookSender"/> as the <see cref="IWebhookSender"/>, and its <see cref="HttpClient"/>
    /// (<see cref="HttpWebhookSender.ClientName"/>): redirects not followed, <see cref="WebhooksOptions.Timeout"/>.
    /// </summary>
    public static IServiceCollection AddTarsWebhookSender(this IServiceCollection services)
    {
        services.TryAddSingleton(TimeProvider.System);
        services.AddHttpClient(HttpWebhookSender.ClientName)
            .ConfigureHttpClient((sp, client) => client.Timeout = sp.GetRequiredService<IOptions<WebhooksOptions>>().Value.Timeout)
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false });
        services.TryAddSingleton<IWebhookSender, HttpWebhookSender>();
        return services;
    }

    /// <summary>
    /// Registers the <see cref="WebhookDispatcher"/> and the background service that runs it. It needs an
    /// <see cref="IWebhookDeliveryStore"/>, an <see cref="IWebhookSender"/> and an <see cref="IWebhookRetryPolicy"/>.
    /// </summary>
    public static IServiceCollection AddTarsWebhookDispatcher(this IServiceCollection services)
    {
        services.TryAddSingleton(TimeProvider.System);
        services.AddOptions();
        services.TryAddSingleton<WebhookDispatcher>();
        services.AddHostedService<WebhookDispatcherService>();
        return services;
    }
}
