import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { smtpEmailSender } from '../src/index.js'

describe('options', () => {
  it.each([
    [{ host: ' ', from: 'a@b.c' }, /host/],
    [{ host: 'smtp', port: 0, from: 'a@b.c' }, /port/],
    [{ host: 'smtp', from: '' }, /sender/],
  ])('refuses %j', (options, message) => expect(() => smtpEmailSender(options)).toThrow(message))
})

// Runs against a real Mailpit when MAILPIT_URL (its HTTP API) and SMTP_HOST / SMTP_PORT are set (CI starts one).
const api = process.env.MAILPIT_URL
describe.skipIf(!api)('smtp', () => {
  it('delivers plain text and HTML, with the default sender and a message sender', async () => {
    const sender = smtpEmailSender({
      host: process.env.SMTP_HOST ?? 'localhost',
      port: Number(process.env.SMTP_PORT ?? 1025),
      startTls: false,
      from: 'noreply@tars.test',
      fromName: 'Tars',
    })
    const subject = `welcome ${randomUUID()}`

    const result = await sender.send({ to: ['ana@tars.test'], cc: ['bia@tars.test'], subject, body: '<h1>Hi</h1>', html: true })
    await sender.send({ to: ['ana@tars.test'], subject: `${subject} plain`, body: 'Hi', from: 'ops@tars.test', fromName: 'Ops' })
    expect(result.provider).toBe('smtp')
    expect(result.providerMessageId).toMatch(/^250/)

    type Message = { ID: string; Subject: string; HTML: string; Text: string }
    const found = (await (await fetch(`${api}/api/v1/search?query=${encodeURIComponent(`subject:"${subject}"`)}`)).json()) as { messages: Message[] }
    const bySubject = Object.fromEntries(found.messages.map((m) => [m.Subject, m]))
    expect(bySubject[subject]).toMatchObject({ From: { Name: 'Tars', Address: 'noreply@tars.test' }, To: [{ Address: 'ana@tars.test' }], Cc: [{ Address: 'bia@tars.test' }] })
    expect(bySubject[`${subject} plain`]).toMatchObject({ From: { Name: 'Ops', Address: 'ops@tars.test' } })

    const html = (await (await fetch(`${api}/api/v1/message/${bySubject[subject]!.ID}`)).json()) as Message
    expect(html.HTML).toContain('<h1>Hi</h1>')
    const plain = (await (await fetch(`${api}/api/v1/message/${bySubject[`${subject} plain`]!.ID}`)).json()) as Message
    expect(plain.Text.trim()).toBe('Hi')
    expect(plain.HTML).toBe('')
  })
})
