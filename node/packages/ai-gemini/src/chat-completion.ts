import type { ChatCompletion, ChatMessage, ToolCall } from '@leonardopottmayer/tars-ai'
import type { GeminiResponse, Part } from './wire.js'

/** Gemini's answer as a provider-neutral completion: the text, the tool calls with their signatures, and the usage. */
export function toCompletion(model: string, parts: Part[], usage: GeminiResponse['usageMetadata']): ChatCompletion {
  const text = parts.flatMap((p) => (p.text !== undefined ? [p.text] : [])).join('')
  const toolCalls: ToolCall[] = parts.flatMap((p) =>
    p.functionCall ? [{ name: p.functionCall.name, arguments: p.functionCall.args ?? {}, ...(p.thoughtSignature && { signature: p.thoughtSignature }) }] : [],
  )

  const message: ChatMessage = { role: 'assistant', ...(text && { content: text }), ...(toolCalls.length && { toolCalls }) }

  return {
    model,
    message,
    toolCalls,
    usage: {
      promptTokens: usage?.promptTokenCount ?? 0,
      completionTokens: usage?.candidatesTokenCount ?? 0,
      cachedPromptTokens: usage?.cachedContentTokenCount ?? 0,
      thinkingTokens: usage?.thoughtsTokenCount ?? 0,
    },
  }
}
