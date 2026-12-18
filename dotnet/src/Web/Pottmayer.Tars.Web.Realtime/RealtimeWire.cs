using System.Globalization;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Realtime.Abstractions;

namespace Pottmayer.Tars.Web.Realtime;

/// <summary>The text of spec/realtime.md: messages, SSE frames, client requests, WebSocket replies and backplane messages.</summary>
public static partial class RealtimeWire
{
    /// <summary>The WebSocket subprotocol.</summary>
    public const string Subprotocol = "tars.v1";

    /// <summary>The type of the message that tells a reconnecting client to reload its state.</summary>
    public const string ResetType = "tars.reset";

    // Unicode as is (the JSON contract writes UTF-8), the same bytes the Node implementation writes.
    private static readonly JsonWriterOptions Writer = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    /// <summary>Whether <paramref name="type"/> is a message name: spec/events.md's event name.</summary>
    public static bool IsValidType(string? type) => type is not null && TypeName().IsMatch(type);

    /// <summary>Whether <paramref name="type"/> is in the <c>tars</c> area, reserved for this contract.</summary>
    public static bool IsReserved(string type) => type.StartsWith("tars.", StringComparison.Ordinal);

    /// <summary>The message as compact JSON, fields in contract order.</summary>
    public static string ToJson(RealtimeMessage message) => Write(w => WriteMessage(w, message));

    /// <summary>The Server-Sent Events frame of a message.</summary>
    public static string SseFrame(RealtimeMessage message)
        => $"id: {message.Id}\nevent: {message.Type}\ndata: {ToJson(message)}\n\n";

    /// <summary>The first frame of an event stream.</summary>
    public static string SseOpen(int retryMilliseconds) => $"retry: {retryMilliseconds.ToString(CultureInfo.InvariantCulture)}\n\n";

    /// <summary>A heartbeat: an SSE comment.</summary>
    public const string SseHeartbeat = ": ping\n\n";

    /// <summary>
    /// The <c>tars.reset</c> message for a reconnect the instance can't replay; its id is the newest kept one (so the
    /// next reconnect resumes there), or a new one when it kept none.
    /// </summary>
    public static RealtimeMessage Reset(string? newestId, DateTimeOffset now)
        => new(newestId ?? Guid.NewGuid().ToString(), ResetType, 1, now, null);

    /// <summary>The SSE frame of <see cref="Reset"/>: its <c>id:</c> line is empty when the instance kept nothing.</summary>
    public static string SseResetFrame(string? newestId, DateTimeOffset now)
    {
        var reset = Reset(newestId, now);
        return $"id: {newestId}\nevent: {reset.Type}\ndata: {ToJson(reset)}\n\n";
    }

    /// <summary>The backplane message: <c>{ target, message }</c>, absent target fields not written.</summary>
    public static string ToBackplane(RealtimeEnvelope envelope) => Write(w =>
    {
        w.WriteStartObject();
        w.WriteStartObject("target");
        if (envelope.Target.Tenant is { } tenant) w.WriteString("tenant", tenant);
        if (envelope.Target.User is { } user) w.WriteString("user", user);
        if (envelope.Target.Group is { } group) w.WriteString("group", group);
        if (envelope.Target.Connection is { } connection) w.WriteString("connection", connection);
        w.WriteEndObject();
        w.WritePropertyName("message");
        WriteMessage(w, envelope.Message);
        w.WriteEndObject();
    });

    public static RealtimeEnvelope FromBackplane(string text)
    {
        using var doc = JsonDocument.Parse(text);
        var target = doc.RootElement.GetProperty("target");
        return new RealtimeEnvelope(
            new RealtimeTarget(Str(target, "tenant"), Str(target, "user"), Str(target, "group"), Str(target, "connection")),
            ReadMessage(doc.RootElement.GetProperty("message")));
    }

    public static RealtimeMessage ReadMessage(JsonElement json) => new(
        json.GetProperty("id").GetString()!,
        json.GetProperty("type").GetString()!,
        json.GetProperty("version").GetInt32(),
        DateTimeOffset.Parse(json.GetProperty("timestamp").GetString()!, CultureInfo.InvariantCulture),
        json.TryGetProperty("data", out var data) && data.ValueKind != JsonValueKind.Null ? data.Clone() : null);

    /// <summary>
    /// Reads a client's text frame: <c>{ type, id?, data? }</c>, or <see cref="RealtimeErrors.InvalidMessage"/>. Whether
    /// the type is handled is the caller's question.
    /// </summary>
    public static Result<(string Type, string? Id, JsonElement? Data)> ParseRequest(string text)
    {
        JsonDocument doc;
        try { doc = JsonDocument.Parse(text); }
        catch (JsonException) { return RealtimeErrors.InvalidMessage; }

        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("type", out var type) || type.ValueKind != JsonValueKind.String || !IsValidType(type.GetString())
                || (root.TryGetProperty("id", out var id) && id.ValueKind != JsonValueKind.String))
                return RealtimeErrors.InvalidMessage;

            JsonElement? data = root.TryGetProperty("data", out var d) && d.ValueKind != JsonValueKind.Null ? d.Clone() : null;
            return Result<(string, string?, JsonElement?)>.Success((type.GetString()!, root.TryGetProperty("id", out id) ? id.GetString() : null, data));
        }
    }

    /// <summary>The <c>tars.ack</c> reply.</summary>
    public static string Ack(string replyTo, JsonElement? data) => Write(w =>
    {
        w.WriteStartObject();
        w.WriteString("type", "tars.ack");
        w.WriteString("replyTo", replyTo);
        w.WritePropertyName("data");
        if (data is { } value) value.WriteTo(w); else w.WriteNullValue();
        w.WriteEndObject();
    });

    /// <summary>The <c>tars.error</c> reply; <paramref name="problem"/> is the Problem Details body, serialized.</summary>
    public static string Error(string? replyTo, JsonElement problem) => Write(w =>
    {
        w.WriteStartObject();
        w.WriteString("type", "tars.error");
        if (replyTo is not null) w.WriteString("replyTo", replyTo);
        w.WritePropertyName("error");
        problem.WriteTo(w);
        w.WriteEndObject();
    });

    /// <summary>An RFC 3339 UTC instant with <c>Z</c>, fractions only when not zero.</summary>
    public static string Timestamp(DateTimeOffset value)
        => value.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.FFFFFFF'Z'", CultureInfo.InvariantCulture);

    private static void WriteMessage(Utf8JsonWriter w, RealtimeMessage m)
    {
        w.WriteStartObject();
        w.WriteString("id", m.Id);
        w.WriteString("type", m.Type);
        w.WriteNumber("version", m.Version);
        w.WriteString("timestamp", Timestamp(m.Timestamp));
        w.WritePropertyName("data");
        if (m.Data is { } data) data.WriteTo(w); else w.WriteNullValue();
        w.WriteEndObject();
    }

    private static string Write(Action<Utf8JsonWriter> write)
    {
        using var buffer = new MemoryStream();
        using (var w = new Utf8JsonWriter(buffer, Writer))
            write(w);
        return Encoding.UTF8.GetString(buffer.GetBuffer(), 0, (int)buffer.Length);
    }

    private static string? Str(JsonElement obj, string name)
        => obj.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    [GeneratedRegex(@"^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)+$", RegexOptions.CultureInvariant)]
    private static partial Regex TypeName();
}
