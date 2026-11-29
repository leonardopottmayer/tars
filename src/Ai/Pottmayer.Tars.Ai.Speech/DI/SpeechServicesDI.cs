using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pottmayer.Tars.Ai.Speech.Abstractions;

namespace Pottmayer.Tars.Ai.Speech.DI;

public static class SpeechServicesDI
{
    /// <summary>
    /// Registers the <see cref="ISpeechClientFactory"/> that resolves speech providers by name. Registered
    /// via <c>TryAdd</c>, so it is idempotent; call it once alongside your provider registrations.
    /// </summary>
    public static IServiceCollection AddTarsAiSpeechClientFactory(this IServiceCollection services)
    {
        services.TryAddSingleton<ISpeechClientFactory, KeyedSpeechClientFactory>();
        return services;
    }
}
