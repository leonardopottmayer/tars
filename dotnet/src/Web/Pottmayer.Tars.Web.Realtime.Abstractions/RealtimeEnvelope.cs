namespace Pottmayer.Tars.Web.Realtime.Abstractions;

/// <summary>A published message and its target, as instances exchange it through the backplane.</summary>
public sealed record RealtimeEnvelope(RealtimeTarget Target, RealtimeMessage Message);
