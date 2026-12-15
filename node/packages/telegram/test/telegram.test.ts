import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  callbackButton,
  escapeHtml,
  escapeMarkdownV2,
  isPermanentTelegramError,
  isValidSecretToken,
  linkButton,
  parseCommand,
  parseUpdate,
  telegramBots,
  telegramClient,
  TelegramError,
} from '../src/index.js'

const TOKEN = '123456:secret-token'

// A fake Bot API: each test sets the answer and reads what the client sent.
let answer: (path: string) => { status?: number; body: unknown } = () => ({ body: { ok: true, result: true } })
let last: { path: string; contentType: string; body: string }
let base: string
const server = createServer(async (req: IncomingMessage, res) => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  last = { path: req.url!, contentType: req.headers['content-type'] ?? '', body: Buffer.concat(chunks).toString() }
  const { status = 200, body } = answer(req.url!)
  if (typeof body === 'string' || body instanceof Uint8Array) res.writeHead(status).end(body)
  else res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
})
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://localhost:${(server.address() as AddressInfo).port}`
})
afterAll(() => void server.close())

const bot = () => telegramClient({ token: TOKEN, apiBaseUrl: base })
const sentJson = () => JSON.parse(last.body)
const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => undefined, (e: unknown) => e)
  expect(error).toBeInstanceOf(TelegramError)
  expect((error as Error).message).not.toContain(TOKEN)
  return error as TelegramError
}

