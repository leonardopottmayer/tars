using System.Net;
using System.Net.WebSockets;
using System.Security.Claims;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Multitenancy.Abstractions.Context;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Realtime.Abstractions;
using Pottmayer.Tars.Web.Realtime.AspNetCore.DI;
using Pottmayer.Tars.Web.Realtime.DI;

namespace Pottmayer.Tars.Web.Tests.Unit.Realtime;

/// <summary>The SSE and WebSocket endpoints on a real Kestrel server, with real HTTP and WebSocket clients.</summary>
public sealed class RealtimeEndpointTests : IAsyncLifetime
{
    private WebApplication _app = null!;
    private Uri _base = null!;
    private IRealtimePublisher _publisher = null!;
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseKestrel().UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.AddTarsRealtimeOptions(configure: o => o.Heartbeat = TimeSpan.FromMilliseconds(300));
        builder.Services.AddSingleton(TimeProvider.System).AddTarsRealtimeHub().AddTarsRealtimeBackplaneSubscription().AddTarsInMemoryRealtimeBackplane().AddTarsMemoryRealtimeReplayStore();
        builder.Services.AddTarsRealtimeHandler<EchoHandler>("chat.echo");
        builder.Services.AddTarsRealtimeHandler<FailingHandler>("chat.fail");
        builder.Services.AddSingleton<IHttpErrorMapper>(DefaultHttpErrorMapperTests.Create());
        builder.Services.AddSingleton<ITenantContextAccessor, TenantAccessor>();
        builder.Services.AddAuthentication("test").AddScheme<AuthenticationSchemeOptions, TestAuthentication>("test", null);

