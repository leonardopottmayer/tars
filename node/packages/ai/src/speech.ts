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
