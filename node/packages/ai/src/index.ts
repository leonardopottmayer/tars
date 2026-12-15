/**
 * An AI provider call failed. `permanent` is what callers act on: a permanent failure (unknown model, malformed
 * request, missing or invalid key) fails the same way on a retry; a transient one (unreachable, overloaded) may not.
 */
export class AiError extends Error {
  readonly provider: string
  readonly permanent: boolean
  /** The model the request named, when known. */
  readonly model: string | undefined
  /** The HTTP status behind the failure, when the server answered. */
  readonly status: number | undefined

  constructor(provider: string, message: string, init: { permanent: boolean; model?: string; status?: number; cause?: unknown }) {
    super(message, { cause: init.cause })
    this.name = 'AiError'
    this.provider = provider
    this.permanent = init.permanent
    this.model = init.model
    this.status = init.status
  }
}

// ---- Chat ---------------------------------------------------------------------------------------------------------

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

/** Binary content sent inline with a user turn: a voice note (`audio/ogg`), a photo (`image/jpeg`). Keep it small. */
export interface ChatAttachment {
  data: Uint8Array
  mimeType: string
}

/**
 * A call the model chose: the tool and its arguments, which the caller validates against the tool's schema before
 * running anything. `signature` is provider state (Gemini's thought signature): send the assistant message back as it
 * came when the conversation goes on.
 */
export interface ToolCall {
  name: string
  arguments: Record<string, unknown>
  id?: string
  signature?: string
}

/** One turn. An assistant turn may carry tool calls; a user turn may carry attachments. */
export interface ChatMessage {
  role: ChatRole
  content?: string
  toolCalls?: ToolCall[]
  attachments?: ChatAttachment[]
}

export const systemMessage = (content: string): ChatMessage => ({ role: 'system', content })
export const userMessage = (content: string, ...attachments: ChatAttachment[]): ChatMessage =>
  attachments.length ? { role: 'user', content, attachments } : { role: 'user', content }
/** The result of one tool call (JSON or plain text), sent after the assistant message that made it, in the same order. */
export const toolMessage = (content: string): ChatMessage => ({ role: 'tool', content })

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

// ---- Speech -------------------------------------------------------------------------------------------------------

/** A voice a provider offers: the name a request passes, how it sounds, and a word on its character. */
export interface SpeechVoice {
  name: string
  gender: 'feminine' | 'masculine'
  character: string
}

/**
 * One text-to-speech request. `style` is a direction in plain language ("dry, quick pace"); `language` a BCP 47 code,
 * or left out for the provider to detect.
 */
export interface SpeechRequest {
  model: string
  text: string
  voice: string
  style?: string
  language?: string
  apiKey?: string
  signal?: AbortSignal
}

/** Encoded audio, ready to play. */
export interface SpeechAudio {
  data: Uint8Array
  mimeType: string
}

/** A piece of streamed speech: 16-bit little-endian mono PCM, played right after the one before. */
export interface SpeechChunk {
  pcm: Uint8Array
  sampleRate: number
}

export interface SpeechClient {
  readonly voices: readonly SpeechVoice[]
  synthesize(request: SpeechRequest): Promise<SpeechAudio>
  /** The audio as it is generated, so playback starts long before the whole is ready. */
  stream(request: SpeechRequest): AsyncIterable<SpeechChunk>
}

// ---- Providers ----------------------------------------------------------------------------------------------------

/**
 * Clients by provider name (`gemini`, ...), so one application hosts several and picks one per call, typically from
 * the user's profile. An unknown name is a permanent `AiError`.
 */
export function aiProviders<T>(clients: Record<string, T>): { get(provider: string): T } {
  return {
    get(provider) {
      if (!Object.hasOwn(clients, provider)) throw new AiError(provider, `No AI provider is registered under '${provider}'.`, { permanent: true })
      return clients[provider]!
    },
  }
}
