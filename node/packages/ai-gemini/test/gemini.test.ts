import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { AiError, systemMessage, toolMessage, userMessage } from '@leonardopottmayer/tars-ai'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { GEMINI_VOICES, geminiChat, geminiSpeech, sampleRate, speechPrompt, toGeminiRequest, wav } from '../src/index.js'

// A fake Generative Language API: each test queues answers and reads what the client sent.
type Answer = (res: ServerResponse) => void
let answers: Answer[] = []
let requests: { path: string; key: string | undefined; body: any }[] = []
let base: string
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  requests.push({ path: req.url!, key: req.headers['x-goog-api-key'] as string | undefined, body: body ? JSON.parse(body) : undefined })
  ;(answers.shift() ?? ((r) => r.writeHead(500).end()))(res)
})
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://localhost:${(server.address() as AddressInfo).port}/`
})
afterAll(() => void server.close())
beforeEach(() => {
  answers = []
  requests = []
})

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}): Answer => (res) =>
  res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))
const sse = (...events: unknown[]): Answer => (res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  // Split mid-event, as a real stream may.
  const text = events.map((e) => `data: ${JSON.stringify(e)}\r\n\r\n`).join('')
  res.write(text.slice(0, 7))
  res.end(text.slice(7))
}
const options = { apiKey: 'default-key', baseUrl: base, retryBaseDelayMs: 1 }
const chat = () => geminiChat({ ...options, baseUrl: base })
const speech = () => geminiSpeech({ ...options, baseUrl: base })
const collect = async <T>(iterable: AsyncIterable<T>) => {
  const out: T[] = []
  for await (const item of iterable) out.push(item)
  return out
}

describe('request mapping', () => {
  it('moves system turns to systemInstruction, and sends tools, temperature, reasoning and attachments', () => {
    const wire = toGeminiRequest({
      model: 'm',
      messages: [systemMessage('Be brief.'), userMessage('Transcribe.', { data: new Uint8Array([1, 2, 3]), mimeType: 'audio/ogg' })],
      tools: [{ name: 'create_reminder', description: 'Creates a reminder.', parameters: { type: 'object' } }],
      temperature: 0,
      reasoning: 'low',
    })
    expect(wire).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'Transcribe.' }, { inlineData: { mimeType: 'audio/ogg', data: 'AQID' } }] }],
      tools: [{ functionDeclarations: [{ name: 'create_reminder', description: 'Creates a reminder.', parameters: { type: 'object' } }] }],
      systemInstruction: { parts: [{ text: 'Be brief.' }] },
      generationConfig: { temperature: 0, thinkingConfig: { thinkingLevel: 'low' } },
    })
  })

  it('pairs each tool result with its call, groups parallel results, and keeps the thought signatures', () => {
    const wire = toGeminiRequest({
      model: 'm',
      messages: [
        userMessage('two things'),
        { role: 'assistant', toolCalls: [{ name: 'a', arguments: { x: 1 }, signature: 'sig' }, { name: 'b', arguments: {} }] },
        toolMessage('{"ok":true}'),
        toolMessage('plain text'),
      ],
    }) as { contents: unknown[] }
    expect(wire.contents.slice(1)).toEqual([
      { role: 'model', parts: [{ functionCall: { name: 'a', args: { x: 1 } }, thoughtSignature: 'sig' }, { functionCall: { name: 'b', args: {} } }] },
      {
        role: 'user',
        parts: [{ functionResponse: { name: 'a', response: { result: { ok: true } } } }, { functionResponse: { name: 'b', response: { result: 'plain text' } } }],
      },
    ])
    expect(toGeminiRequest({ model: 'm', messages: [{ role: 'assistant' }] })).toEqual({ contents: [{ role: 'model', parts: [{ text: '' }] }] })
  })
})

