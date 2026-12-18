using AwesomeAssertions;
using Grpc.Core;
using Grpc.Core.Interceptors;
using Grpc.Net.Client;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Examples.Grpc.Protos;
using Pottmayer.Tars.Web.Grpc;
using Pottmayer.Tars.Web.Grpc.Abstractions;

namespace Pottmayer.Tars.Examples.Grpc.Tests;

/// <summary>
/// The example over real HTTP/2 (Kestrel on a free port), called through the Tars client interceptor. A second instance has
/// the first as its upstream, so the Relay methods go from one to the other.
/// </summary>
public sealed class GrpcExampleTests : IAsyncLifetime
{
    private WebApplicationFactory<Program> _server = null!;
    private WebApplicationFactory<Program> _relay = null!;
    private GrpcChannel _serverChannel = null!;
    private GrpcChannel _relayChannel = null!;
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public ValueTask InitializeAsync()
    {
        (_server, _serverChannel) = Start(upstream: null);
        (_relay, _relayChannel) = Start(upstream: $"http://{_serverChannel.Target}");
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        _serverChannel.Dispose();
        _relayChannel.Dispose();
        await _relay.DisposeAsync();
        await _server.DisposeAsync();
    }

    private static (WebApplicationFactory<Program>, GrpcChannel) Start(string? upstream)
    {
        var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(b => b
            .UseSetting("urls", "http://127.0.0.1:0")
            .UseSetting("Upstream", upstream ?? ""));
        factory.UseKestrel();
        factory.StartServer();
        var address = factory.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();
        return (factory, GrpcChannel.ForAddress(address));
    }

    private static Orders.OrdersClient Client(GrpcChannel channel)
        => new(channel.Intercept(new TarsGrpcClientInterceptor(new ServiceCollection().BuildServiceProvider(), new GrpcErrorMapper())));

    private static Metadata Context => new() { { "x-correlation-id", "corr-1" }, { "x-tenant-key", "acme" } };

    [Fact]
    public async Task Answers_tars_errors_with_their_grpc_status_and_code()
    {
        var orders = Client(_serverChannel);
        (await orders.GetAsync(new GetOrderRequest { Id = "42" }, cancellationToken: Ct)).ServedBy.Should().Be("dotnet");

        var missing = (await ((Func<Task>)(() => orders.GetAsync(new GetOrderRequest { Id = "missing" }, cancellationToken: Ct).ResponseAsync)).Should().ThrowAsync<TarsGrpcException>()).Which;
        missing.StatusCode.Should().Be(StatusCode.NotFound);
        missing.Error.Code.Should().Be("Orders.NotFound");

        var invalid = (await ((Func<Task>)(() => orders.GetAsync(new GetOrderRequest { Id = "" }, cancellationToken: Ct).ResponseAsync)).Should().ThrowAsync<TarsGrpcException>()).Which;
        invalid.StatusCode.Should().Be(StatusCode.InvalidArgument);
        invalid.FieldErrors.Should().ContainSingle().Which.Pointer.Should().Be("#/id");

        var boom = (await ((Func<Task>)(() => orders.GetAsync(new GetOrderRequest { Id = "boom" }, cancellationToken: Ct).ResponseAsync)).Should().ThrowAsync<TarsGrpcException>()).Which;
        boom.StatusCode.Should().Be(StatusCode.Internal);
        boom.Error.Code.Should().Be("Tars.InternalServerError");
        boom.Message.Should().NotContain("secret");
    }

    [Fact]
    public async Task Sees_the_correlation_id_and_the_tenant_of_the_call()
    {
        var caller = await Client(_serverChannel).WhoamiAsync(new WhoamiRequest(), Context, cancellationToken: Ct);
        caller.CorrelationId.Should().Be("corr-1");
        caller.Tenant.Should().Be("acme");
    }

    [Fact]
    public async Task A_relayed_call_carries_the_correlation_id_and_the_tenant_and_brings_back_the_error()
    {
        var relay = Client(_relayChannel);
        var caller = await relay.RelayWhoamiAsync(new WhoamiRequest(), Context, cancellationToken: Ct);
        caller.Should().BeEquivalentTo(new Caller { CorrelationId = "corr-1", Tenant = "acme", ServedBy = "dotnet" });

        var missing = (await ((Func<Task>)(() => relay.RelayGetAsync(new GetOrderRequest { Id = "missing" }, cancellationToken: Ct).ResponseAsync)).Should().ThrowAsync<TarsGrpcException>()).Which;
        missing.StatusCode.Should().Be(StatusCode.NotFound);
        missing.Error.Code.Should().Be("Orders.NotFound");
    }

    [Fact]
    public async Task Relaying_without_an_upstream_fails_with_its_own_code()
    {
        var failure = (await ((Func<Task>)(() => Client(_serverChannel).RelayGetAsync(new GetOrderRequest { Id = "42" }, cancellationToken: Ct).ResponseAsync)).Should().ThrowAsync<TarsGrpcException>()).Which;
        failure.Error.Code.Should().Be("Orders.NoUpstream");
    }
}
