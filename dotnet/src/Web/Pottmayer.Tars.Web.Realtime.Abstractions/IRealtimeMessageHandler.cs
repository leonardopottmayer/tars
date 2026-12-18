using Pottmayer.Tars.Core.Primitives.Outcomes;

namespace Pottmayer.Tars.Web.Realtime.Abstractions;

/// <summary>
/// Handles one message type a WebSocket client sends; register it with <c>AddTarsRealtimeHandler</c>. It runs in its own
/// DI scope, with the connection's user and tenant as the current ones. <c>Result.Success()</c> answers a <c>tars.ack</c>
/// with <c>data: null</c>, <c>Result&lt;T&gt;.Success(value)</c> one with the value; a failure (or a thrown
/// <see cref="IExpectedException"/>) becomes a <c>tars.error</c>.
/// </summary>
public interface IRealtimeMessageHandler
{
    Task<Result> HandleAsync(RealtimeRequest request, CancellationToken cancellationToken);
}
