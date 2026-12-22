/** A Token, kept apart from a String so it is written back without quotes. */
export class Token {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value
  }
}

/** A bare item of RFC 8941, without decimals. */
export type BareItem = Uint8Array | string | number | Token | boolean
export type Parameters = [string, BareItem][]

/** An Inner List: its items, each written back as it was (`"@query-param";name="id"`), and its parameters. */
export interface InnerList {
  items: string[]
  parameters: Parameters
}

/**
 * The part of RFC 8941 (Structured Field Values) that `signature-input`, `signature` and `content-digest` use: a
 * Dictionary whose members are an Inner List or an Item, with parameters. Throws on bad input.
 */
export function readDictionary(input: string): Map<string, InnerList | BareItem> {
  let i = 0
  const fail = (why: string): never => {
    throw new SyntaxError(`${why} at ${i}.`)
  }

  const peek = () => (i < input.length ? input[i]! : fail('Unexpected end of the field'))
  const consume = (c: string) => (input[i] === c ? (i++, true) : false)
  const expect = (c: string) => consume(c) || fail(`Expected '${c}'`)
  const skipSpaces = () => {
    while (input[i] === ' ') i++
  }

  const skipWhitespace = () => {
    while (input[i] === ' ' || input[i] === '\t') i++
  }

  const key = () => {
    const start = i
    if (!/[a-z*]/.test(input[i] ?? '')) fail('A key starts with a lowercase letter or *')
    while (i < input.length && /[a-z0-9_\-.*]/.test(input[i]!)) i++
    return input.slice(start, i)
  }

  const bareItem = (): BareItem => {
    const c = peek()
    if (c === '-' || /\d/.test(c)) {
      const m = /^-?(\d+)/.exec(input.slice(i))!
      if (input[i + m[0].length] === '.') fail('Decimals are not supported')
      if (m[1]!.length > 15) fail('An integer has 1 to 15 digits')
      i += m[0].length
      return Number(m[0])
    }

    if (c === '"') {
      i++

      let s = ''
      for (;;) {
        if (i >= input.length) fail('Unterminated string')

        let ch = input[i++]!
        if (ch === '"') return s

        if (ch === '\\') {
          if (input[i] !== '"' && input[i] !== '\\') fail('Only \\" and \\\\ are escapes')
          ch = input[i++]!
        } else if (ch < ' ' || ch > '~') fail('A string is printable ASCII')

        s += ch
      }
    }

    if (c === ':') {
      i++
      const end = input.indexOf(':', i)
      if (end < 0) fail('Unterminated byte sequence')

      const b64 = input.slice(i, end)
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) fail('Bad base64')

      i = end + 1

      return new Uint8Array(Buffer.from(b64, 'base64'))
    }

    if (c === '?') {
      i++
      const b = input[i++]
      return b === '1' ? true : b === '0' ? false : fail('A boolean is ?1 or ?0')
    }

    if (/[A-Za-z*]/.test(c)) {
      const start = i
      while (i < input.length && /[A-Za-z0-9!#$%&'*+\-.^_`|~:/]/.test(input[i]!)) i++
      return new Token(input.slice(start, i))
    }

    return fail(`Unexpected '${c}'`)
  }

  const parameters = (): Parameters => {
    const list: Parameters = []
    while (consume(';')) {
      skipSpaces()
      const k = key()
      list.push([k, consume('=') ? bareItem() : true])
    }

    return list
  }

  const innerList = (): InnerList => {
    expect('(')

    const items: string[] = []
    for (;;) {
      skipSpaces()
      if (consume(')')) break
      const item = bareItem()
      items.push(write(item) + parameters().map(([k, v]) => writeParameter(k, v)).join(''))
      if (peek() !== ' ' && peek() !== ')') fail('Inner list items are separated by spaces')
    }

    return { items, parameters: parameters() }
  }

  const members = new Map<string, InnerList | BareItem>()

  skipSpaces()

  while (i < input.length) {
    const k = key()
    let value: InnerList | BareItem

    if (consume('=')) {
      if (peek() === '(') value = innerList()
      else {
        value = bareItem()
        parameters()
      }
    } else {
      value = true
      parameters()
    }

    members.set(k, value)
    skipWhitespace()
    if (i >= input.length) break

    expect(',')
    skipWhitespace()
    if (i >= input.length) fail("A dictionary can't end with a comma")
  }

  return members
}

export const isInnerList = (v: unknown): v is InnerList =>
  typeof v === 'object' && v !== null && 'items' in v && 'parameters' in v

const write = (item: BareItem): string =>
  typeof item === 'string'
    ? `"${item.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    : typeof item === 'boolean'
      ? item ? '?1' : '?0'
      : item instanceof Uint8Array
        ? `:${Buffer.from(item).toString('base64')}:`
        : String(item)

const writeParameter = (k: string, v: BareItem) => (v === true ? `;${k}` : `;${k}=${write(v)}`)
