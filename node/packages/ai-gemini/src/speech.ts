import { AiError, type SpeechClient, type SpeechRequest } from '@leonardopottmayer/tars-ai'
import { isWav, sampleRate, wav } from './audio.js'
import { GEMINI, type GeminiOptions } from './options.js'
import { events, json } from './responses.js'
import { transport } from './transport.js'
import { type GeminiResponse, partsOf } from './wire.js'
import { GEMINI_VOICES } from './voices.js'

/** The style as director's notes above the text: a plain instruction in front was sometimes read aloud, this layout was not. */
export const speechPrompt = (request: Pick<SpeechRequest, 'text' | 'style'>): string =>
  request.style?.trim() ? `### DIRECTOR'S NOTES\n${request.style.trim()}\n\n#### TRANSCRIPT\n${request.text}` : request.text

/**
 * Text to speech over Gemini's speech models. Gemini answers raw PCM, which comes back wrapped as WAV, or (newer
 * models) a whole WAV with a provenance chunk after the samples, which comes back as it is. Browsers play both.
 */
export function geminiSpeech(options: GeminiOptions = {}): SpeechClient {
  const send = transport(options)
  const post = (request: SpeechRequest, method: string) =>
    send(
      request.model,
      method,
      {
        contents: [{ role: 'user', parts: [{ text: speechPrompt(request) }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: request.voice } },
            ...(request.language?.trim() && { languageCode: request.language }),
          },
        },
      },
      request.apiKey,
      request.signal,
    )

  return {
    voices: GEMINI_VOICES,
    async synthesize(request) {
      const response = await json<GeminiResponse>(await post(request, 'generateContent'), request.model)
      const audio = partsOf(response).find((p) => p.inlineData)?.inlineData
      if (!audio) throw new AiError(GEMINI, 'The Gemini response carried no audio.', { permanent: false, model: request.model })

      const bytes = new Uint8Array(Buffer.from(audio.data, 'base64'))

      // Wrapping a whole WAV again would play its header and its provenance chunk as noise.
      return { data: isWav(bytes) ? bytes : wav(bytes, sampleRate(audio.mimeType)), mimeType: 'audio/wav' }
    },
    async *stream(request) {
      let any = false
      for await (const event of events<GeminiResponse>(await post(request, 'streamGenerateContent?alt=sse'), request.model))
        for (const part of partsOf(event)) {
          if (!part.inlineData) continue
          any = true
          yield { pcm: new Uint8Array(Buffer.from(part.inlineData.data, 'base64')), sampleRate: sampleRate(part.inlineData.mimeType) }
        }

      if (!any) throw new AiError(GEMINI, 'The Gemini stream carried no audio.', { permanent: false, model: request.model })
    },
  }
}
