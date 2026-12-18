using Grpc.Core;
using Pottmayer.Tars.Core.Localization.DI;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Examples.Grpc.Protos;
using Pottmayer.Tars.Multitenancy.Abstractions.Context;
using Pottmayer.Tars.Multitenancy.AspNetCore.DI;
using Pottmayer.Tars.Multitenancy.AspNetCore.Resolvers;
using Pottmayer.Tars.Multitenancy.DI;
using Pottmayer.Tars.Observability.Abstractions;
using Pottmayer.Tars.Observability.AspNetCore.DI;
using Pottmayer.Tars.Observability.DI;
using Pottmayer.Tars.Web.Grpc;
using Pottmayer.Tars.Web.Grpc.AspNetCore.DI;
using Pottmayer.Tars.Web.Grpc.DI;
using Pottmayer.Tars.Web.Http.DI;

// A gRPC Orders service that speaks spec/grpc.md, composed as dotnet/docs/web/grpc.md shows: Tars errors as gRPC statuses,
// the correlation id and the tenant from the request, and a client that sends them on. With Upstream set, the Relay methods
// call the Orders service there (node/examples/grpc serves the same one).
var builder = WebApplication.CreateBuilder(args);
var services = builder.Services;

// Every registered service must be buildable, in every environment: a missing piece stops the app here.
builder.Host.UseDefaultServiceProvider(o => { o.ValidateOnBuild = true; o.ValidateScopes = true; });

// The request's correlation id (on its span) and tenant (the x-tenant-key header).
services.AddTarsTracing();
services.AddTarsAspNetCoreTracing();
services.AddTarsTenantContextAccessor();
services.AddTarsTenantContextFactory();
services.AddTarsHeaderTenantResolver();
services.AddTarsTenantResolution(o => o.AddResolver<HeaderTenantResolver>());

// Serving: Tars errors as gRPC statuses, also for what the middlewares refuse.
services.AddGrpc();
services.AddTarsLocalization();
services.AddTarsDefaultHttpErrorMapper();
services.AddTarsGrpcErrorMapper();
services.AddTarsGrpcErrorInterceptor();

// Calling: the client sends the current correlation id and tenant, and reads failures back as TarsGrpcException.
services.AddTarsGrpcClientInterceptor();
if (builder.Configuration["Upstream"] is { Length: > 0 } upstream)
    services.AddGrpcClient<Orders.OrdersClient>(o => o.Address = new Uri(upstream)).AddInterceptor<TarsGrpcClientInterceptor>();

var app = builder.Build();
app.UseTarsGrpcErrors();
app.UseTarsCorrelationId();
app.UseTarsTenantResolution();
app.MapGrpcService<OrdersService>();
app.Run();

internal sealed class OrdersService(ITenantContextAccessor tenant, IServiceProvider services) : Orders.OrdersBase
{
    public override Task<Order> Get(GetOrderRequest request, ServerCallContext context) => request.Id switch
    {
        "" => throw new OrderException(Error.Validation("Orders.InvalidRequest", "The request is not valid.", new Dictionary<string, object?> { ["id"] = "Id is required." })),
        "missing" => throw new OrderException(Error.NotFound("Orders.NotFound", "Order missing was not found.")),
        "boom" => throw new InvalidOperationException("a secret the client must never see"),
        _ => Task.FromResult(new Order { Id = request.Id, ServedBy = "dotnet" }),
    };

    public override Task<Caller> Whoami(WhoamiRequest request, ServerCallContext context) => Task.FromResult(new Caller
    {
        CorrelationId = System.Diagnostics.Activity.Current?.GetTagItem(TarsCorrelation.PropertyName) as string ?? "",
        Tenant = tenant.Current?.TenantKey ?? "",
        ServedBy = "dotnet",
    });

    // A failure of the upstream call is a TarsGrpcException: the error interceptor answers it with the same Tars error.
    public override async Task<Order> RelayGet(GetOrderRequest request, ServerCallContext context)
        => await Upstream().GetAsync(request, cancellationToken: context.CancellationToken);

    public override async Task<Caller> RelayWhoami(WhoamiRequest request, ServerCallContext context)
        => await Upstream().WhoamiAsync(request, cancellationToken: context.CancellationToken);

    private Orders.OrdersClient Upstream() => services.GetService<Orders.OrdersClient>()
        ?? throw new OrderException(Error.Business("Orders.NoUpstream", "No upstream is configured: set Upstream."));
}

/// <summary>A Tars error a service method throws; the error interceptor answers it with its gRPC status.</summary>
internal sealed class OrderException(Error error) : Exception(error.Message), IExpectedException
{
    public IReadOnlyList<Error> Errors => [error];
}

public partial class Program;
