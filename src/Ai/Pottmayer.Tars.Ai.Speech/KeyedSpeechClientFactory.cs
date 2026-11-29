using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Ai.Abstractions;
using Pottmayer.Tars.Ai.Speech.Abstractions;

namespace Pottmayer.Tars.Ai.Speech;

/// <summary>
/// Resolves providers through keyed DI: each provider registers its <see cref="ISpeechClient"/> under a
/// service key equal to its name, and this looks it up by that key.
/// </summary>
internal sealed class KeyedSpeechClientFactory(IServiceProvider services) : ISpeechClientFactory
{
    public ISpeechClient GetClient(string provider)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(provider);

        return services.GetKeyedService<ISpeechClient>(provider)
            ?? throw new AiException(
                provider,
                $"No speech client is registered for provider '{provider}'.",
                isPermanent: true);
    }
}