describe('client', () => {
  it('sends a message: snake_case on the wire, nothing for options left off, and the message id back', async () => {
    answer = () => ({ body: { ok: true, result: { message_id: 42, date: 1_700_000_000, chat: { id: 7, type: 'private' } } } })
    const result = await bot().sendMessage({
      chatId: 7,
      text: 'Pick one',
      parseMode: 'MarkdownV2',
      replyToMessageId: 3,
      keyboard: [[callbackButton('Yes', 'y'), callbackButton('No', 'n')], [linkButton('Docs', 'https://example.com/')]],
    })
    expect(result).toEqual({ chatId: 7, messageId: 42, sentAt: new Date(1_700_000_000_000) })
    expect(last.path).toBe(`/bot${TOKEN}/sendMessage`)
    expect(sentJson()).toEqual({
      chat_id: 7,
      text: 'Pick one',
      parse_mode: 'MarkdownV2',
      reply_parameters: { message_id: 3 },
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Yes', callback_data: 'y' },
            { text: 'No', callback_data: 'n' },
          ],
          [{ text: 'Docs', url: 'https://example.com/' }],
        ],
      },
    })

    await bot().sendMessage({ chatId: '@news', text: 'Hi', disableNotification: true, disableLinkPreview: true })
    expect(sentJson()).toEqual({ chat_id: '@news', text: 'Hi', disable_notification: true, link_preview_options: { is_disabled: true } })
  })

  it('uploads a voice note as multipart with its duration rounded up', async () => {
    answer = () => ({ body: { ok: true, result: { message_id: 9, date: 1_700_000_000, chat: { id: 7, type: 'private' } } } })
    await bot().sendVoice({ chatId: 7, audio: new Uint8Array([1, 2, 3]), durationSeconds: 2.2, caption: 'note' })
    expect(last.path).toBe(`/bot${TOKEN}/sendVoice`)
    expect(last.contentType).toMatch(/^multipart\/form-data/)
    expect(last.body).toMatch(/name="voice"; filename="voice.ogg"\r\nContent-Type: audio\/ogg/)
    expect(last.body).toMatch(/name="duration"\r\n\r\n3\r\n/)
    expect(last.body).toMatch(/name="caption"\r\n\r\nnote\r\n/)
  })

  it('classifies failures: a blocked bot is permanent, a rate limit says when to retry, a 500 and a non-API body are transient', async () => {
    answer = () => ({ status: 403, body: { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' } })
    expect(await failure(bot().sendMessage({ chatId: 7, text: 'x' }))).toMatchObject({ method: 'sendMessage', permanent: true, errorCode: 403 })

    answer = () => ({ status: 429, body: { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 12 } } })
    expect(await failure(bot().sendMessage({ chatId: 7, text: 'x' }))).toMatchObject({ permanent: false, errorCode: 429, retryAfterSeconds: 12 })

    answer = () => ({ status: 502, body: { ok: false, error_code: 502, description: 'Bad Gateway' } })
    expect(await failure(bot().sendMessage({ chatId: 7, text: 'x' }))).toMatchObject({ permanent: false })

    answer = () => ({ status: 502, body: '<html>nginx</html>' })
    expect(await failure(bot().sendMessage({ chatId: 7, text: 'x' }))).toMatchObject({ permanent: false, errorCode: 502 })
  })

  it('reports an unreachable API as transient, without the token', async () => {
    const down = telegramClient({ token: TOKEN, apiBaseUrl: 'http://127.0.0.1:1' })
    expect(await failure(down.sendMessage({ chatId: 7, text: 'x' }))).toMatchObject({ permanent: false })
  })

  it('long-polls with the offset and the timeout in seconds, and maps what comes back', async () => {
    answer = () => ({
      body: {
        ok: true,
        result: [
          { update_id: 10, message: { message_id: 1, date: 1_700_000_000, chat: { id: 7, type: 'private' }, from: { id: 7, is_bot: false, first_name: 'Ana', username: 'ana' }, text: '/start' } },
          { update_id: 11, callback_query: { id: 'cb', from: { id: 7 }, data: 'y', message: { message_id: 1, chat: { id: 7, type: 'private' } } } },
          { update_id: 12, edited_message: {} },
        ],
      },
    })
    const updates = await bot().getUpdates(10, 25)
    expect(sentJson()).toEqual({ offset: 10, timeout: 25 })
    expect(updates).toEqual([
      {
        updateId: 10,
        message: { messageId: 1, chat: { id: 7, type: 'private' }, from: { id: 7, isBot: false, firstName: 'Ana', username: 'ana' }, sentAt: new Date(1_700_000_000_000), text: '/start' },
      },
      { updateId: 11, callbackQuery: { id: 'cb', from: { id: 7, isBot: false }, data: 'y', chat: { id: 7, type: 'private' }, messageId: 1 } },
      { updateId: 12 },
    ])
    await expect(bot().getUpdates(0, -1)).rejects.toThrow(RangeError)
  })

  it('answers a callback, sets and deletes the webhook', async () => {
    answer = () => ({ body: { ok: true, result: true } })
    await bot().answerCallbackQuery('cb', 'Done')
    expect([last.path, sentJson()]).toEqual([`/bot${TOKEN}/answerCallbackQuery`, { callback_query_id: 'cb', text: 'Done' }])
    await bot().setWebhook('https://app.example.com/telegram', 's3cr3t')
    expect([last.path, sentJson()]).toEqual([`/bot${TOKEN}/setWebhook`, { url: 'https://app.example.com/telegram', secret_token: 's3cr3t' }])
    await bot().deleteWebhook()
    expect(last.path).toBe(`/bot${TOKEN}/deleteWebhook`)
  })

  it('downloads a file, and a missing file path is permanent', async () => {
    answer = (path) => (path.startsWith('/file/') ? { body: new Uint8Array([4, 5, 6]) } : { body: { ok: true, result: { file_id: 'f', file_path: 'voice/file_1.oga' } } })
    expect(await bot().downloadFile('f')).toEqual(new Uint8Array([4, 5, 6]))
    expect(last.path).toBe(`/file/bot${TOKEN}/voice/file_1.oga`)

    answer = () => ({ body: { ok: true, result: { file_id: 'f' } } })
    expect(await failure(bot().downloadFile('f'))).toMatchObject({ method: 'getFile', permanent: true })
  })

  it('refuses bad options at startup, and resolves bots by name', () => {
    expect(() => telegramClient({ token: ' ' })).toThrow(/token/)
    expect(() => telegramClient({ token: TOKEN, apiBaseUrl: '/local' })).toThrow(/apiBaseUrl/)
    expect(() => telegramClient({ token: TOKEN, requestTimeoutMs: 0 })).toThrow(/requestTimeoutMs/)
    const bots = telegramBots({ default: { token: TOKEN }, Assistant: { token: '2:other' } })
    expect(bots.get()).toBeDefined()
    expect(bots.get('assistant')).not.toBe(bots.get())
    expect(() => bots.get('notifications')).toThrow(TelegramError)
  })
})

