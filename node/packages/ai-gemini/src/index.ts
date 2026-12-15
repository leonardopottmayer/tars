import {
  AiError,
  type ChatClient,
  type ChatCompletion,
  type ChatMessage,
  type ChatRequest,
  type SpeechClient,
  type SpeechRequest,
  type SpeechVoice,
  type ToolCall,
} from '@leonardopottmayer/tars-ai'

/** The name both clients register under with `aiProviders`. */
export const GEMINI = 'gemini'

export interface GeminiOptions {
  /** Used when a request carries no `apiKey`; leave it out when every user brings their own. */
  apiKey?: string
  /** Default `https://generativelanguage.googleapis.com/`. */
  baseUrl?: string
  /** Until the response starts. Default 100 seconds. */
  requestTimeoutMs?: number
  /** Retries of a transient failure (429, 5xx, network), with exponential backoff and jitter, honouring `Retry-After`. Default 3; 0 turns them off. */
  maxRetries?: number
  /** The first backoff. Default 1 second. */
  retryBaseDelayMs?: number
}

// ---- Transport ----------------------------------------------------------------------------------------------------

/** Bad request, key, permission, model, method, size or content: retrying the same call can't fix them. */
const PERMANENT = new Set([400, 401, 403, 404, 405, 413, 422])
const RETRIED = (status: number) => status === 408 || status === 429 || status >= 500