describe('geminiChat', () => {
  it('completes with prose or tool calls, the usage, and the key of the request or the default one', async () => {
    answers.push(
      reply({
        candidates: [{ content: { parts: [{ text: 'On it.' }, { functionCall: { name: 'create_reminder', args: { title: 'dentist' } }, thoughtSignature: 's1' }] } }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, cachedContentTokenCount: 2, thoughtsTokenCount: 3 },
      }),
      reply({ candidates: [{ content: { parts: [{ text: 'Hi' }] } }] }),
    )
    const completion = await chat().complete({ model: 'gemini-3-flash', messages: [userMessage('remind me')] })
    expect(completion).toEqual({
      model: 'gemini-3-flash',
      message: { role: 'assistant', content: 'On it.', toolCalls: [{ name: 'create_reminder', arguments: { title: 'dentist' }, signature: 's1' }] },
      toolCalls: [{ name: 'create_reminder', arguments: { title: 'dentist' }, signature: 's1' }],
      usage: { promptTokens: 10, completionTokens: 4, cachedPromptTokens: 2, thinkingTokens: 3 },
    })
    expect(requests[0]).toMatchObject({ path: '/v1beta/models/gemini-3-flash:generateContent', key: 'default-key' })

    const plain = await chat().complete({ model: 'm', messages: [userMessage('hi')], apiKey: 'users-key' })
    expect(plain.toolCalls).toEqual([])
    expect(plain.usage).toEqual({ promptTokens: 0, completionTokens: 0, cachedPromptTokens: 0, thinkingTokens: 0 })
    expect(requests[1]!.key).toBe('users-key')
  })

  it('streams text deltas, then the whole completion', async () => {
    answers.push(
      sse(
        { candidates: [{ content: { parts: [{ text: 'Hel' }] } }] },
        { candidates: [{ content: { parts: [{ text: 'lo' }, { functionCall: { name: 'x', args: {} } }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } },
      ),
    )
    const updates = await collect(chat().stream({ model: 'm', messages: [userMessage('hi')] }))
    expect(requests[0]!.path).toBe('/v1beta/models/m:streamGenerateContent?alt=sse')
    expect(updates.slice(0, 2)).toEqual([{ textDelta: 'Hel' }, { textDelta: 'lo' }])
    expect(updates[2]!.completion).toMatchObject({ message: { content: 'Hello', toolCalls: [{ name: 'x' }] }, usage: { promptTokens: 5, completionTokens: 2 } })
  })

  it('classifies failures: no key and a bad request are permanent, with the server message', async () => {
    const noKey = await geminiChat({ baseUrl: base }).complete({ model: 'm', messages: [] }).catch((e: unknown) => e)
    expect(noKey).toBeInstanceOf(AiError)
    expect(noKey).toMatchObject({ provider: 'gemini', permanent: true, model: 'm' })
    expect(requests).toHaveLength(0)

    answers.push(reply({ error: { message: 'API key not valid.' } }, 400))
    const bad = await chat().complete({ model: 'm', messages: [] }).catch((e: unknown) => e)
    expect(bad).toMatchObject({ permanent: true, status: 400, message: 'Gemini returned 400. API key not valid.' })
    expect(requests).toHaveLength(1)
  })

  it('retries an overloaded model and a rate limit (honouring Retry-After), then gives up as transient', async () => {
    answers.push(reply({}, 503), reply({}, 429, { 'retry-after': '0' }), reply({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }))
    expect((await chat().complete({ model: 'm', messages: [] })).message.content).toBe('ok')
    expect(requests).toHaveLength(3)

    requests = []
    answers.push(reply({}, 503), reply({}, 503), reply({}, 503), reply({ error: { message: 'overloaded' } }, 503))
    expect(await chat().complete({ model: 'm', messages: [] }).catch((e: unknown) => e)).toMatchObject({ permanent: false, status: 503 })
    expect(requests).toHaveLength(4)

    requests = []
    answers.push(reply({}, 503))
    await expect(geminiChat({ ...options, baseUrl: base, maxRetries: 0 }).complete({ model: 'm', messages: [] })).rejects.toMatchObject({ status: 503 })
    expect(requests).toHaveLength(1)
  })

  it('reports an unreachable endpoint as transient', async () => {
    const down = geminiChat({ apiKey: 'k', baseUrl: 'http://127.0.0.1:1/', maxRetries: 1, retryBaseDelayMs: 1 })
    await expect(down.complete({ model: 'm', messages: [] })).rejects.toMatchObject({ permanent: false, message: /Could not reach the Gemini endpoint/ })
  })

  it('refuses bad options when it is built', () => {
    expect(() => geminiChat({ baseUrl: '/local' })).toThrow(/baseUrl/)
    expect(() => geminiChat({ requestTimeoutMs: 0 })).toThrow(/requestTimeoutMs/)
    expect(() => geminiChat({ maxRetries: -1 })).toThrow(/retry/)
  })
})

describe('geminiSpeech', () => {
  const pcm = Buffer.from([1, 0, 2, 0]).toString('base64')

  it('asks for audio in the voice and language, with the style as notes, and wraps raw PCM as WAV', async () => {
    answers.push(reply({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=16000', data: pcm } }] } }] }))
    const audio = await speech().synthesize({ model: 'tts', text: 'Olá', voice: 'Kore', style: 'calm', language: 'pt-BR' })
    expect(requests[0]!.body).toEqual({
      contents: [{ role: 'user', parts: [{ text: "### DIRECTOR'S NOTES\ncalm\n\n#### TRANSCRIPT\nOlá" }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } }, languageCode: 'pt-BR' } },
    })
    expect(audio.mimeType).toBe('audio/wav')
    expect(audio.data).toEqual(wav(new Uint8Array([1, 0, 2, 0]), 16000))
    const header = Buffer.from(audio.data)
    expect([header.toString('ascii', 0, 4), header.readInt32LE(24), header.readInt32LE(40)]).toEqual(['RIFF', 16000, 4])
  })

  it('returns a whole WAV as it came, and streams PCM pieces', async () => {
    const whole = wav(new Uint8Array([9, 9]), 24000)
    answers.push(reply({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: Buffer.from(whole).toString('base64') } }] } }] }))
    expect((await speech().synthesize({ model: 'tts', text: 'x', voice: 'Puck' })).data).toEqual(whole)

    answers.push(
      sse(
        { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;rate=24000', data: pcm } }] } }] },
        { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16', data: pcm } }] } }] },
      ),
    )
    expect(await collect(speech().stream({ model: 'tts', text: 'x', voice: 'Puck' }))).toEqual([
      { pcm: new Uint8Array([1, 0, 2, 0]), sampleRate: 24000 },
      { pcm: new Uint8Array([1, 0, 2, 0]), sampleRate: 24000 },
    ])
  })

  it('fails when no audio comes back', async () => {
    answers.push(reply({ candidates: [] }), sse({ candidates: [] }))
    await expect(speech().synthesize({ model: 'tts', text: 'x', voice: 'Kore' })).rejects.toThrow(/carried no audio/)
    await expect(collect(speech().stream({ model: 'tts', text: 'x', voice: 'Kore' }))).rejects.toThrow(/stream carried no audio/)
  })

  it('has the prebuilt voices, and reads the sample rate', () => {
    expect(GEMINI_VOICES).toHaveLength(30)
    expect(speech().voices).toContainEqual({ name: 'Kore', gender: 'feminine', character: 'firm' })
    expect([sampleRate('audio/L16;codec=pcm;rate=16000'), sampleRate('audio/L16')]).toEqual([16000, 24000])
    expect(speechPrompt({ text: 'hi', style: '  ' })).toBe('hi')
  })
})
