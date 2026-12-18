namespace Pottmayer.Tars.Web.Realtime.Abstractions;

/// <summary>
/// What a server instance kept for reconnects, after an id: <see cref="Found"/> is <c>false</c> when it didn't keep that
/// id, and <see cref="NewestId"/> is the id of the newest message it kept, if any.
/// </summary>
public sealed record RealtimeReplay(bool Found, IReadOnlyList<RealtimeEnvelope> Messages, string? NewestId);
