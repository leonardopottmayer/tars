using System.Buffers.Binary;
using System.Net.Http.Json;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Ai.Abstractions;
using Pottmayer.Tars.Ai.Chat.Gemini;
using Pottmayer.Tars.Ai.Chat.Gemini.Options;
using Pottmayer.Tars.Ai.Speech.Abstractions;
using Pottmayer.Tars.Ai.Speech.Abstractions.Models;

namespace Pottmayer.Tars.Ai.Speech.Gemini;

/// <summary>
/// An <see cref="ISpeechClient"/> over Gemini's text-to-speech models (generateContent with an audio
/// response, or streamGenerateContent for <see cref="StreamAsync"/>). The style goes in front of the text as director's notes, with the text under a transcript
/// heading: a plain instruction in front was sometimes read aloud, this layout was not. Gemini returns
/// raw 16-bit PCM, which comes back wrapped as WAV, or (newer models) a whole WAV with a C2PA provenance
/// chunk after the samples, which comes back as is. Browsers play both. Endpoint, default key
/// and timeout are the chat provider's (<see cref="GeminiAiOptions"/>).
/// </summary>
public sealed class GeminiSpeechClient(HttpClient httpClient, IOptions<GeminiAiOptions> options) : ISpeechClient
{
    /// <summary>The key this provider registers under, used with the client factory.</summary>
    public const string ProviderName = "gemini";

