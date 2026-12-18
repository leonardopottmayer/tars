namespace Pottmayer.Tars.Web.Realtime;

/// <summary>A frame to write: its text, and the id of the message it carries (<c>null</c> for a reply).</summary>
public readonly record struct RealtimeFrame(string? MessageId, string Text);
