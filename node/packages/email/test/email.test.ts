import { describe, expect, it } from 'vitest'
import { loggingEmailSender } from '../src/index.js'

describe('loggingEmailSender', () => {
  it('logs the message instead of delivering it', async () => {
    const lines: string[] = []
    const result = await loggingEmailSender((line) => lines.push(line)).send({ to: ['ana@example.com'], subject: 'Welcome', body: 'Hi' })
    expect(result.provider).toBe('logging')
    expect(result.providerMessageId).toMatch(/^[0-9a-f]{32}$/)
    expect(lines).toEqual(['[FAKE EMAIL] From: (default sender) | To: ana@example.com | Cc: - | Subject: Welcome\nHi'])
  })

  it('refuses a message with no recipient', async () => {
    await expect(loggingEmailSender(() => {}).send({ to: [' '], subject: 's', body: 'b' })).rejects.toThrow(/recipient/)
  })
})