        _app = builder.Build();
        _app.UseTarsRealtimeQueryToken("/ws");
        _app.UseAuthentication();
        _app.Use((context, next) =>
        {
            // Stands in for the Tars tenant middleware.
            ((TenantAccessor)context.RequestServices.GetRequiredService<ITenantContextAccessor>()).Key.Value = context.Request.Headers["X-Tenant-Key"].ToString() is { Length: > 0 } key ? key : null;
            return next(context);
        });
        _app.UseTarsRealtime();
        _app.MapTarsServerSentEvents("/events", o => o.OnConnect = (c, _) => { c.Join("room-1"); return ValueTask.CompletedTask; });
        _app.MapTarsServerSentEvents("/public", o => o.AllowAnonymous = true);
        _app.MapTarsWebSocket("/ws");
        // Queues one frame more than fits before anything is written: the connection is too far behind from the start.
        _app.MapTarsWebSocket("/ws-behind", o => o.OnConnect = (c, context) =>
        {
            var capacity = context.RequestServices.GetRequiredService<IOptions<Pottmayer.Tars.Web.Realtime.Options.RealtimeOptions>>().Value.SendQueueCapacity;
            for (var i = 0; i <= capacity; i++)
                ((Pottmayer.Tars.Web.Realtime.RealtimeConnection)c).SendFrame("{}");
            return ValueTask.CompletedTask;
        });
        await _app.StartAsync(Ct);
        _base = new Uri(_app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First());
        _publisher = _app.Services.GetRequiredService<IRealtimePublisher>();
    }

    public async ValueTask DisposeAsync() => await _app.DisposeAsync();

    [Fact]
    public async Task Mapping_an_endpoint_without_the_backplane_subscription_fails_at_startup()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Services.AddSingleton(TimeProvider.System).AddTarsRealtimeHub().AddTarsInMemoryRealtimeBackplane().AddTarsMemoryRealtimeReplayStore();
        builder.Services.AddSingleton<IHttpErrorMapper>(DefaultHttpErrorMapperTests.Create());
        await using var app = builder.Build();

        var map = () => app.MapTarsServerSentEvents("/events");
        map.Should().Throw<InvalidOperationException>().WithMessage("*AddTarsRealtimeBackplaneSubscription*");
    }

    [Fact]
    public async Task An_event_stream_receives_what_targets_it_and_nothing_else()
    {
        using var http = new HttpClient { BaseAddress = _base };
        await using var events = await OpenEventsAsync(http, "u1", tenant: "acme");
        (await events.ReadFrameAsync()).Should().Be("retry: 3000\n\n");

        await _publisher.PublishAsync(RealtimeTarget.ForUser("someone-else"), "orders.order-paid", new { orderId = "1" }, cancellationToken: Ct);
        var mine = await _publisher.PublishAsync(new RealtimeTarget(Tenant: "acme", User: "u1"), "orders.order-paid", new { orderId = "2" }, cancellationToken: Ct);
        var group = await _publisher.PublishAsync(RealtimeTarget.ForGroup("room-1"), "chat.message-sent", new { text = "oi ✓" }, cancellationToken: Ct);

        (await events.ReadMessageFrameAsync()).Should().Be($"id: {mine.Id}\nevent: orders.order-paid\ndata: {{\"id\":\"{mine.Id}\",\"type\":\"orders.order-paid\",\"version\":1,\"timestamp\":\"{Pottmayer.Tars.Web.Realtime.RealtimeWire.Timestamp(mine.Timestamp)}\",\"data\":{{\"orderId\":\"2\"}}}}\n\n");
        (await events.ReadMessageFrameAsync()).Should().Contain($"id: {group.Id}\n").And.Contain("\"text\":\"oi ✓\"");
    }

    [Fact]
    public async Task An_idle_event_stream_gets_heartbeats()
    {
        using var http = new HttpClient { BaseAddress = _base };
        await using var events = await OpenEventsAsync(http, "u1");
        await events.ReadFrameAsync();
        (await events.ReadFrameAsync()).Should().Be(": ping\n\n");
    }

    [Fact]
    public async Task A_reconnect_replays_what_it_missed_or_resets()
    {
        var first = await _publisher.PublishAsync(RealtimeTarget.ForUser("u1"), "orders.order-paid", new { orderId = "1" }, cancellationToken: Ct);
        var missed = await _publisher.PublishAsync(RealtimeTarget.ForUser("u1"), "orders.order-paid", new { orderId = "2" }, cancellationToken: Ct);
        await _publisher.PublishAsync(RealtimeTarget.ForUser("u2"), "orders.order-paid", new { orderId = "3" }, cancellationToken: Ct);

        using var http = new HttpClient { BaseAddress = _base };
        await using (var events = await OpenEventsAsync(http, "u1", lastEventId: first.Id))
        {
            await events.ReadFrameAsync();
            (await events.ReadMessageFrameAsync()).Should().StartWith($"id: {missed.Id}\n");
            var live = await _publisher.PublishAsync(RealtimeTarget.ForUser("u1"), "orders.order-paid", new { orderId = "4" }, cancellationToken: Ct);
            (await events.ReadMessageFrameAsync()).Should().StartWith($"id: {live.Id}\n");
        }

        await using (var events = await OpenEventsAsync(http, "u1", lastEventId: "unknown"))
        {
            await events.ReadFrameAsync();
            (await events.ReadMessageFrameAsync()).Should().MatchRegex("^id: [0-9a-f-]+\nevent: tars.reset\ndata: \\{.*\"type\":\"tars.reset\".*\"data\":null\\}\n\n$");
        }
    }

    [Fact]
    public async Task Anonymous_connections_are_refused_unless_allowed()
    {
        using var http = new HttpClient { BaseAddress = _base };
        var refused = await http.GetAsync("/events", Ct);
        refused.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        refused.Content.Headers.ContentType!.MediaType.Should().Be("application/problem+json");
        JsonDocument.Parse(await refused.Content.ReadAsStringAsync(Ct)).RootElement.GetProperty("code").GetString().Should().Be("Tars.Unauthorized");

        using var request = new HttpRequestMessage(HttpMethod.Get, "/public");
        using var open = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, Ct);
        open.StatusCode.Should().Be(HttpStatusCode.OK);
        open.Content.Headers.ContentType!.MediaType.Should().Be("text/event-stream");
    }

    [Fact]
    public async Task A_websocket_request_is_acknowledged_with_the_handlers_value()
    {
        using var socket = await OpenSocketAsync("u1");
        socket.SubProtocol.Should().Be("tars.v1");

        await SendAsync(socket, """{"type":"chat.echo","id":"c-1","data":{"text":"hi"}}""");
        Parse(await ReceiveAsync(socket)).Should().Be("""{"type":"tars.ack","replyTo":"c-1","data":{"text":"hi","user":"u1"}}""");

        await SendAsync(socket, """{"type":"chat.echo"}"""); // no id: no ack
        var pushed = await _publisher.PublishAsync(RealtimeTarget.ForUser("u1"), "orders.order-paid", null, cancellationToken: Ct);
        Parse(await ReceiveAsync(socket)).Should().Contain($"\"id\":\"{pushed.Id}\"").And.Contain("\"data\":null");
    }

    [Fact]
    public async Task Websocket_failures_are_problem_details()
    {
        using var socket = await OpenSocketAsync("u1");

        await SendAsync(socket, "not json");
        var invalid = JsonDocument.Parse(await ReceiveAsync(socket)).RootElement;
        invalid.GetProperty("type").GetString().Should().Be("tars.error");
        invalid.TryGetProperty("replyTo", out _).Should().BeFalse();
        invalid.GetProperty("error").GetProperty("code").GetString().Should().Be("Tars.Realtime.InvalidMessage");
        invalid.GetProperty("error").GetProperty("status").GetInt32().Should().Be(400);

        await SendAsync(socket, """{"type":"chat.unknown","id":"c-2"}""");
        var unknown = JsonDocument.Parse(await ReceiveAsync(socket)).RootElement;
        unknown.GetProperty("replyTo").GetString().Should().Be("c-2");
        unknown.GetProperty("error").GetProperty("code").GetString().Should().Be("Tars.Realtime.UnknownMessage");

        await SendAsync(socket, """{"type":"chat.fail","id":"c-3"}""");
        var failed = JsonDocument.Parse(await ReceiveAsync(socket)).RootElement.GetProperty("error");
        failed.GetProperty("code").GetString().Should().Be("Chat.RoomNotFound");
        failed.GetProperty("status").GetInt32().Should().Be(404);
        failed.TryGetProperty("instance", out _).Should().BeFalse();
    }

    [Fact]
    public async Task A_binary_frame_closes_the_connection_with_1003()
    {
        using var socket = await OpenSocketAsync("u1");
        await socket.SendAsync(new byte[] { 1, 2 }, WebSocketMessageType.Binary, true, Ct);
        var result = await socket.ReceiveAsync(new byte[64], Ct);
        result.MessageType.Should().Be(WebSocketMessageType.Close);
        socket.CloseStatus.Should().Be(WebSocketCloseStatus.InvalidMessageType);
    }

    [Fact]
    public async Task A_connection_too_far_behind_closes_with_1013()
    {
        using var socket = await OpenSocketAsync("u1", path: "/ws-behind");
        var buffer = new byte[64];
        WebSocketReceiveResult result;
        do result = await socket.ReceiveAsync(buffer, Ct);
        while (result.MessageType != WebSocketMessageType.Close);
        ((int?)socket.CloseStatus).Should().Be(1013);
    }

    [Fact]
    public async Task The_connection_closes_with_4401_when_the_token_expires()
    {
        using var socket = await OpenSocketAsync("u1", expiresIn: TimeSpan.FromSeconds(1));
        var result = await socket.ReceiveAsync(new byte[64], Ct);
        result.MessageType.Should().Be(WebSocketMessageType.Close);
        ((int?)socket.CloseStatus).Should().Be(4401);
    }

    [Fact]
    public async Task A_token_in_the_query_string_works_where_it_is_turned_on()
    {
        using var socket = new ClientWebSocket();
        socket.Options.AddSubProtocol("tars.v1");
        await socket.ConnectAsync(new Uri(WsBase, $"/ws?access_token={TestAuthentication.Token("u7")}"), Ct);
        await SendAsync(socket, """{"type":"chat.echo","id":"q"}""");
        (await ReceiveAsync(socket)).Should().Contain("\"user\":\"u7\"");
    }

    [Fact]
    public async Task A_client_without_the_subprotocol_is_refused()
    {
        using var socket = new ClientWebSocket();
        socket.Options.AddSubProtocol("graphql-ws");
        socket.Options.SetRequestHeader("Authorization", $"Bearer {TestAuthentication.Token("u1")}");
        socket.Options.CollectHttpResponseDetails = true;
        var connecting = () => socket.ConnectAsync(new Uri(WsBase, "/ws"), Ct);
        await connecting.Should().ThrowAsync<WebSocketException>();
        socket.HttpStatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    private Uri WsBase => new($"ws://{_base.Authority}");

    private async Task<ClientWebSocket> OpenSocketAsync(string user, TimeSpan? expiresIn = null, string path = "/ws")
    {
        var socket = new ClientWebSocket();
        socket.Options.AddSubProtocol("tars.v1");
        socket.Options.SetRequestHeader("Authorization", $"Bearer {TestAuthentication.Token(user, expiresIn)}");
        await socket.ConnectAsync(new Uri(WsBase, path), Ct);
        return socket;
    }

    private static Task SendAsync(WebSocket socket, string text)
        => socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, Ct);

    private static async Task<string> ReceiveAsync(WebSocket socket)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        var buffer = new byte[64 * 1024];
        var result = await socket.ReceiveAsync(buffer, timeout.Token);
        result.MessageType.Should().Be(WebSocketMessageType.Text);
        return Encoding.UTF8.GetString(buffer, 0, result.Count);
    }

    private static string Parse(string json) => JsonDocument.Parse(json).RootElement.GetRawText();

    private static async Task<EventStream> OpenEventsAsync(HttpClient http, string user, string? tenant = null, string? lastEventId = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/events");
        request.Headers.Add("Authorization", $"Bearer {TestAuthentication.Token(user)}");
        if (tenant is not null) request.Headers.Add("X-Tenant-Key", tenant);
        if (lastEventId is not null) request.Headers.Add("Last-Event-ID", lastEventId);
        var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentType!.MediaType.Should().Be("text/event-stream");
        return new EventStream(response, await response.Content.ReadAsStreamAsync(Ct));
    }

    /// <summary>Reads an event stream frame by frame (a frame ends with a blank line).</summary>
    private sealed class EventStream(HttpResponseMessage response, Stream stream) : IAsyncDisposable
    {
        private readonly StreamReader _reader = new(stream, Encoding.UTF8);

        public async Task<string> ReadFrameAsync()
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(Ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(10));
            var frame = new StringBuilder();
            while (await _reader.ReadLineAsync(timeout.Token) is { } line)
            {
                if (line.Length == 0)
                    return frame.Append('\n').ToString();
                frame.Append(line).Append('\n');
            }
            throw new EndOfStreamException();
        }

        /// <summary>The next frame that isn't a heartbeat.</summary>
        public async Task<string> ReadMessageFrameAsync()
        {
            while (true)
            {
                var frame = await ReadFrameAsync();
                if (frame != ": ping\n\n")
                    return frame;
            }
        }

        public ValueTask DisposeAsync()
        {
            _reader.Dispose();
            response.Dispose();
            return ValueTask.CompletedTask;
        }
    }

    private sealed class EchoHandler : IRealtimeMessageHandler
    {
        public Task<Result> HandleAsync(RealtimeRequest request, CancellationToken cancellationToken)
        {
            var text = request.Data is { } data && data.TryGetProperty("text", out var t) ? t.GetString() : null;
            return Task.FromResult<Result>(Result<object>.Success(new { text, user = request.Connection.User }));
        }
    }

    private sealed class FailingHandler : IRealtimeMessageHandler
    {
        public Task<Result> HandleAsync(RealtimeRequest request, CancellationToken cancellationToken)
            => Task.FromResult(Result.Failure(Error.NotFound("Chat.RoomNotFound", "The room does not exist.")));
    }

    private sealed class TenantAccessor : ITenantContextAccessor
    {
        public readonly AsyncLocal<string?> Key = new();
        public ITenantContext? Current => Key.Value is { } key ? new Tenant(key) : null;
        public void SetCurrent(ITenantContext? context) => Key.Value = context?.TenantKey;

        private sealed record Tenant(string TenantKey) : ITenantContext
        {
            public bool IsResolved => true;
            public string? TenantCode => null;
            public IReadOnlyDictionary<string, object?> Properties { get; } = new Dictionary<string, object?>();
            string? ITenantContext.TenantKey => TenantKey;
        }
    }

    /// <summary>Stands in for JWT bearer: the token is <c>{sub}.{exp}</c>.</summary>
    private sealed class TestAuthentication(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        public static string Token(string sub, TimeSpan? expiresIn = null)
            => $"{sub}.{DateTimeOffset.UtcNow.Add(expiresIn ?? TimeSpan.FromHours(1)).ToUnixTimeSeconds()}";

        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            if (Request.Headers.Authorization.ToString() is not { Length: > 7 } header || !header.StartsWith("Bearer "))
                return Task.FromResult(AuthenticateResult.NoResult());
            var parts = header[7..].Split('.');
            var identity = new ClaimsIdentity([new Claim("sub", parts[0]), new Claim("exp", parts[1])], "test");
            return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), "test")));
        }
    }
}
