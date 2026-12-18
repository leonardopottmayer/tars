using System.Globalization;
using System.Net.WebSockets;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Multitenancy.Abstractions.Context;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Problems;
using Pottmayer.Tars.Web.Http;
using Pottmayer.Tars.Web.Realtime.Abstractions;
using Pottmayer.Tars.Web.Realtime.Options;

namespace Pottmayer.Tars.Web.Realtime.AspNetCore;

/// <summary>The Server-Sent Events and WebSocket endpoints of spec/realtime.md.</summary>
internal static class RealtimeEndpoints
{
    private const WebSocketCloseStatus TokenExpired = (WebSocketCloseStatus)4401;
    private const WebSocketCloseStatus TryAgainLater = (WebSocketCloseStatus)1013;

    public static async Task ServeEventsAsync(HttpContext context, RealtimeEndpointConfiguration configuration)
    {
        if (!await AdmitAsync(context, configuration))
            return;

        var services = context.RequestServices;
        var hub = services.GetRequiredService<RealtimeHub>();
        var options = services.GetRequiredService<IOptions<RealtimeOptions>>().Value;
        var time = services.GetRequiredService<TimeProvider>();

        context.Response.Headers.ContentType = "text/event-stream";
        context.Response.Headers.CacheControl = "no-cache";
        context.Response.Headers["X-Accel-Buffering"] = "no";
        context.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();

        using var connection = hub.Connect(TenantOf(context), UserOf(context.User), RealtimeWire.SseFrame);
        if (configuration.OnConnect is { } onConnect)
            await onConnect(connection, context);

        using var expiry = ExpiryOf(context.User, time);
        using var end = CancellationTokenSource.CreateLinkedTokenSource(
            context.RequestAborted, connection.Closed, expiry.Token, services.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping);
        try
        {
            await WriteAsync(context, RealtimeWire.SseOpen((int)options.Retry.TotalMilliseconds), end.Token);

            HashSet<string>? replayed = null;
            if (context.Request.Headers["Last-Event-ID"].ToString() is { Length: > 0 } lastEventId)
            {
                var (messages, reset, resetId) = hub.Replay(connection, lastEventId);
                if (reset is not null)
                    await WriteAsync(context, RealtimeWire.SseResetFrame(resetId, reset.Timestamp), end.Token);
                foreach (var message in messages)
                    await WriteAsync(context, RealtimeWire.SseFrame(message), end.Token);
                replayed = messages.Select(m => m.Id).ToHashSet(StringComparer.Ordinal);
            }

            while (true)
            {
                using (var tick = CancellationTokenSource.CreateLinkedTokenSource(end.Token))
                {
                    tick.CancelAfter(options.Heartbeat);
                    try
                    {
                        if (!await connection.Frames.WaitToReadAsync(tick.Token))
                            return;
                    }
                    catch (OperationCanceledException) when (!end.IsCancellationRequested)
                    {
                        await WriteAsync(context, RealtimeWire.SseHeartbeat, end.Token);
                        continue;
                    }
                }

                while (connection.Frames.TryRead(out var frame))
                {
                    if (frame.MessageId is not null && replayed?.Remove(frame.MessageId) == true)
                        continue;
                    await WriteAsync(context, frame.Text, end.Token);
                }
            }
        }
        catch (OperationCanceledException) when (end.IsCancellationRequested)
        {
            // The client left, the token expired, the connection fell behind or the host is stopping: the stream ends.
        }
    }

