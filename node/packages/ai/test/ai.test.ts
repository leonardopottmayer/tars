import { describe, expect, it } from 'vitest'
import { AiError, aiProviders, userMessage } from '../src/index.js'

describe('ai', () => {
  it('resolves a provider by name, and an unknown one is permanent', () => {
    const providers = aiProviders({ gemini: 'g' })
    expect(providers.get('gemini')).toBe('g')
    expect(() => providers.get('openai')).toThrow(AiError)
    expect(() => providers.get('toString')).toThrow(/No AI provider is registered under 'toString'/)
    try {
      providers.get('openai')
    } catch (error) {
      expect(error).toMatchObject({ provider: 'openai', permanent: true })
    }
  })

  it('adds attachments to a user message only when there are some', () => {
    expect(userMessage('hi')).toEqual({ role: 'user', content: 'hi' })
    const audio = { data: new Uint8Array([1]), mimeType: 'audio/ogg' }
    expect(userMessage('transcribe', audio)).toEqual({ role: 'user', content: 'transcribe', attachments: [audio] })
  })
})
