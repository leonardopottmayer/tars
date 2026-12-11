using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Ai.Chat.Gemini.DI;
using Pottmayer.Tars.Ai.Chat.Gemini.Options;
using Pottmayer.Tars.Ai.Speech.Abstractions;

namespace Pottmayer.Tars.Ai.Speech.Gemini.DI;

/// <summary>
/// Registration helpers for the Gemini speech provider: the typed <see cref="HttpClient"/> behind
/// <see cref="GeminiSpeechClient"/> and its keyed <see cref="ISpeechClient"/> entry. Both read
/// <see cref="GeminiAiOptions"/>, registered with <c>AddTarsAiChatGeminiOptions</c>.
/// </summary>
public static class GeminiSpeechServicesDI
{
    /// <summary>
    /// Registers <see cref="GeminiSpeechClient"/> on a typed <see cref="HttpClient"/> with the base address,
    /// timeout and transient-failure retry of the Gemini chat provider (<see cref="GeminiAiOptions"/>).
    /// </summary>
    public static IServiceCollection AddTarsAiSpeechGeminiHttpClient(this IServiceCollection services)
    {
        services.AddHttpClient<GeminiSpeechClient>((sp, client) =>
        {
            var options = sp.GetRequiredService<IOptions<GeminiAiOptions>>().Value;
            client.BaseAddress = new Uri(options.BaseUrl.EndsWith('/') ? options.BaseUrl : options.BaseUrl + "/");
            client.Timeout = options.RequestTimeout;
        })
        .AddGeminiRetry("tars-gemini-speech-retry");

        return services;
    }

    /// <summary>
    /// Registers <see cref="GeminiSpeechClient"/> as the <see cref="ISpeechClient"/> keyed by
    /// <see cref="GeminiSpeechClient.ProviderName"/> (<c>gemini</c>), via <c>TryAdd</c>. Requires the typed client
    /// (<see cref="AddTarsAiSpeechGeminiHttpClient"/>) and the factory (<c>AddTarsAiSpeechClientFactory</c>).
    /// </summary>
    public static IServiceCollection AddTarsAiSpeechClientGemini(this IServiceCollection services)
    {
        services.TryAddKeyedTransient<ISpeechClient>(
            GeminiSpeechClient.ProviderName, (sp, _) => sp.GetRequiredService<GeminiSpeechClient>());

        return services;
    }
}
