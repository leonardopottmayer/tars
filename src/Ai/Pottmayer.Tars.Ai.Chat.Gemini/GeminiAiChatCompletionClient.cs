using Microsoft.Extensions.Options;
using Pottmayer.Tars.Ai.Abstractions;
using Pottmayer.Tars.Ai.Chat.Abstractions;
using Pottmayer.Tars.Ai.Chat.Abstractions.Models;
using Pottmayer.Tars.Ai.Chat.Gemini.Options;
using Pottmayer.Tars.Ai.Chat.Gemini.Wire;
using System.Net.Http.Json;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Pottmayer.Tars.Ai.Chat.Gemini;

/// <summary>
/// An <see cref="IAiChatCompletionClient"/> over Gemini's generateContent endpoint (streamGenerateContent,
/// as server-sent events, for <see cref="StreamAsync"/>). Stateless: the model
/// and temperature come from each <see cref="ChatRequest"/>. The base address is configured on the
/// injected <see cref="HttpClient"/>; the API key is taken from the request when it carries one
/// (<see cref="ChatRequest.ApiKey"/>) and otherwise from <see cref="GeminiAiOptions.ApiKey"/>, so a
/// multi-user host can pass each user's own key per call.
/// </summary>
public sealed class GeminiAiChatCompletionClient(HttpClient httpClient, IOptions<GeminiAiOptions> options) : IAiChatCompletionClient
{
    /// <summary>The key this provider registers under, used with the client factory.</summary>
    public const string ProviderName = "gemini";

    private static readonly JsonSerializerOptions Json = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        PropertyNameCaseInsensitive = true,
    };

    private readonly string? _defaultApiKey = options.Value.ApiKey;

    public async Task<ChatCompletion> CompleteAsync(ChatRequest request, CancellationToken cancellationToken = default)
    {
        using var httpResponse = await SendAsync(request, "generateContent", HttpCompletionOption.ResponseContentRead, cancellationToken);

        GeminiResponse? payload;
        try
        {
            payload = await httpResponse.Content.ReadFromJsonAsync<GeminiResponse>(Json, cancellationToken);
        }
        catch (JsonException ex)
        {
            throw new AiException(
                ProviderName,
                "The Gemini response was not valid JSON.",
                isPermanent: false,
                model: request.Model,
                innerException: ex);
        }

        if (payload is null)
        {
            throw new AiException(
                ProviderName,
                "The Gemini response was empty.",
                isPermanent: false,
                model: request.Model);
        }

        return GeminiWireMapper.ToCompletion(request, payload);
    }

    /// <summary>
    /// Streams the reply: each server-sent event is a partial response whose text parts are yielded as
    /// they arrive. Function calls come whole; they, the thought signatures and the usage (on the last
    /// event) are gathered into the final <see cref="ChatCompletion"/>.
    /// </summary>
    public async IAsyncEnumerable<ChatStreamUpdate> StreamAsync(
        ChatRequest request, [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        using var httpResponse = await SendAsync(request, "streamGenerateContent?alt=sse", HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        using var reader = new StreamReader(await httpResponse.Content.ReadAsStreamAsync(cancellationToken));

        var parts = new List<GeminiPart>();
        GeminiUsage? usage = null;
        while (await reader.ReadLineAsync(cancellationToken) is { } line)
        {
            if (!line.StartsWith("data:", StringComparison.Ordinal))
                continue;

            GeminiResponse? chunk;
            try
            {
                chunk = JsonSerializer.Deserialize<GeminiResponse>(line.AsSpan(5).Trim(), Json);
            }
            catch (JsonException ex)
            {
                throw new AiException(
                    ProviderName,
                    "A Gemini stream event was not valid JSON.",
                    isPermanent: false,
                    model: request.Model,
                    innerException: ex);
            }

            usage = chunk?.UsageMetadata ?? usage;
            foreach (var part in chunk?.Candidates is { Count: > 0 } candidates ? candidates[0].Content?.Parts ?? [] : [])
            {
                parts.Add(part);
                if (!string.IsNullOrEmpty(part.Text))
                    yield return new ChatStreamUpdate(TextDelta: part.Text);
            }
        }

        var whole = new GeminiResponse([new GeminiCandidate(new GeminiContent("model", parts), null)], usage);
        yield return new ChatStreamUpdate(Completion: GeminiWireMapper.ToCompletion(request, whole));
    }

    /// <summary>
    /// Posts <paramref name="request"/> to <c>models/{model}:{method}</c> and returns the successful response
    /// (the caller disposes it); a missing key, a bad tool schema, an unreachable endpoint or an error
    /// status become an <see cref="AiException"/>.
    /// </summary>
    private async Task<HttpResponseMessage> SendAsync(
        ChatRequest request, string method, HttpCompletionOption completion, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var apiKey = string.IsNullOrEmpty(request.ApiKey) ? _defaultApiKey : request.ApiKey;
        if (string.IsNullOrWhiteSpace(apiKey))
        {
            throw new AiException(
                ProviderName,
                "No Gemini API key: set ChatRequest.ApiKey on the request or GeminiAiOptions.ApiKey.",
                isPermanent: true,
                model: request.Model);
        }

        GeminiRequest wire;
        try
        {
            wire = GeminiWireMapper.ToWireRequest(request);
        }
        catch (JsonException ex)
        {
            throw new AiException(
                ProviderName,
                "A tool's ParametersJsonSchema is not valid JSON.",
                isPermanent: true,
                model: request.Model,
                innerException: ex);
        }

        using var httpRequest = new HttpRequestMessage(
            HttpMethod.Post,
            $"v1beta/models/{request.Model}:{method}")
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
            throw new AiException(
                ProviderName,
                $"Could not reach the Gemini endpoint: {ex.Message}",
                isPermanent: false,
                model: request.Model,
                innerException: ex);
        }

        if (!httpResponse.IsSuccessStatusCode)
        {
            using (httpResponse)
            {
                var body = await httpResponse.Content.ReadAsStringAsync(cancellationToken);
                throw GeminiErrorClassifier.Classify(request.Model, httpResponse.StatusCode, body);
            }
        }

        return httpResponse;
    }
}
