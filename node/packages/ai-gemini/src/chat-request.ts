import type { ChatRequest } from '@leonardopottmayer/tars-ai'
import { base64, type Content, type Part } from './wire.js'

/** Gemini wants a tool result as an object: the content under `result`, parsed when it is JSON. */
function toolResult(content: string | undefined): Record<string, unknown> {
  if (content === undefined) return { result: '' }
  try {
    return { result: JSON.parse(content) }
  } catch {
    return { result: content }
  }
}

/**
 * The provider-neutral request in Gemini's shape. System turns go to `systemInstruction`; each tool result is paired
 * with the name of the call it answers, and the results of one turn's calls go back in one content; every call keeps
 * its thought signature, which Gemini 3 requires when a function-calling turn goes on.
 */
export function toGeminiRequest(request: ChatRequest): object {
  const contents: Content[] = []
  const system: Part[] = []
  const pending: string[] = []

  for (const message of request.messages) {
    if (message.role === 'system') {
      if (message.content) system.push({ text: message.content })
    } else if (message.role === 'user') {
      const parts: Part[] = message.attachments?.length
        ? [...(message.content ? [{ text: message.content }] : []), ...message.attachments.map((a) => ({ inlineData: { mimeType: a.mimeType, data: base64(a.data) } }))]
        : [{ text: message.content ?? '' }]
      contents.push({ role: 'user', parts })
    } else if (message.role === 'assistant') {
      const parts: Part[] = message.content ? [{ text: message.content }] : []
      for (const call of message.toolCalls ?? []) {
        parts.push({ functionCall: { name: call.name, args: call.arguments }, ...(call.signature && { thoughtSignature: call.signature }) })
        pending.push(call.name)
      }

      // Gemini refuses a content with no parts.
      contents.push({ role: 'model', parts: parts.length ? parts : [{ text: '' }] })
    } else {
      const name = pending.shift() ?? message.toolCalls?.[0]?.name ?? ''
      const part: Part = { functionResponse: { name, response: toolResult(message.content) } }
      const previous = contents.at(-1)
      if (previous?.role === 'user' && previous.parts.at(-1)?.functionResponse) previous.parts.push(part)
      else contents.push({ role: 'user', parts: [part] })
    }
  }

  const config = {
    ...(request.temperature !== undefined && { temperature: request.temperature }),
    ...(request.reasoning && { thinkingConfig: { thinkingLevel: request.reasoning } }),
  }

  return {
    contents,
    ...(request.tools?.length && {
      tools: [{ functionDeclarations: request.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }],
    }),
    ...(system.length && { systemInstruction: { parts: system } }),
    ...(Object.keys(config).length && { generationConfig: config }),
  }
}