describe('parseUpdate', () => {
  const message = (fields: object) => parseUpdate({ update_id: 1, message: { message_id: 5, date: 0, chat: { id: -100, type: 'supergroup' }, ...fields } }).message!

  it('takes a caption as the text, the reply target and the album', () => {
    expect(message({ caption: 'look', reply_to_message: { message_id: 4 }, media_group_id: 'album' })).toMatchObject({
      text: 'look',
      replyToMessageId: 4,
      mediaGroupId: 'album',
    })
  })

  it('maps a voice note, and picks the largest photo', () => {
    expect(message({ voice: { file_id: 'v', mime_type: 'audio/ogg', duration: 3, file_size: 100 } }).media).toEqual({
      kind: 'voice',
      fileId: 'v',
      mimeType: 'audio/ogg',
      durationSeconds: 3,
      fileSizeBytes: 100,
    })
    expect(message({ photo: [{ file_id: 'small' }, { file_id: 'big' }] }).media).toEqual({ kind: 'photo', fileId: 'big' })
    expect(message({ video_note: { file_id: 'n' } }).media).toEqual({ kind: 'video-note', fileId: 'n' })
    expect(message({ text: 'hi' }).media).toBeUndefined()
  })
})

describe('helpers', () => {
  it.each([...'_*[]()~`>#+-=|{}.!\\'])('escapes %s for MarkdownV2', (c) => expect(escapeMarkdownV2(c)).toBe(`\\${c}`))

  it('escapes text', () => {
    expect(escapeMarkdownV2('Regar as plantas (09:00) - urgente!')).toBe('Regar as plantas \\(09:00\\) \\- urgente\\!')
    expect(escapeMarkdownV2('Bom dia, Leonardo 123 çãé')).toBe('Bom dia, Leonardo 123 çãé')
    expect(escapeMarkdownV2(undefined)).toBe('')
    expect(escapeHtml('<b>a & b</b>')).toBe('&lt;b&gt;a &amp; b&lt;/b&gt;')
    expect(escapeHtml('&lt;')).toBe('&amp;lt;')
  })

  it.each([
    ['/status', { command: 'status' }],
    ['/start abc123', { command: 'start', argument: 'abc123' }],
    ['/start@tars_bot abc123', { command: 'start', argument: 'abc123' }],
    ['/START AbC', { command: 'start', argument: 'AbC' }],
    ['/echo  two words ', { command: 'echo', argument: 'two words' }],
  ])('parses %j', (text, expected) => expect(parseCommand(text)).toEqual(expected))

  it.each([null, '', '   ', 'hello', 'not /a command', '/', '/@bot'])('is not a command: %j', (text) => expect(parseCommand(text)).toBeUndefined())

  it('checks the webhook secret, and fails closed', () => {
    expect(isValidSecretToken('s3cr3t', 's3cr3t')).toBe(true)
    for (const [header, secret] of [['s3cr3t', 'other'], ['s3cr3t', 's3cr3'], ['s3cr3t', 's3cr3tt'], [null, 's3cr3t'], ['', 's3cr3t'], ['s3cr3t', null]])
      expect(isValidSecretToken(header, secret)).toBe(false)
  })

  it('limits callback data to 64 UTF-8 bytes', () => {
    expect(() => callbackButton('ok', 'a'.repeat(64))).not.toThrow()
    expect(() => callbackButton('ok', 'ç'.repeat(33))).toThrow(/66 UTF-8 bytes/)
    expect(() => callbackButton(' ', 'a')).toThrow(/label/)
  })

  it('classifies error codes', () => {
    expect([400, 401, 403, 404, 409].map(isPermanentTelegramError)).toEqual([true, true, true, true, true])
    expect([429, 500, 502, undefined].map(isPermanentTelegramError)).toEqual([false, false, false, false])
  })
})
