using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.Delivery;
using Pottmayer.Tars.Web.Http.Webhooks.Receiving;

namespace Pottmayer.Tars.Web.Http.Webhooks.DI;

/// <summary>
/// Webhooks, one piece per method: each registers its own service and nothing else, with <c>TryAdd</c>, so any piece
/// the application registers first wins. The application composes the pieces it uses.
/// </summary>
/// <remarks>
/// <para>Signing and verifying need the algorithms (<c>Pottmayer.Tars.Security.Signatures</c>) and their catalog:</para>
/// <code>
/// builder.AddTarsWebhooksOptions();
/// services.AddTarsSignatureAlgorithmCatalog();
/// services.AddTarsSignatureHmacSha256();                 // Standard Webhooks v1
/// services.AddTarsSignatureEd25519BouncyCastle();        // v2a, and RFC 9421 ed25519
///
/// // Standard Webhooks
/// services.AddTarsStandardWebhookSigner();
/// services.AddTarsStandardWebhookVerifier();
///
/// // RFC 9421 (Pottmayer.Tars.Web.Http.Signatures)
/// services.AddTarsHttpMessageSigner();
/// services.AddTarsHttpMessageVerifier();
/// services.AddTarsSignatureKeys(trustedKeys);            // or your own ISignatureKeyResolver
/// services.AddTarsHttpSignatureWebhookProfile();
/// services.AddTarsHttpSignatureWebhookSigner();
/// services.AddTarsHttpSignatureWebhookVerifier();
/// </code>
/// <para>Sending (also needs an <c>ISecretProtector</c> and the signer of each scheme the endpoints use):</para>
/// <code>
/// services.AddTarsWebhookPayloadSerializer();
/// services.AddTarsWebhookRetryPolicy();
/// services.AddTarsWebhookHttpClient();
/// services.AddTarsWebhookSender();
/// services.AddTarsWebhookDispatcher();
/// services.AddTarsWebhookDispatcherService();
/// // + a publisher and a store: AddTarsWebhookPublisher and AddTarsWebhookStore (EntityFrameworkCore), or your own
/// </code>
/// <para>Receiving (also needs the verifier of each scheme the sources use, and an <c>ICacheStore</c>):</para>
/// <code>
/// builder.AddTarsWebhookSource("stripe");                // Tars:Web:Http:Webhooks:Sources:stripe
/// services.AddTarsWebhookDuplicateStore();
/// app.UseTarsWebhooks();                                 // Pottmayer.Tars.Web.Http.Webhooks.AspNetCore
/// </code>
/// </remarks>
public static class WebhooksDI
{
    /// <summary>Binds <see cref="WebhooksOptions"/> (default section <c>Tars:Web:Http:Webhooks</c>), validated at startup.</summary>
    public static OptionsBuilder<WebhooksOptions> AddTarsWebhooksOptions(
        this IHostApplicationBuilder builder,
        string? sectionName = null,
        Action<WebhooksOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        var ob = builder.Services
            .AddOptions<WebhooksOptions>()
            .Bind(builder.Configuration.GetSection(sectionName ?? WebhooksOptions.SectionName))
            .Validate(o => o.IsValid(), WebhooksOptions.ValidationErrorMessage)
            .ValidateOnStart();
        if (configure is not null)
            ob.Configure(configure);
        return ob;
    }

    /// <summary>
    /// Binds the <see cref="WebhookSourceOptions"/> named <paramref name="name"/> (default section
    /// <c>Tars:Web:Http:Webhooks:Sources:{name}</c>), validated at startup.
    /// </summary>
    public static OptionsBuilder<WebhookSourceOptions> AddTarsWebhookSource(
        this IHostApplicationBuilder builder,
        string name,
        string? sectionName = null,
        Action<WebhookSourceOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        var ob = builder.Services
            .AddOptions<WebhookSourceOptions>(name)
            .Bind(builder.Configuration.GetSection(sectionName ?? $"{WebhooksOptions.SectionName}:{WebhookSourceOptions.SourcesSection}:{name}"))
            .Validate(o => o.IsValid(), $"Invalid webhook source '{name}': Standard Webhooks needs Keys, and EndpointId with whpk_ keys.")
            .ValidateOnStart();
        if (configure is not null)
            ob.Configure(configure);
        return ob;
    }

    /// <summary>Registers <see cref="StandardWebhookSigner"/> as the <see cref="IStandardWebhookSigner"/>.</summary>
    public static IServiceCollection AddTarsStandardWebhookSigner(this IServiceCollection services)
    {
        services.TryAddSingleton<IStandardWebhookSigner, StandardWebhookSigner>();
        return services;
    }

    /// <summary>Registers <see cref="StandardWebhookVerifier"/> as the <see cref="IStandardWebhookVerifier"/>.</summary>
    public static IServiceCollection AddTarsStandardWebhookVerifier(this IServiceCollection services)
    {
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
        services.TryAddSingleton<IHttpSignatureWebhookSigner, HttpSignatureWebhookSigner>();
        return services;
    }

    /// <summary>Registers <see cref="HttpSignatureWebhookVerifier"/> as the <see cref="IHttpSignatureWebhookVerifier"/>.</summary>
    public static IServiceCollection AddTarsHttpSignatureWebhookVerifier(this IServiceCollection services)
    {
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
    /// Registers the <see cref="HttpClient"/> named <see cref="HttpWebhookSender.ClientName"/>: redirects not followed,
    /// <see cref="WebhooksOptions.Timeout"/>. Returns its builder, to add a handler or a proxy.
    /// </summary>
    public static IHttpClientBuilder AddTarsWebhookHttpClient(this IServiceCollection services)
        => services.AddHttpClient(HttpWebhookSender.ClientName)
            .ConfigureHttpClient((sp, client) => client.Timeout = sp.GetRequiredService<IOptions<WebhooksOptions>>().Value.Timeout)
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false });

    /// <summary>Registers <see cref="HttpWebhookSender"/> as the <see cref="IWebhookSender"/>. It posts with <see cref="AddTarsWebhookHttpClient"/>'s client.</summary>
    public static IServiceCollection AddTarsWebhookSender(this IServiceCollection services)
    {
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddSingleton<IWebhookSender, HttpWebhookSender>();
        return services;
    }

    /// <summary>Registers the <see cref="WebhookDispatcher"/>: one pass over the <see cref="IWebhookDeliveryStore"/>.</summary>
    public static IServiceCollection AddTarsWebhookDispatcher(this IServiceCollection services)
    {
        services.TryAddSingleton(TimeProvider.System);
        services.AddOptions();
        services.TryAddSingleton<WebhookDispatcher>();
        return services;
    }

    /// <summary>Registers <see cref="WebhookDispatcherService"/>, which runs the dispatcher in the background.</summary>
    public static IServiceCollection AddTarsWebhookDispatcherService(this IServiceCollection services)
    {
        services.TryAddEnumerable(ServiceDescriptor.Singleton<IHostedService, WebhookDispatcherService>());
        return services;
    }

    /// <summary>Registers <see cref="CacheWebhookDuplicateStore"/>, over the Tars <c>ICacheStore</c>, as the <see cref="IWebhookDuplicateStore"/>.</summary>
    public static IServiceCollection AddTarsWebhookDuplicateStore(this IServiceCollection services)
    {
        services.AddOptions();
        services.TryAddSingleton<IWebhookDuplicateStore, CacheWebhookDuplicateStore>();
        return services;
    }
}
