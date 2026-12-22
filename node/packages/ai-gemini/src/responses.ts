import { AiError } from '@leonardopottmayer/tars-ai'
import { GEMINI } from './options.js'

/** The response's JSON, or a transient `AiError` when it isn't JSON. */
export async function json<T>(response: Response, model: string): Promise<T> {
  try {
    return (await response.json()) as T
  } catch (error) {
    throw new AiError(GEMINI, 'The Gemini response was not valid JSON.', { permanent: false, model, cause: error })
  }
}

/** The JSON of each server-sent event. */
export async function* events<T>(response: Response, model: string): AsyncGenerator<T> {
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
