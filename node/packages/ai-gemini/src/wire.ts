// Gemini's own shapes, as much of them as is read here.
export interface Part {
  text?: string
  functionCall?: { name: string; args?: Record<string, unknown> }
  functionResponse?: { name: string; response: Record<string, unknown> }
  inlineData?: { mimeType: string; data: string }
  thoughtSignature?: string
}
export interface Content {
  role?: string
  parts: Part[]
}
export interface GeminiResponse {
  candidates?: { content?: { parts?: Part[] } }[]
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number; thoughtsTokenCount?: number }
}

export const base64 = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64')

export const partsOf = (response: GeminiResponse | undefined): Part[] => response?.candidates?.[0]?.content?.parts ?? []
