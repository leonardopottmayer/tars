using Pottmayer.Tars.Ai.Abstractions;

namespace Pottmayer.Tars.Ai.Speech.Abstractions;

/// <summary>
/// Resolves the <see cref="ISpeechClient"/> for a named provider (e.g. <c>gemini</c>). Each provider package
/// registers its client under its own name, so adding a provider is a registration, not a change here.
/// </summary>
public interface ISpeechClientFactory
{
    /// <summary>
    /// Returns the client registered for <paramref name="provider"/>. Throws <see cref="AiException"/> when
    /// no provider by that name is registered.
    /// </summary>
    ISpeechClient GetClient(string provider);
}
