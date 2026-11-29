using Pottmayer.Tars.Ai.Abstractions;
using Pottmayer.Tars.Ai.Speech.Abstractions.Models;

namespace Pottmayer.Tars.Ai.Speech.Abstractions;

/// <summary>
/// Transport for a text-to-speech model. Stateless: voice, style and model come with each request.
/// Implementations throw <see cref="AiException"/> on failure, with <see cref="AiException.IsPermanent"/>
/// telling the caller whether retrying can ever help.
/// </summary>
public interface ISpeechClient
{
    /// <summary>The voices this provider offers, for a caller to pick from.</summary>
    IReadOnlyList<SpeechVoice> Voices { get; }

    /// <summary>Speaks <see cref="SpeechRequest.Text"/> and returns the audio, ready to play.</summary>
    Task<SpeechAudio> SynthesizeAsync(SpeechRequest request, CancellationToken cancellationToken = default);
}
