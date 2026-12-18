using System.Text.Json;

namespace Pottmayer.Tars.Web.Realtime.Abstractions;

/// <summary>A request a WebSocket client sent: <c>{ type, id?, data? }</c>.</summary>
/// <param name="Type">The message name the application handles.</param>
/// <param name="Id">The client's id for the reply; without one there is no <c>tars.ack</c>.</param>
/// <param name="Data">The payload, or <c>null</c> when absent or JSON <c>null</c>.</param>
/// <param name="Connection">The connection it came from.</param>
public sealed record RealtimeRequest(string Type, string? Id, JsonElement? Data, IRealtimeConnection Connection);