    public static async Task ServeWebSocketAsync(HttpContext context, RealtimeEndpointConfiguration configuration)
    {
        var protocols = context.WebSockets.WebSocketRequestedProtocols;
        if (!context.WebSockets.IsWebSocketRequest || (protocols.Count > 0 && !protocols.Contains(RealtimeWire.Subprotocol)))
        {
            await new HttpProblemResult(new HttpProblem
            {
                Title = DefaultHttpErrorMapper.TitleFor(400),
                Status = 400,
                Code = TarsErrorCodes.HttpError,
                Detail = $"A WebSocket request with the '{RealtimeWire.Subprotocol}' subprotocol is required."
            }).ExecuteAsync(context);
            return;
        }

        if (!await AdmitAsync(context, configuration))
            return;

        var services = context.RequestServices;
        var hub = services.GetRequiredService<RealtimeHub>();
        var options = services.GetRequiredService<IOptions<RealtimeOptions>>().Value;
        var time = services.GetRequiredService<TimeProvider>();
        var stopping = services.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping;

        using var socket = await context.WebSockets.AcceptWebSocketAsync(new WebSocketAcceptContext
        {
            SubProtocol = protocols.Count > 0 ? RealtimeWire.Subprotocol : null,
            KeepAliveInterval = options.Heartbeat,
            KeepAliveTimeout = options.Heartbeat * 2,
        });
        using var connection = hub.Connect(TenantOf(context), UserOf(context.User), RealtimeWire.ToJson);
        if (configuration.OnConnect is { } onConnect)
            await onConnect(connection, context);

        using var expiry = ExpiryOf(context.User, time);
        using var end = CancellationTokenSource.CreateLinkedTokenSource(connection.Closed, expiry.Token, stopping);

        // One sender (the queue), one receiver; a close frame is sent only once the sender stopped.
        var receiving = ReceiveAsync(socket, connection, context, options, context.RequestAborted);
        var sending = SendAsync(socket, connection, end.Token);
        await Task.WhenAny(receiving, sending);
        await end.CancelAsync();
        try { await sending; } catch (Exception e) when (e is OperationCanceledException or WebSocketException) { }

        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            if (receiving.IsCompleted)
            {
                var (status, description) = await receiving;
                if (socket.State == WebSocketState.CloseReceived)
                    await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, null, timeout.Token);
                else if (socket.State == WebSocketState.Open)
                    await socket.CloseAsync(status, description, timeout.Token);
                return;
            }

