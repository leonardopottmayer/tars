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
