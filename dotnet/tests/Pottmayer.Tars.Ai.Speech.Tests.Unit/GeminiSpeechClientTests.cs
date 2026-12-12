using System.Net;
using System.Text;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Pottmayer.Tars.Ai.Abstractions;
using Pottmayer.Tars.Ai.Chat.Gemini.DI;
using Pottmayer.Tars.Ai.Chat.Gemini.Options;
using Pottmayer.Tars.Ai.Speech.Abstractions;
using Pottmayer.Tars.Ai.Speech.Abstractions.Models;
using Pottmayer.Tars.Ai.Speech.DI;
using Pottmayer.Tars.Ai.Speech.Gemini;
using Pottmayer.Tars.Ai.Speech.Gemini.DI;

namespace Pottmayer.Tars.Ai.Speech.Tests.Unit;

public class GeminiSpeechClientTests
{
    [Fact]
    public async Task Synthesize_sends_voice_language_and_style_as_notes_and_returns_the_pcm_as_wav()
    {
        byte[] pcm = [1, 2, 3, 4];
        var json = $$$"""{"candidates":[{"content":{"parts":[{"inlineData":{"mimeType":"audio/L16;codec=pcm;rate=24000","data":"{{{Convert.ToBase64String(pcm)}}}"}}]}}]}""";
        var handler = new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(json, Encoding.UTF8, "application/json") });
        var client = new GeminiSpeechClient(new HttpClient(handler) { BaseAddress = new Uri("https://gen.example/") },
            Microsoft.Extensions.Options.Options.Create(new GeminiAiOptions()));

        var audio = await client.SynthesizeAsync(new SpeechRequest("tts-model", "Oi, chefe.", "Charon", Style: "Style: dry irony", ApiKey: "k", Language: "pt-BR"),
            TestContext.Current.CancellationToken);

        handler.LastRequest!.RequestUri!.AbsolutePath.Should().Be("/v1beta/models/tts-model:generateContent");
        handler.LastBody.Should().Contain("\"voiceName\":\"Charon\"").And.Contain("\"responseModalities\":[\"AUDIO\"]")
            .And.Contain("\"languageCode\":\"pt-BR\"").And.Contain("TRANSCRIPT\\nOi, chefe.");
        GeminiSpeechClient.Prompt(new SpeechRequest("m", "Oi, chefe.", "Charon", Style: "Style: dry irony"))
            .Should().Be("### DIRECTOR'S NOTES\nStyle: dry irony\n\n#### TRANSCRIPT\nOi, chefe.");
        audio.MimeType.Should().Be("audio/wav");
        audio.Data.Should().HaveCount(48);
        Encoding.ASCII.GetString(audio.Data, 0, 4).Should().Be("RIFF");
        BitConverter.ToInt32(audio.Data, 24).Should().Be(24000);
        audio.Data[44..].Should().Equal(pcm);
    }

    [Fact]
    public void Without_a_style_the_text_goes_alone()
    {
        GeminiSpeechClient.Prompt(new SpeechRequest("m", "Oi.", "Kore")).Should().Be("Oi.");
    }

    [Fact]
    public async Task A_response_that_is_already_a_wav_comes_back_unwrapped()
    {
        byte[] wav = [.. "RIFF"u8, 4, 0, 0, 0, .. "WAVE"u8, 9, 9];
        var json = $$$"""{"candidates":[{"content":{"parts":[{"inlineData":{"mimeType":"audio/L16;codec=pcm;rate=24000","data":"{{{Convert.ToBase64String(wav)}}}"}}]}}]}""";
        var handler = new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(json, Encoding.UTF8, "application/json") });
        var client = new GeminiSpeechClient(new HttpClient(handler) { BaseAddress = new Uri("https://gen.example/") },
            Microsoft.Extensions.Options.Options.Create(new GeminiAiOptions()));

        var audio = await client.SynthesizeAsync(new SpeechRequest("m", "oi", "Kore", ApiKey: "k"), TestContext.Current.CancellationToken);

        audio.Data.Should().Equal(wav);
    }

    [Fact]
    public async Task StreamAsync_yields_each_events_pcm_in_order()
    {
        string Event(byte[] pcm) => "data: " + $$$"""{"candidates":[{"content":{"parts":[{"inlineData":{"mimeType":"audio/l16; rate=24000; channels=1","data":"{{{Convert.ToBase64String(pcm)}}}"}}]}}]}""";
        var sse = Event([1, 2]) + "\r\n\r\n" + Event([3, 4]) + "\r\n\r\n";
        var handler = new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(sse, Encoding.UTF8, "text/event-stream") });
        var client = new GeminiSpeechClient(new HttpClient(handler) { BaseAddress = new Uri("https://gen.example/") },
            Microsoft.Extensions.Options.Options.Create(new GeminiAiOptions()));

        var chunks = new List<SpeechChunk>();
        await foreach (var chunk in client.StreamAsync(new SpeechRequest("tts-model", "oi", "Kore", ApiKey: "k"), TestContext.Current.CancellationToken))
            chunks.Add(chunk);

        handler.LastRequest!.RequestUri!.PathAndQuery.Should().Be("/v1beta/models/tts-model:streamGenerateContent?alt=sse");
        chunks.Select(c => c.Pcm).Should().BeEquivalentTo(new[] { new byte[] { 1, 2 }, new byte[] { 3, 4 } }, o => o.WithStrictOrdering());
        chunks.Should().OnlyContain(c => c.SampleRate == 24000);
    }

    [Fact]
    public async Task A_response_without_audio_is_a_transient_failure()
    {
        var handler = new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("""{"candidates":[]}""", Encoding.UTF8, "application/json") });
        var client = new GeminiSpeechClient(new HttpClient(handler) { BaseAddress = new Uri("https://gen.example/") },
            Microsoft.Extensions.Options.Options.Create(new GeminiAiOptions()));

        var act = () => client.SynthesizeAsync(new SpeechRequest("m", "oi", "Kore", ApiKey: "k"));

        (await act.Should().ThrowAsync<AiException>()).Which.IsPermanent.Should().BeFalse();
    }

    [Fact]
    public void The_voices_cover_both_genders()
    {
        var client = new GeminiSpeechClient(new HttpClient(), Microsoft.Extensions.Options.Options.Create(new GeminiAiOptions()));

        client.Voices.Select(v => v.Gender).Distinct().Should().BeEquivalentTo(["feminine", "masculine"]);
        client.Voices.Select(v => v.Name).Should().OnlyHaveUniqueItems();
    }

    [Fact]
    public void The_registrations_resolve_the_gemini_speech_client_by_name()
    {
        var builder = Host.CreateApplicationBuilder();
        builder.AddTarsAiChatGeminiOptions();
        builder.Services.AddTarsAiSpeechClientFactory().AddTarsAiSpeechGeminiHttpClient().AddTarsAiSpeechClientGemini();

        using var provider = builder.Services.BuildServiceProvider();

        provider.GetRequiredService<ISpeechClientFactory>().GetClient("gemini").Should().BeOfType<GeminiSpeechClient>();
    }

    private sealed class StubHandler(Func<HttpRequestMessage, HttpResponseMessage> responder) : HttpMessageHandler
    {
        public HttpRequestMessage? LastRequest { get; private set; }
        public string? LastBody { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            LastRequest = request;
            if (request.Content is not null)
                LastBody = await request.Content.ReadAsStringAsync(cancellationToken);
            return responder(request);
        }
    }
}
