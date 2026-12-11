namespace Pottmayer.Tars.Ai.Speech.Abstractions.Models;

/// <summary>
/// A piece of streamed speech: raw 16-bit little-endian mono PCM at <see cref="SampleRate"/>, to be played
/// right after the piece before it.
/// </summary>
public sealed record SpeechChunk(byte[] Pcm, int SampleRate);