    private static readonly JsonSerializerOptions Json = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        PropertyNameCaseInsensitive = true,
    };

    /// <summary>Gemini's prebuilt voices; each speaks every supported language.</summary>
    public IReadOnlyList<SpeechVoice> Voices { get; } =
    [
        new("Kore", "feminine", "firm"), new("Aoede", "feminine", "breezy"), new("Leda", "feminine", "youthful"),
        new("Zephyr", "feminine", "bright"), new("Callirrhoe", "feminine", "easy-going"), new("Autonoe", "feminine", "bright"),
        new("Despina", "feminine", "smooth"), new("Erinome", "feminine", "clear"), new("Laomedeia", "feminine", "upbeat"),
        new("Achernar", "feminine", "soft"), new("Gacrux", "feminine", "mature"), new("Pulcherrima", "feminine", "forward"),
        new("Vindemiatrix", "feminine", "gentle"), new("Sulafat", "feminine", "warm"),
        new("Charon", "masculine", "informative"), new("Puck", "masculine", "upbeat"), new("Fenrir", "masculine", "excitable"),
        new("Orus", "masculine", "firm"), new("Enceladus", "masculine", "breathy"), new("Iapetus", "masculine", "clear"),
        new("Umbriel", "masculine", "easy-going"), new("Algieba", "masculine", "smooth"), new("Algenib", "masculine", "gravelly"),
        new("Rasalgethi", "masculine", "informative"), new("Alnilam", "masculine", "firm"), new("Schedar", "masculine", "even"),
        new("Achird", "masculine", "friendly"), new("Zubenelgenubi", "masculine", "casual"), new("Sadachbia", "masculine", "lively"),
        new("Sadaltager", "masculine", "knowledgeable"),
    ];

    private readonly string? _defaultApiKey = options.Value.ApiKey;

    public async Task<SpeechAudio> SynthesizeAsync(SpeechRequest request, CancellationToken cancellationToken = default)
    {
        using var httpResponse = await SendAsync(request, "generateContent", HttpCompletionOption.ResponseContentRead, cancellationToken);

        TtsResponse? payload;
        try
        {
            payload = await httpResponse.Content.ReadFromJsonAsync<TtsResponse>(Json, cancellationToken);
        }
        catch (JsonException ex)
        {
            throw new AiException(ProviderName, "The Gemini response was not valid JSON.",
                isPermanent: false, model: request.Model, innerException: ex);
        }

        var audio = payload?.Candidates?.FirstOrDefault()?.Content?.Parts?.FirstOrDefault(p => p.InlineData is not null)?.InlineData
            ?? throw new AiException(ProviderName, "The Gemini response carried no audio.", isPermanent: false, model: request.Model);

        // Wrapping a whole WAV again would play its header and its C2PA chunk as noise.
        var bytes = Convert.FromBase64String(audio.Data);
        return new SpeechAudio(IsWav(bytes) ? bytes : Wav(bytes, SampleRate(audio.MimeType)), "audio/wav");
    }

    /// <summary>
    /// Streams the audio (streamGenerateContent): each server-sent event carries a few dozen milliseconds of
    /// raw PCM, the first within about half a second, and the whole comes several times faster than it plays.
    /// </summary>
    public async IAsyncEnumerable<SpeechChunk> StreamAsync(
        SpeechRequest request, [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        using var httpResponse = await SendAsync(request, "streamGenerateContent?alt=sse", HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        using var reader = new StreamReader(await httpResponse.Content.ReadAsStreamAsync(cancellationToken));

        var any = false;
        while (await reader.ReadLineAsync(cancellationToken) is { } line)
        {
            if (!line.StartsWith("data:", StringComparison.Ordinal))
                continue;

            TtsResponse? chunk;
            try
            {
                chunk = JsonSerializer.Deserialize<TtsResponse>(line.AsSpan(5).Trim(), Json);
            }
            catch (JsonException ex)
            {
                throw new AiException(ProviderName, "A Gemini stream event was not valid JSON.",
                    isPermanent: false, model: request.Model, innerException: ex);
            }

            foreach (var part in chunk?.Candidates is { Count: > 0 } candidates ? candidates[0].Content?.Parts ?? [] : [])
            {
                if (part.InlineData is not { } audio)
                    continue;
                any = true;
                yield return new SpeechChunk(Convert.FromBase64String(audio.Data), SampleRate(audio.MimeType));
            }
        }

        if (!any)
            throw new AiException(ProviderName, "The Gemini stream carried no audio.", isPermanent: false, model: request.Model);
    }

    /// <summary>Posts the request to <paramref name="method"/> and fails with a classified error on a bad status.</summary>
    private async Task<HttpResponseMessage> SendAsync(
        SpeechRequest request, string method, HttpCompletionOption completion, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var apiKey = string.IsNullOrEmpty(request.ApiKey) ? _defaultApiKey : request.ApiKey;
        if (string.IsNullOrWhiteSpace(apiKey))
            throw new AiException(ProviderName, "No Gemini API key: set SpeechRequest.ApiKey or GeminiAiOptions.ApiKey.",
                isPermanent: true, model: request.Model);

        var wire = new TtsRequest(
            [new TtsContent("user", [new TtsPart(Text: Prompt(request))])],
            new TtsGenerationConfig(["AUDIO"], new TtsSpeechConfig(
                new TtsVoiceConfig(new TtsPrebuiltVoice(request.Voice)),
                string.IsNullOrWhiteSpace(request.Language) ? null : request.Language)));

        using var httpRequest = new HttpRequestMessage(HttpMethod.Post, $"v1beta/models/{request.Model}:{method}")
        {
            Content = JsonContent.Create(wire, options: Json),
        };
        httpRequest.Headers.Add("x-goog-api-key", apiKey);

        HttpResponseMessage httpResponse;
        try
        {
            httpResponse = await httpClient.SendAsync(httpRequest, completion, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            throw new AiException(ProviderName, $"Could not reach the Gemini endpoint: {ex.Message}",
                isPermanent: false, model: request.Model, innerException: ex);
        }

        if (httpResponse.IsSuccessStatusCode)
            return httpResponse;

        using (httpResponse)
        {
            var body = await httpResponse.Content.ReadAsStringAsync(cancellationToken);
            throw GeminiErrorClassifier.Classify(request.Model, httpResponse.StatusCode, body);
        }
    }

    /// <summary>Whether the bytes are already a WAV file (a RIFF/WAVE header).</summary>
    internal static bool IsWav(byte[] data) =>
        data.Length >= 12 && data.AsSpan(0, 4).SequenceEqual("RIFF"u8) && data.AsSpan(8, 4).SequenceEqual("WAVE"u8);

    /// <summary>
    /// The text to send: the request's text alone, or, with a style, the style as director's notes above
    /// the text under a transcript heading (the layout Google's speech guide recommends). These models take
    /// no system instruction, so the notes go in the same message.
    /// </summary>
    internal static string Prompt(SpeechRequest request) =>
        string.IsNullOrWhiteSpace(request.Style)
            ? request.Text
            : $"### DIRECTOR'S NOTES\n{request.Style.Trim()}\n\n#### TRANSCRIPT\n{request.Text}";

    /// <summary>The rate in a PCM media type such as <c>audio/L16;codec=pcm;rate=24000</c>; 24 kHz when absent.</summary>
    internal static int SampleRate(string mimeType)
    {
        foreach (var parameter in mimeType.Split(';'))
        {
            var pair = parameter.Split('=', 2, StringSplitOptions.TrimEntries);
            if (pair is ["rate", var value] && int.TryParse(value, out var rate))
                return rate;
        }
        return 24000;
    }

    /// <summary>Wraps 16-bit mono little-endian PCM in a WAV (RIFF) header.</summary>
    internal static byte[] Wav(byte[] pcm, int sampleRate)
    {
        var wav = new byte[44 + pcm.Length];
        var span = wav.AsSpan();
        "RIFF"u8.CopyTo(span);
        BinaryPrimitives.WriteInt32LittleEndian(span[4..], 36 + pcm.Length);
        "WAVEfmt "u8.CopyTo(span[8..]);
        BinaryPrimitives.WriteInt32LittleEndian(span[16..], 16);           // fmt chunk size
        BinaryPrimitives.WriteInt16LittleEndian(span[20..], 1);            // PCM
        BinaryPrimitives.WriteInt16LittleEndian(span[22..], 1);            // mono
        BinaryPrimitives.WriteInt32LittleEndian(span[24..], sampleRate);
        BinaryPrimitives.WriteInt32LittleEndian(span[28..], sampleRate * 2); // byte rate
        BinaryPrimitives.WriteInt16LittleEndian(span[32..], 2);            // block align
        BinaryPrimitives.WriteInt16LittleEndian(span[34..], 16);           // bits per sample
        "data"u8.CopyTo(span[36..]);
        BinaryPrimitives.WriteInt32LittleEndian(span[40..], pcm.Length);
        pcm.CopyTo(span[44..]);
        return wav;
    }

    private sealed record TtsRequest(
        [property: JsonPropertyName("contents")] IReadOnlyList<TtsContent> Contents,
        [property: JsonPropertyName("generationConfig")] TtsGenerationConfig GenerationConfig);

    private sealed record TtsContent(
        [property: JsonPropertyName("role")] string? Role,
        [property: JsonPropertyName("parts")] IReadOnlyList<TtsPart>? Parts);

    private sealed record TtsPart(
        [property: JsonPropertyName("text")] string? Text = null,
        [property: JsonPropertyName("inlineData")] TtsInlineData? InlineData = null);

    private sealed record TtsInlineData(
        [property: JsonPropertyName("mimeType")] string MimeType,
        [property: JsonPropertyName("data")] string Data);

    private sealed record TtsGenerationConfig(
        [property: JsonPropertyName("responseModalities")] IReadOnlyList<string> ResponseModalities,
        [property: JsonPropertyName("speechConfig")] TtsSpeechConfig SpeechConfig);

    private sealed record TtsSpeechConfig(
        [property: JsonPropertyName("voiceConfig")] TtsVoiceConfig VoiceConfig,
        [property: JsonPropertyName("languageCode")] string? LanguageCode);

    private sealed record TtsVoiceConfig([property: JsonPropertyName("prebuiltVoiceConfig")] TtsPrebuiltVoice PrebuiltVoiceConfig);

    private sealed record TtsPrebuiltVoice([property: JsonPropertyName("voiceName")] string VoiceName);

    private sealed record TtsResponse([property: JsonPropertyName("candidates")] IReadOnlyList<TtsCandidate>? Candidates);

    private sealed record TtsCandidate([property: JsonPropertyName("content")] TtsContent? Content);
}
