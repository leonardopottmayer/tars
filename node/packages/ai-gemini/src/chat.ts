import type { ChatClient, ChatRequest } from '@leonardopottmayer/tars-ai'
import { toCompletion } from './chat-completion.js'
import { toGeminiRequest } from './chat-request.js'
import type { GeminiOptions } from './options.js'
import { events, json } from './responses.js'
import { transport } from './transport.js'
import { type GeminiResponse, type Part, partsOf } from './wire.js'

/** Chat with tool calling over Gemini's `generateContent` (`streamGenerateContent` for `stream`). */
export function geminiChat(options: GeminiOptions = {}): ChatClient {
  const send = transport(options)
  const post = (request: ChatRequest, method: string) => send(request.model, method, toGeminiRequest(request), request.apiKey, request.signal)

  return {
    async complete(request) {
      const response = await json<GeminiResponse>(await post(request, 'generateContent'), request.model)
      return toCompletion(request.model, partsOf(response), response.usageMetadata)
    },
    async *stream(request) {
      const response = await post(request, 'streamGenerateContent?alt=sse')
      const parts: Part[] = []
      let usage: GeminiResponse['usageMetadata']

      for await (const event of events<GeminiResponse>(response, request.model)) {
        usage = event.usageMetadata ?? usage
        for (const part of partsOf(event)) {
          parts.push(part)
          if (part.text) yield { textDelta: part.text }
        }
      }

      yield { completion: toCompletion(request.model, parts, usage) }
    },
  }
}
