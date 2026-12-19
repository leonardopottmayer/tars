using System.Collections.Concurrent;
using System.Text;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Pottmayer.Tars.Caching.DI;
using Pottmayer.Tars.Caching.Memory.DI;
using Pottmayer.Tars.Caching.Memory.Options;
using Pottmayer.Tars.Core.Localization.DI;
using Pottmayer.Tars.Data.Abstractions.UnitOfWork;
using Pottmayer.Tars.Data.DI;
using Pottmayer.Tars.Data.Relational;
using Pottmayer.Tars.Data.Relational.DI;
using Pottmayer.Tars.Security.DataProtection.Abstractions;
using Pottmayer.Tars.Security.DataProtection.DI;
using Pottmayer.Tars.Security.Signatures;
using Pottmayer.Tars.Security.Signatures.Abstractions;
using Pottmayer.Tars.Security.Signatures.BouncyCastle.DI;
using Pottmayer.Tars.Security.Signatures.DI;
using Pottmayer.Tars.Web.Http.DI;
using Pottmayer.Tars.Web.Http.Signatures.DI;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.AspNetCore.DI;
using Pottmayer.Tars.Web.Http.Webhooks.DI;
using Pottmayer.Tars.Web.Http.Webhooks.Delivery;
using Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore;
using Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore.DI;

// An app that sends webhooks (from its own SQLite database) and receives them, composed piece by piece as
// dotnet/docs/web/webhooks.md shows. Two sources send to it: "standard" (Standard Webhooks) and "rfc" (RFC 9421).
var builder = WebApplication.CreateBuilder(args);
var services = builder.Services;

// Every registered service must be buildable, in every environment: a missing piece stops the app here.
builder.Host.UseDefaultServiceProvider(o => { o.ValidateOnBuild = true; o.ValidateScopes = true; });

// Data: the webhook tables live in the app's database (Tars:Data:Connections:default).
services.AddTarsDataContextAccessor();
services.AddTarsRelationalConfigurationConnectionResolver();
services.AddTarsDataContextFactory();
services.AddTarsUnitOfWorkFactory();
services.AddTarsRelationalData<ExampleDb>((_, d) => new DbContextOptionsBuilder<ExampleDb>().UseSqlite(d.ConnectionString).Options);

// Secrets at rest (Tars:Security:DataProtection) and the cache the duplicate store uses.
builder.AddTarsDataProtectionOptions();
services.AddTarsSecretProtector();
builder.AddTarsMemoryCachingOptions();
services.AddTarsCacheKeyBuilder<MemoryCachingOptions>();
services.AddMemoryCache();
services.AddTarsMemoryCacheProvider();
services.AddTarsLocalization();
services.AddTarsDefaultHttpErrorMapper();

// Signing and verifying, both schemes.
builder.AddTarsWebhooksOptions();
services.AddTarsSignatureAlgorithmCatalog();
services.AddTarsSignatureHmacSha256();
services.AddTarsSignatureEd25519BouncyCastle();
services.AddTarsStandardWebhookSigner();
services.AddTarsStandardWebhookVerifier();
services.AddTarsHttpMessageSigner();
services.AddTarsHttpMessageVerifier();
services.AddTarsHttpSignatureWebhookProfile();
services.AddTarsHttpSignatureWebhookSigner();
services.AddTarsHttpSignatureWebhookVerifier();

// Sending.
services.AddTarsWebhookEndpointRepository();
services.AddTarsWebhookMessageRepository();
services.AddTarsWebhookPublisher();
services.AddTarsWebhookStore();
services.AddTarsWebhookPayloadSerializer();
services.AddTarsWebhookRetryPolicy();
services.AddTarsWebhookHttpClient();
services.AddTarsWebhookSender();
services.AddTarsWebhookDispatcher();
services.AddTarsWebhookDispatcherService();

// Receiving: "standard" trusts the secrets in its section, "rfc" the HMAC key in Example:RfcKey.
services.AddTarsWebhookDuplicateStore();
builder.AddTarsWebhookSource("standard");
builder.AddTarsWebhookSource("rfc");
var rfc = builder.Configuration.GetSection("Example:RfcKey");
services.AddTarsWebhookSourceKeys("rfc", new SignatureKey(rfc["Id"]!, "hmac-sha256") { Secret = Convert.FromBase64String(rfc["Secret"]!) });

services.AddSingleton(TimeProvider.System);
services.ConfigureHttpJsonOptions(o => o.SerializerOptions.Converters.Add(new JsonStringEnumConverter()));

var app = builder.Build();
// EnsureCreated suits a throwaway example database; a real app runs sql/webhooks.postgres.sql as a migration.
await using (var db = new ExampleDb(new DbContextOptionsBuilder<ExampleDb>().UseSqlite(app.Configuration["Tars:Data:Connections:default:ConnectionString"]).Options))
    await db.Database.EnsureCreatedAsync();

app.UseTarsWebhooks();

// Registers an endpoint to send to; answers its id.
app.MapPost("/endpoints", async (NewEndpoint body, IUnitOfWorkFactory uow, ISecretProtector protector, TimeProvider clock, CancellationToken ct) =>
    await uow.ExecuteAsync(async (context, token) =>
    {
        var endpoint = WebhookEndpoint.Create(body.Url, body.Scheme, body.Secret, protector, clock, body.EventTypes, keyId: body.KeyId, algorithm: body.Algorithm);
        await context.AcquireRepository<IWebhookEndpointRepository>().AddAsync(endpoint, token);
        return Results.Ok(new { endpoint.Id });
    }, cancellationToken: ct));

// A change and its webhook, in one transaction.
app.MapPost("/orders/{id}/paid", async (string id, IUnitOfWorkFactory uow, IWebhookPublisher publisher, TimeProvider clock, CancellationToken ct) =>
    await uow.ExecuteAsync(async (_, token) =>
    {
        // ... the order's own change goes here, in the same unit of work ...
        await publisher.PublishAsync(new WebhookEvent(Guid.CreateVersion7(), "orders.order-paid", 1, clock.GetUtcNow(), new { OrderId = id }), cancellationToken: token);
        return Results.Accepted();
    }, cancellationToken: ct));

// Sends what is due now, instead of waiting for the background dispatcher.
app.MapPost("/dispatch", async (WebhookDispatcher dispatcher, CancellationToken ct) => Results.Ok(new { Sent = await dispatcher.DispatchOnceAsync(ct) }));

// The receiving side: what each source delivered, in order.
var received = new ConcurrentQueue<object>();
foreach (var source in new[] { "standard", "rfc" })
    app.MapPost($"/hooks/{source}", async (HttpRequest request) =>
    {
        received.Enqueue(new { Source = source, Id = request.Headers["webhook-id"].ToString(), Body = await new StreamReader(request.Body, Encoding.UTF8).ReadToEndAsync() });
        return Results.NoContent();
    }).RequireTarsWebhook(source);
app.MapGet("/received", () => received.ToArray());

app.Run();

/// <summary>The app's database: here only the webhook tables.</summary>
public sealed class ExampleDb(DbContextOptions<ExampleDb> options) : RelationalDbContext(options)
{
    protected override void OnModelCreating(ModelBuilder modelBuilder) => modelBuilder.AddTarsWebhooks();
}

/// <summary>An endpoint to register.</summary>
public sealed record NewEndpoint(string Url, WebhookScheme Scheme, string Secret, string[]? EventTypes = null, string? KeyId = null, string? Algorithm = null);

/// <summary>The program's entry point, for the tests.</summary>
public partial class Program;
