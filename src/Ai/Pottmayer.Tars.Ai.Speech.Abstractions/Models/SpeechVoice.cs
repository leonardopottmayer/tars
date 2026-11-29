namespace Pottmayer.Tars.Ai.Speech.Abstractions.Models;

/// <summary>
/// A voice a provider offers: its <see cref="Name"/> (what a request passes), whether it sounds
/// <c>feminine</c> or <c>masculine</c> (<see cref="Gender"/>), and a word on its character.
/// </summary>
public sealed record SpeechVoice(string Name, string Gender, string Character);
