/** The rate in `audio/L16;codec=pcm;rate=24000`; 24 kHz when it is missing. */
export function sampleRate(mimeType: string): number {
  for (const parameter of mimeType.split(';')) {
    const [name, value] = parameter.split('=').map((s) => s.trim())
    if (name === 'rate' && Number.isInteger(Number(value))) return Number(value)
  }
  return 24000
}

export const isWav = (data: Uint8Array) => data.length >= 12 && Buffer.from(data.subarray(0, 4)).toString() === 'RIFF' && Buffer.from(data.subarray(8, 12)).toString() === 'WAVE'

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
