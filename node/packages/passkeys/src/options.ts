/** The relying party (spec/passkeys.md). Checked when the service is created. */
export interface PasskeysOptions {
  /** The domain the passkeys belong to (`localhost`, `example.com`). A passkey works only there. */
  rpId: string
  /** The name the device shows. */
  rpName: string
  /** Full origins accepted in responses (`https://example.com`, `http://localhost:5173`). */
  origins: string[]
  /** How long an open ceremony waits for the browser's response, in seconds. Default 300. */
  ceremonyLifetime?: number
  /** The timeout sent to the browser, in seconds. Default 60. */
  timeout?: number
}

/** Refuses bad options at once, so a misconfiguration stops the app at startup. */
export function assertPasskeysOptions(options: PasskeysOptions): void {
  if (!options.rpId?.trim()) throw new TypeError('Passkeys need an rpId.')
  if (!options.rpName?.trim()) throw new TypeError('Passkeys need an rpName.')
  if (!options.origins?.length) throw new TypeError('Passkeys need at least one origin.')

  for (const origin of options.origins) {
    if (!URL.canParse(origin) || !['http:', 'https:'].includes(new URL(origin).protocol))
      throw new TypeError(`The passkey origin '${origin}' is not an absolute http(s) URL.`)
  }

  if ((options.ceremonyLifetime ?? 300) <= 0 || (options.timeout ?? 60) <= 0)
    throw new TypeError('The passkey ceremony lifetime and timeout must be positive.')
}
