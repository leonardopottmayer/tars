using System.Text.Json;

namespace Pottmayer.Tars.Web.Realtime.Abstractions;

/// <summary>What a server pushes over Server-Sent Events and WebSocket (spec/realtime.md).</summary>
/// <param name="Id">Unique per message; the event id when the message comes from an integration event.</param>
/// <param name="Type">The message name, as spec/events.md names an event.</param>
/// <param name="Version">The version of <paramref name="Type"/>, from 1.</param>
/// <param name="Timestamp">When the fact happened.</param>
/// <param name="Data">The payload, already serialized; <c>null</c> is JSON <c>null</c>.</param>
public sealed record RealtimeMessage(string Id, string Type, int Version, DateTimeOffset Timestamp, JsonElement? Data);
