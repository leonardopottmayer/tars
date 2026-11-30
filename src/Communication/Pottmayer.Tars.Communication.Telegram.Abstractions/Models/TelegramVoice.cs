namespace Pottmayer.Tars.Communication.Telegram.Abstractions.Models;

/// <summary>
/// A voice note. <see cref="Audio"/> is an OGG file encoded with Opus (Telegram also takes MP3 or M4A);
/// clients show it as a playable voice message with a waveform. <see cref="Duration"/>, when known, shows
/// before the note is downloaded. <see cref="Caption"/> is plain text, up to 1024 characters.
/// </summary>
public sealed record TelegramVoice(
    string ChatId,
    byte[] Audio,
    TimeSpan? Duration = null,
    string? Caption = null);
