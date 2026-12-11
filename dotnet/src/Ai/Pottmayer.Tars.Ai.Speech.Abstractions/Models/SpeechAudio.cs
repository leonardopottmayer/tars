namespace Pottmayer.Tars.Ai.Speech.Abstractions.Models;

/// <summary>Synthesized speech: the encoded audio and its media type (e.g. <c>audio/wav</c>).</summary>
public sealed record SpeechAudio(byte[] Data, string MimeType);
