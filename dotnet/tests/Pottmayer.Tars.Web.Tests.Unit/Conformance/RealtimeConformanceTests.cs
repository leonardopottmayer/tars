using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Realtime;
using Pottmayer.Tars.Web.Realtime.Abstractions;
using Pottmayer.Tars.Web.Realtime.Options;

namespace Pottmayer.Tars.Web.Tests.Unit.Conformance;

/// <summary>spec/conformance/realtime.json.</summary>
public class RealtimeConformanceTests
{
    private static readonly JsonElement Vectors = ConformanceVectors.Load("realtime.json");

    [Fact]
    public void Frames_of_an_event_stream()
    {
        var sse = Vectors.GetProperty("sse");
        RealtimeWire.SseOpen(3000).Should().Be(sse.GetProperty("open").GetString());
        RealtimeWire.SseHeartbeat.Should().Be(sse.GetProperty("heartbeat").GetString());
        foreach (var c in sse.GetProperty("messages").EnumerateArray())
            RealtimeWire.SseFrame(RealtimeWire.ReadMessage(c.GetProperty("message"))).Should().Be(c.GetProperty("frame").GetString(), c.GetProperty("reason").GetString());
    }

    [Fact]
    public void Targets_reach_the_connections_that_match_every_field()
    {
        var targets = Vectors.GetProperty("targets");
        var connections = targets.GetProperty("connections").EnumerateArray().Select(ConnectionOf).ToList();
        foreach (var c in targets.GetProperty("cases").EnumerateArray())
        {
            var target = TargetOf(c.GetProperty("target"));
            connections.Where(target.Matches).Select(x => x.Id)
                .Should().Equal(c.GetProperty("delivered").EnumerateArray().Select(x => x.GetString()), c.GetProperty("target").GetRawText());
        }
    }

    [Fact]
    public async Task Reconnecting_replays_what_the_connection_missed_or_resets()
    {
        var replay = Vectors.GetProperty("replay");
        foreach (var c in replay.GetProperty("cases").EnumerateArray())
        {
            var options = Options.Create(new RealtimeOptions());
            var time = TimeProvider.System;
            var hub = new RealtimeHub(new InMemoryRealtimeBackplane(), new MemoryRealtimeReplayStore(options, time), options, time);
            var kept = c.TryGetProperty("kept", out var own) ? own : replay.GetProperty("kept");
            foreach (var e in kept.EnumerateArray())
                await hub.DeliverAsync(new RealtimeEnvelope(TargetOf(e.GetProperty("target")), RealtimeWire.ReadMessage(e.GetProperty("message"))));

            var conn = replay.GetProperty("connection");
            using var connection = hub.Connect(Str(conn, "tenant"), Str(conn, "user"), RealtimeWire.SseFrame);
            var (messages, reset, resetId) = hub.Replay(connection, c.GetProperty("lastEventId").GetString()!);

            var reason = c.GetProperty("reason").GetString();
            if (c.TryGetProperty("sends", out var sends))
            {
                reset.Should().BeNull(reason);
                messages.Select(m => m.Id).Should().Equal(sends.EnumerateArray().Select(x => x.GetString()), reason);
            }
            else
            {
                reset!.Type.Should().Be("tars.reset", reason);
                (resetId ?? "").Should().Be(c.GetProperty("reset").GetString(), reason);
                RealtimeWire.SseResetFrame(resetId, reset.Timestamp).Should().StartWith($"id: {c.GetProperty("reset").GetString()}\nevent: tars.reset\n", reason);
            }
        }
    }

    [Fact]
    public void Client_messages_are_read_or_refused()
    {
        var messages = Vectors.GetProperty("clientMessages");
        var handles = messages.GetProperty("handles").EnumerateArray().Select(x => x.GetString()!).ToHashSet();
        foreach (var c in messages.GetProperty("cases").EnumerateArray())
        {
            var text = c.GetProperty("text").GetString()!;
            var parsed = RealtimeWire.ParseRequest(text);
            var code = parsed.IsFailure ? parsed.Errors[0].Code
                : RealtimeWire.IsReserved(parsed.Value.Type) || !handles.Contains(parsed.Value.Type) ? RealtimeErrors.UnknownMessage.Code
                : null;

            if (c.TryGetProperty("fails", out var fails))
            {
                code.Should().Be(fails.GetString(), text);
                continue;
            }

            code.Should().BeNull(text);
            var request = c.GetProperty("request");
            parsed.Value.Type.Should().Be(request.GetProperty("type").GetString());
            parsed.Value.Id.Should().Be(Str(request, "id"));
            var expected = request.TryGetProperty("data", out var data) && data.ValueKind != JsonValueKind.Null ? data : (JsonElement?)null;
            (parsed.Value.Data is { } actual && expected is { } e ? JsonElement.DeepEquals(actual, e) : parsed.Value.Data is null && expected is null).Should().BeTrue(text);
        }
    }

    [Fact]
    public void Backplane_messages_are_written_and_read_the_same_everywhere()
    {
        foreach (var c in Vectors.GetProperty("backplane").EnumerateArray())
        {
            var envelope = new RealtimeEnvelope(TargetOf(c.GetProperty("target")), RealtimeWire.ReadMessage(c.GetProperty("message")));
            RealtimeWire.ToBackplane(envelope).Should().Be(c.GetProperty("text").GetString());
            RealtimeWire.FromBackplane(c.GetProperty("text").GetString()!).Target.Should().Be(envelope.Target);
        }
    }

    private static RealtimeTarget TargetOf(JsonElement t) => new(Str(t, "tenant"), Str(t, "user"), Str(t, "group"), Str(t, "connection"));

    private static string? Str(JsonElement obj, string name) => obj.TryGetProperty(name, out var v) ? v.GetString() : null;

    private static FakeConnection ConnectionOf(JsonElement c)
    {
        var connection = new FakeConnection(c.GetProperty("id").GetString()!, Str(c, "tenant"), Str(c, "user"));
        foreach (var g in c.GetProperty("groups").EnumerateArray())
            connection.Join(g.GetString()!);
        return connection;
    }

    private sealed class FakeConnection(string id, string? tenant, string? user) : IRealtimeConnection
    {
        private readonly HashSet<string> _groups = [];
        public string Id => id;
        public string? Tenant => tenant;
        public string? User => user;
        public bool IsInGroup(string group) => _groups.Contains(group);
        public void Join(string group) => _groups.Add(group);
        public void Leave(string group) => _groups.Remove(group);
    }
}