            var (code, reason) = expiry.IsCancellationRequested ? (TokenExpired, "token expired")
                : stopping.IsCancellationRequested ? (WebSocketCloseStatus.EndpointUnavailable, "shutting down")
                : connection.Closed.IsCancellationRequested ? (TryAgainLater, "too far behind")
                : (WebSocketCloseStatus.InternalServerError, null);
            if (socket.State == WebSocketState.Open)
                await socket.CloseOutputAsync(code, reason, timeout.Token);
            await receiving.WaitAsync(timeout.Token);
        }
        catch (Exception e) when (e is OperationCanceledException or WebSocketException)
        {
            socket.Abort();
        }
    }

    /// <summary>Reads the client's messages until it closes, or until a frame it may not send (then: the close to answer).</summary>
    private static async Task<(WebSocketCloseStatus Status, string? Description)> ReceiveAsync(
        WebSocket socket, RealtimeConnection connection, HttpContext context, RealtimeOptions options, CancellationToken cancellationToken)
    {
        var buffer = new byte[options.MaxMessageBytes + 1];
        while (true)
        {
            var length = 0;
            ValueWebSocketReceiveResult result;
            do
            {
                if (length == buffer.Length)
                    return (WebSocketCloseStatus.MessageTooBig, "message too big");
                result = await socket.ReceiveAsync(buffer.AsMemory(length), cancellationToken);
                length += result.Count;
                if (result.MessageType == WebSocketMessageType.Close)
                    return (WebSocketCloseStatus.NormalClosure, null);
                if (result.MessageType == WebSocketMessageType.Binary)
                    return (WebSocketCloseStatus.InvalidMessageType, "text frames only");
            }
            while (!result.EndOfMessage);

            if (length > options.MaxMessageBytes)
                return (WebSocketCloseStatus.MessageTooBig, "message too big");

            await HandleAsync(Encoding.UTF8.GetString(buffer, 0, length), connection, context, options, cancellationToken);
        }
    }

    private static async Task SendAsync(WebSocket socket, RealtimeConnection connection, CancellationToken cancellationToken)
    {
        while (await connection.Frames.WaitToReadAsync(cancellationToken))
        {
            while (connection.Frames.TryRead(out var frame))
                await socket.SendAsync(Encoding.UTF8.GetBytes(frame.Text), WebSocketMessageType.Text, true, cancellationToken);
        }
    }

    private static async Task HandleAsync(string text, RealtimeConnection connection, HttpContext context, RealtimeOptions options, CancellationToken cancellationToken)
    {
        var mapper = context.RequestServices.GetRequiredService<IHttpErrorMapper>();
        var parsed = RealtimeWire.ParseRequest(text);
        if (parsed.IsFailure)
        {
            connection.SendFrame(ErrorFrame(null, mapper.Map(parsed.Errors[0])));
            return;
        }

        var (type, id, data) = parsed.Value;
        await using var scope = context.RequestServices.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope();
        var handler = RealtimeWire.IsReserved(type) ? null : scope.ServiceProvider.GetKeyedService<IRealtimeMessageHandler>(type);
        if (handler is null)
        {
            connection.SendFrame(ErrorFrame(id, mapper.Map(RealtimeErrors.UnknownMessage)));
            return;
        }

        try
        {
            var result = await handler.HandleAsync(new RealtimeRequest(type, id, data, connection), cancellationToken);
            if (result.IsFailure)
                connection.SendFrame(ErrorFrame(id, mapper.Map(result.Errors[0])));
            else if (id is not null)
                connection.SendFrame(RealtimeWire.Ack(id, ValueOf(result) is { } value ? JsonSerializer.SerializeToElement(value, options.SerializerOptions) : null));
        }
        catch (Exception e) when (e is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            var expected = (e as IExpectedException)?.Errors.FirstOrDefault();
            if (expected is null)
                context.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(RealtimeEndpoints))
                    .LogError(e, "The realtime handler of {Type} failed", type);
            connection.SendFrame(ErrorFrame(id, expected is not null ? mapper.Map(expected) : mapper.Map(e)));
        }
    }

    /// <summary>The value of a <c>Result&lt;T&gt;</c>; <c>null</c> for a plain <see cref="Result"/>.</summary>
    private static object? ValueOf(Result result)
        => result.GetType().IsGenericType ? result.GetType().GetProperty(nameof(Result<object>.Value))!.GetValue(result) : null;

    private static string ErrorFrame(string? replyTo, HttpProblem problem)
        => RealtimeWire.Error(replyTo, JsonSerializer.SerializeToElement(problem));

    /// <summary>Refuses an anonymous connection where the endpoint requires a user.</summary>
    private static async Task<bool> AdmitAsync(HttpContext context, RealtimeEndpointConfiguration configuration)
    {
        if (configuration.AllowAnonymous || context.User.Identity?.IsAuthenticated == true)
            return true;
        var problem = context.RequestServices.GetRequiredService<IHttpErrorMapper>().Map(Error.Unauthorized(TarsErrorCodes.Unauthorized, string.Empty));
        await new HttpProblemResult(problem).ExecuteAsync(context);
        return false;
    }

    private static string? UserOf(ClaimsPrincipal user)
        => user.Identity?.IsAuthenticated == true ? user.FindFirst("sub")?.Value ?? user.FindFirst(ClaimTypes.NameIdentifier)?.Value : null;

    private static string? TenantOf(HttpContext context)
        => context.RequestServices.GetService<ITenantContextAccessor>()?.Current is { IsResolved: true } tenant ? tenant.TenantKey : null;

    /// <summary>Cancelled when the access token expires (its <c>exp</c>); never without one.</summary>
    private static CancellationTokenSource ExpiryOf(ClaimsPrincipal user, TimeProvider time)
    {
        if (user.FindFirst("exp")?.Value is not { } exp || !long.TryParse(exp, NumberStyles.Integer, CultureInfo.InvariantCulture, out var seconds))
            return new CancellationTokenSource();
        var left = DateTimeOffset.FromUnixTimeSeconds(seconds) - time.GetUtcNow();
        return new CancellationTokenSource(left > TimeSpan.Zero ? left : TimeSpan.Zero, time);
    }

    private static async Task WriteAsync(HttpContext context, string text, CancellationToken cancellationToken)
    {
        await context.Response.WriteAsync(text, cancellationToken);
        await context.Response.Body.FlushAsync(cancellationToken);
    }
}