function transport(options: GeminiOptions) {
  const { apiKey: defaultKey, baseUrl = 'https://generativelanguage.googleapis.com/', requestTimeoutMs = 100_000, maxRetries = 3, retryBaseDelayMs = 1000 } = options
  if (!/^https?:\/\//.test(baseUrl)) throw new TypeError('The Gemini baseUrl must be an http or https URL.')
  if (!(requestTimeoutMs > 0)) throw new TypeError('The Gemini requestTimeoutMs must be positive.')
  if (!(maxRetries >= 0) || !(retryBaseDelayMs >= 0)) throw new TypeError('The Gemini retry settings must not be negative.')
  const base = baseUrl.replace(/\/+$/, '')

  const wait = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms)
      signal?.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), { once: true })
    })
  const backoff = (attempt: number, retryAfter: string | null) => {
    const seconds = Number(retryAfter)
    if (retryAfter && Number.isFinite(seconds)) return seconds * 1000
    const date = retryAfter ? Date.parse(retryAfter) : NaN
    if (Number.isFinite(date)) return Math.max(0, date - Date.now())
    return retryBaseDelayMs * 2 ** attempt * (0.5 + Math.random() / 2)
  }

  /** Posts to `models/{model}:{method}` and returns the successful response; every failure is a classified `AiError`. */
  return async function send(model: string, method: string, body: unknown, apiKey?: string, signal?: AbortSignal): Promise<Response> {
    const key = apiKey || defaultKey
    if (!key?.trim()) throw new AiError(GEMINI, 'No Gemini API key: set apiKey on the request or on the provider.', { permanent: true, model })
    for (let attempt = 0; ; attempt++) {
      // The deadline covers the wait for the response to start, not a stream still being read.
      const timeout = new AbortController()
      const timer = setTimeout(() => timeout.abort(new DOMException('The Gemini request timed out.', 'TimeoutError')), requestTimeoutMs)
      let response: Response
      try {
        response = await fetch(`${base}/v1beta/models/${model}:${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
        })
      } catch (error) {
        if (signal?.aborted) throw error
        if (attempt < maxRetries) {
          await wait(backoff(attempt, null), signal)
          continue
        }
        const reason = error instanceof Error ? error.message : String(error)
        throw new AiError(GEMINI, `Could not reach the Gemini endpoint: ${reason}`, { permanent: false, model, cause: error })
      } finally {
        clearTimeout(timer)
      }
      if (response.ok) return response
      const text = await response.text()
      if (RETRIED(response.status) && attempt < maxRetries) {
        await wait(backoff(attempt, response.headers.get('retry-after')), signal)
        continue
      }
      let detail = ''
      try {
        const message = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message
        if (typeof message === 'string') detail = ` ${message}`
      } catch {
        // Not a JSON error envelope: the status alone will have to do.
      }
      throw new AiError(GEMINI, `Gemini returned ${response.status}.${detail}`, { permanent: PERMANENT.has(response.status), model, status: response.status })
    }
  }
}

async function json<T>(response: Response, model: string): Promise<T> {
  try {
    return (await response.json()) as T
  } catch (error) {
    throw new AiError(GEMINI, 'The Gemini response was not valid JSON.', { permanent: false, model, cause: error })
  }
}

/** The JSON of each server-sent event. */
async function* events<T>(response: Response, model: string): AsyncGenerator<T> {
  let buffer = ''
  const decoder = new TextDecoder()
  const lines = function* (final: boolean) {
    const parts = buffer.split(/\r?\n/)
    buffer = final ? '' : parts.pop()!
    yield* parts
  }
  const parse = (line: string): T | undefined => {
    if (!line.startsWith('data:')) return undefined
    try {
      return JSON.parse(line.slice(5).trim()) as T
    } catch (error) {
      throw new AiError(GEMINI, 'A Gemini stream event was not valid JSON.', { permanent: false, model, cause: error })
    }
  }
  for await (const chunk of response.body!) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true })
    for (const line of lines(false)) {
      const event = parse(line)
      if (event !== undefined) yield event
    }
  }
  buffer += decoder.decode()
  for (const line of lines(true)) {
    const event = parse(line)
    if (event !== undefined) yield event
  }
}

// ---- Wire ---------------------------------------------------------------------------------------------------------

interface Part {
  text?: string
  functionCall?: { name: string; args?: Record<string, unknown> }
  functionResponse?: { name: string; response: Record<string, unknown> }
  inlineData?: { mimeType: string; data: string }
  thoughtSignature?: string
}
interface Content {
  role?: string
  parts: Part[]
}
interface GeminiResponse {
  candidates?: { content?: { parts?: Part[] } }[]
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number; thoughtsTokenCount?: number }
}

const base64 = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64')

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

function toCompletion(model: string, parts: Part[], usage: GeminiResponse['usageMetadata']): ChatCompletion {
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

const partsOf = (response: GeminiResponse | undefined): Part[] => response?.candidates?.[0]?.content?.parts ?? []

// ---- Chat ---------------------------------------------------------------------------------------------------------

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

// ---- Speech -------------------------------------------------------------------------------------------------------

/** Gemini's prebuilt voices; each speaks every supported language. */
export const GEMINI_VOICES: readonly SpeechVoice[] = (
  [
    ['Kore', 'feminine', 'firm'], ['Aoede', 'feminine', 'breezy'], ['Leda', 'feminine', 'youthful'], ['Zephyr', 'feminine', 'bright'],
    ['Callirrhoe', 'feminine', 'easy-going'], ['Autonoe', 'feminine', 'bright'], ['Despina', 'feminine', 'smooth'], ['Erinome', 'feminine', 'clear'],
    ['Laomedeia', 'feminine', 'upbeat'], ['Achernar', 'feminine', 'soft'], ['Gacrux', 'feminine', 'mature'], ['Pulcherrima', 'feminine', 'forward'],
    ['Vindemiatrix', 'feminine', 'gentle'], ['Sulafat', 'feminine', 'warm'],
    ['Charon', 'masculine', 'informative'], ['Puck', 'masculine', 'upbeat'], ['Fenrir', 'masculine', 'excitable'], ['Orus', 'masculine', 'firm'],
    ['Enceladus', 'masculine', 'breathy'], ['Iapetus', 'masculine', 'clear'], ['Umbriel', 'masculine', 'easy-going'], ['Algieba', 'masculine', 'smooth'],
    ['Algenib', 'masculine', 'gravelly'], ['Rasalgethi', 'masculine', 'informative'], ['Alnilam', 'masculine', 'firm'], ['Schedar', 'masculine', 'even'],
    ['Achird', 'masculine', 'friendly'], ['Zubenelgenubi', 'masculine', 'casual'], ['Sadachbia', 'masculine', 'lively'], ['Sadaltager', 'masculine', 'knowledgeable'],
  ] as const
).map(([name, gender, character]) => ({ name, gender, character }))

/** The style as director's notes above the text: a plain instruction in front was sometimes read aloud, this layout was not. */
export const speechPrompt = (request: Pick<SpeechRequest, 'text' | 'style'>): string =>
  request.style?.trim() ? `### DIRECTOR'S NOTES\n${request.style.trim()}\n\n#### TRANSCRIPT\n${request.text}` : request.text

/** The rate in `audio/L16;codec=pcm;rate=24000`; 24 kHz when it is missing. */
export function sampleRate(mimeType: string): number {
  for (const parameter of mimeType.split(';')) {
    const [name, value] = parameter.split('=').map((s) => s.trim())
    if (name === 'rate' && Number.isInteger(Number(value))) return Number(value)
  }
  return 24000
}

const isWav = (data: Uint8Array) => data.length >= 12 && Buffer.from(data.subarray(0, 4)).toString() === 'RIFF' && Buffer.from(data.subarray(8, 12)).toString() === 'WAVE'

/** 16-bit mono little-endian PCM in a WAV (RIFF) header. */
export function wav(pcm: Uint8Array, rate: number): Uint8Array {
  const out = Buffer.alloc(44 + pcm.length)
  out.write('RIFF', 0)
  out.writeInt32LE(36 + pcm.length, 4)
  out.write('WAVEfmt ', 8)
  out.writeInt32LE(16, 16) // fmt chunk size
  out.writeInt16LE(1, 20) // PCM
  out.writeInt16LE(1, 22) // mono
  out.writeInt32LE(rate, 24)
  out.writeInt32LE(rate * 2, 28) // byte rate
  out.writeInt16LE(2, 32) // block align
  out.writeInt16LE(16, 34) // bits per sample
  out.write('data', 36)
  out.writeInt32LE(pcm.length, 40)
  out.set(pcm, 44)
  return new Uint8Array(out.buffer, out.byteOffset, out.length)
}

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
