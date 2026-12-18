using System.Security.Claims;
using System.Text.Encodings.Web;
using AwesomeAssertions;
using Grpc.Core;
using Grpc.Core.Interceptors;
using Grpc.Net.Client;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Moq;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Multitenancy.Abstractions.Context;
using Pottmayer.Tars.Observability.Abstractions;
using Pottmayer.Tars.Security.Authorization;
using Pottmayer.Tars.Security.Authorization.Abstractions;
using Pottmayer.Tars.Web.Grpc;
using Pottmayer.Tars.Web.Grpc.Abstractions;
using Pottmayer.Tars.Web.Grpc.AspNetCore.DI;
using Pottmayer.Tars.Web.Grpc.DI;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Problems;
using Pottmayer.Tars.Web.Tests.Unit.Grpc.Protos;

namespace Pottmayer.Tars.Web.Tests.Unit.Grpc;

/// <summary>A Tars gRPC server on a real Kestrel (HTTP/2) and a client through the Tars interceptor.</summary>
public sealed class GrpcEndToEndTests : IAsyncLifetime
{
    private WebApplication _app = null!;
    private GrpcChannel _channel = null!;
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseKestrel(k => k.Listen(System.Net.IPAddress.Loopback, 0, o => o.Protocols = HttpProtocols.Http2));
        builder.Logging.ClearProviders();
        builder.Services.AddGrpc();
        builder.Services.AddTarsGrpcErrorMapper().AddTarsGrpcErrorInterceptor().AddTarsGrpcPermissionInterceptor();
        builder.Services.AddSingleton<IHttpErrorMapper>(DefaultHttpErrorMapperTests.Create());
        builder.Services.AddAuthentication("test").AddScheme<AuthenticationSchemeOptions, TestAuthentication>("test", null);

        var catalog = new Mock<IPermissionCatalog>();
        catalog.Setup(c => c.Find(It.IsAny<string>())).Returns<string>(k => new PermissionDefinition(k, "orders", "order", "read", null, []));
        var checker = new Mock<IPermissionChecker>();
        checker.Setup(c => c.HasAsync("admin", It.IsAny<string>(), It.IsAny<CancellationToken>())).ReturnsAsync(true);
        builder.Services.AddSingleton(sp => new AuthorizationGate(catalog.Object, checker.Object, sp));

        _app = builder.Build();
        _app.UseTarsGrpcErrors();
        _app.Use(async (context, next) =>
        {
            // Stands in for the Tars correlation and tenant middlewares.
            context.Items["correlation"] = context.Request.Headers[TarsCorrelation.HeaderName].ToString();
            if (context.Request.Headers["x-tenant-key"] == "globex")
            {
                await new HttpProblemResult(new HttpProblem { Title = "Forbidden", Status = 403, Code = "Tars.TenantMismatch", Detail = "The request names different tenants." }).ExecuteAsync(context);
                return;
            }
            context.Items["tenant"] = context.Request.Headers["x-tenant-key"].ToString();
            await next(context);
        });
        _app.UseAuthentication();
        _app.Use(async (context, next) =>
        {
            if (context.Request.Headers["x-challenge"] == "1")
            {
                context.Response.StatusCode = 401; // a bare challenge, no body
                return;
            }
            await next(context);
        });
        _app.MapGrpcService<OrdersService>();
        await _app.StartAsync(Ct);

