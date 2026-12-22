import type { ChatMessage, ToolCall } from './chat-messages.js'

/** A tool the model may call; `parameters` is the JSON Schema object of its arguments. */
export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
}

/** How long a thinking model may reason before answering: less answers faster and spends fewer tokens. */
export type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high'

/**
 * One request. The model and the key come with each call, so one client serves every model, and each user can bring
 * their own key (`apiKey` overrides the provider's). `temperature: 0` for the deterministic output of a command pipeline.
 */
export interface ChatRequest {
  model: string
  messages: readonly ChatMessage[]
  tools?: readonly ToolDefinition[]
  temperature?: number
  reasoning?: ReasoningEffort
  apiKey?: string
  signal?: AbortSignal
}

/** Zero when the provider did not say. `cachedPromptTokens` is part of `promptTokens`; `thinkingTokens` is billed on top. */
export interface TokenUsage {
  promptTokens: number
  completionTokens: number
  cachedPromptTokens: number
  thinkingTokens: number
}

export interface ChatCompletion {
  model: string
  message: ChatMessage
  usage: TokenUsage
  /** The calls the model chose; empty when it answered in prose (`message.content`). */
  toolCalls: ToolCall[]
}

/** Text to append while the model writes, then the whole completion, the same `complete` would return. */
export type ChatStreamUpdate = { textDelta: string; completion?: never } | { completion: ChatCompletion; textDelta?: never }

/** A chat model with tool calling. Stateless: the conversation, the prompts and the retries above the provider's are the caller's. */
export interface ChatClient {
  complete(request: ChatRequest): Promise<ChatCompletion>
  stream(request: ChatRequest): AsyncIterable<ChatStreamUpdate>
}