        var address = _app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();
        _channel = GrpcChannel.ForAddress(address);
    }

    public async ValueTask DisposeAsync()
    {
        _channel.Dispose();
        await _app.DisposeAsync();
    }

    private Orders.OrdersClient Client(ITenantContextAccessor? tenant = null)
    {
        var services = new ServiceCollection();
        if (tenant is not null) services.AddSingleton(tenant);
        var interceptor = new TarsGrpcClientInterceptor(services.BuildServiceProvider(), new GrpcErrorMapper());
        return new Orders.OrdersClient(_channel.Intercept(interceptor));
    }

    [Fact]
    public async Task The_server_interceptors_without_an_error_mapper_stop_the_host_from_starting()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseKestrel(k => k.Listen(System.Net.IPAddress.Loopback, 0));
        builder.Logging.ClearProviders();
        builder.Services.AddGrpc();
        builder.Services.AddTarsGrpcErrorInterceptor();
        await using var app = builder.Build();

        var start = () => app.StartAsync(Ct);
        (await start.Should().ThrowAsync<OptionsValidationException>()).Which.Message.Should().Contain("AddTarsGrpcErrorMapper");
    }

    [Fact]
    public async Task A_tars_error_thrown_by_the_service_arrives_with_its_code()
    {
        var call = () => Client().GetAsync(new OrderRequest { Id = "missing" }, cancellationToken: Ct).ResponseAsync;
        var failure = (await call.Should().ThrowAsync<TarsGrpcException>()).Which;
        failure.StatusCode.Should().Be(StatusCode.NotFound);
        failure.Error.Should().BeEquivalentTo(new { Code = "Orders.NotFound", Type = ErrorType.NotFound, Message = "Order missing was not found." });
    }

    [Fact]
    public async Task Validation_errors_arrive_with_their_fields()
    {
        var call = () => Client().GetAsync(new OrderRequest { Id = "" }, cancellationToken: Ct).ResponseAsync;
        var failure = (await call.Should().ThrowAsync<TarsGrpcException>()).Which;
        failure.StatusCode.Should().Be(StatusCode.InvalidArgument);
        failure.FieldErrors.Should().ContainSingle().Which.Should().Be(new HttpProblemError("#/id", "Id is required."));
        failure.Error.Metadata.Should().ContainKey("id");
    }

    [Fact]
    public async Task An_unexpected_failure_reveals_nothing()
    {
        var call = () => Client().GetAsync(new OrderRequest { Id = "boom" }, cancellationToken: Ct).ResponseAsync;
        var failure = (await call.Should().ThrowAsync<TarsGrpcException>()).Which;
        failure.StatusCode.Should().Be(StatusCode.Internal);
        failure.Error.Code.Should().Be("Tars.InternalServerError");
        failure.Error.Message.Should().NotContain("secret");
    }

    [Fact]
    public async Task The_client_sends_the_correlation_id_and_the_tenant_and_the_server_sees_the_user()
    {
        using var activity = new System.Diagnostics.Activity("request").Start();
        activity.SetTag(TarsCorrelation.PropertyName, "corr-1");
        var tenant = new Mock<ITenantContextAccessor>();
        tenant.Setup(t => t.Current).Returns(Mock.Of<ITenantContext>(c => c.IsResolved && c.TenantKey == "acme"));

        var reply = await Client(tenant.Object).WhoamiAsync(new OrderRequest(), new Metadata { { "authorization", "Bearer admin" } }, cancellationToken: Ct);

        reply.CorrelationId.Should().Be("corr-1");
        reply.Tenant.Should().Be("acme");
        reply.User.Should().Be("admin");
    }

    [Fact]
    public async Task A_permission_is_required_from_a_user()
    {
        var anonymous = () => Client().WhoamiAsync(new OrderRequest(), cancellationToken: Ct).ResponseAsync;
        (await anonymous.Should().ThrowAsync<TarsGrpcException>()).Which.Should().BeEquivalentTo(new { StatusCode = StatusCode.Unauthenticated, Error = new { Code = "Tars.Unauthorized" } });

        var denied = () => Client().WhoamiAsync(new OrderRequest(), new Metadata { { "authorization", "Bearer guest" } }, cancellationToken: Ct).ResponseAsync;
        (await denied.Should().ThrowAsync<TarsGrpcException>()).Which.Should().BeEquivalentTo(new { StatusCode = StatusCode.PermissionDenied, Error = new { Code = "Tars.PermissionDenied" } });
    }

    [Fact]
    public async Task A_refusal_by_a_middleware_arrives_as_a_grpc_status()
    {
        var mismatch = () => Client().GetAsync(new OrderRequest { Id = "1" }, new Metadata { { "x-tenant-key", "globex" } }, cancellationToken: Ct).ResponseAsync;
        var failure = (await mismatch.Should().ThrowAsync<TarsGrpcException>()).Which;
        failure.StatusCode.Should().Be(StatusCode.PermissionDenied);
        failure.Error.Code.Should().Be("Tars.TenantMismatch");
        failure.Error.Message.Should().Be("The request names different tenants.");

        var challenge = () => Client().GetAsync(new OrderRequest { Id = "1" }, new Metadata { { "x-challenge", "1" } }, cancellationToken: Ct).ResponseAsync;
        (await challenge.Should().ThrowAsync<TarsGrpcException>()).Which.Should().BeEquivalentTo(new { StatusCode = StatusCode.Unauthenticated, Error = new { Code = "Tars.Unauthorized" } });
    }

    [Fact]
    public async Task A_stream_ends_with_the_status_of_its_error()
    {
        using var call = Client().Watch(new OrderRequest { Id = "1" }, cancellationToken: Ct);
        (await call.ResponseStream.MoveNext(Ct)).Should().BeTrue();
        call.ResponseStream.Current.Id.Should().Be("1");
        var next = () => call.ResponseStream.MoveNext(Ct);
        var failure = (await next.Should().ThrowAsync<RpcException>()).Which;
        failure.StatusCode.Should().Be(StatusCode.FailedPrecondition);
        new GrpcErrorMapper().FromRpcException(failure).Error.Code.Should().Be("Orders.Closed");
    }

    private sealed class OrdersService : Orders.OrdersBase
    {
        public override Task<OrderReply> Get(OrderRequest request, ServerCallContext context) => request.Id switch
        {
            "" => throw new Expected(Error.Validation("Orders.InvalidRequest", "The request is not valid.", new Dictionary<string, object?> { ["id"] = "Id is required." })),
            "boom" => throw new InvalidOperationException("secret connection string"),
            "1" => Task.FromResult(new OrderReply { Id = "1" }),
            _ => throw new Expected(Error.NotFound("Orders.NotFound", $"Order {request.Id} was not found.")),
        };

        [RequiresPermission("orders.order.read")]
        public override Task<OrderReply> Whoami(OrderRequest request, ServerCallContext context)
        {
            var http = context.GetHttpContext();
            return Task.FromResult(new OrderReply
            {
                CorrelationId = (string)http.Items["correlation"]!,
                Tenant = (string)http.Items["tenant"]!,
                User = http.User.FindFirst("sub")!.Value,
            });
        }

        public override async Task Watch(OrderRequest request, IServerStreamWriter<OrderReply> responseStream, ServerCallContext context)
        {
            await responseStream.WriteAsync(new OrderReply { Id = request.Id });
            throw new Expected(Error.Business("Orders.Closed", "The order is closed."));
        }
    }

    private sealed class Expected(Error error) : Exception(error.Message), IExpectedException
    {
        public IReadOnlyList<Error> Errors => [error];
    }

    /// <summary>Stands in for JWT bearer: the token is the subject.</summary>
    private sealed class TestAuthentication(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
            => Task.FromResult(Request.Headers.Authorization.ToString() is { Length: > 7 } header
                ? AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", header[7..])], "test")), "test"))
                : AuthenticateResult.NoResult());
    }
}
