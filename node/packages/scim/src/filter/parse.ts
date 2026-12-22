import { same } from '../attributes.js'
import type { ScimFilter } from '../models.js'
import { COMPARISONS, invalid, tokenize, type Token } from './tokenize.js'

/** The filter's tree; a 400 `invalidFilter` when it doesn't parse. */
export function parseFilter(filter: string): ScimFilter {
  const tokens = tokenize(filter)
  let at = 0
  const peek = () => (at < tokens.length ? tokens[at]!.text : 'end')
  const isWord = (word: string) => at < tokens.length && !tokens[at]!.quoted && same(tokens[at]!.text, word)
  const next = () => (at < tokens.length ? tokens[at++]! : (() => { throw invalid('The filter ends too early.') })())
  const expect = (text: string) => {
    if (!isWord(text)) throw invalid(`Expected '${text}', found '${peek()}'.`)
    at++
  }

  const or = (): ScimFilter => {
    let left = and()
    while (isWord('or')) {
      at++
      left = { op: 'or', left, right: and() }
    }

    return left
  }

  const and = (): ScimFilter => {
    let left = unary()
    while (isWord('and')) {
      at++
      left = { op: 'and', left, right: unary() }
    }

    return left
  }

  const unary = (): ScimFilter => {
    if (isWord('not')) {
      at++
      expect('(')
      const inner = or()
      expect(')')
      return { op: 'not', filter: inner }
    }

    if (isWord('(')) {
      at++
      const inner = or()
      expect(')')
      return inner
    }

    const path = next()
    if (path.quoted || '()[]'.includes(path.text)) throw invalid(`Expected an attribute, found '${path.text}'.`)

    if (isWord('[')) {
      at++
      const inner = or()
      expect(']')
      return { op: 'valuePath', path: path.text, filter: inner }
    }

    const op = next()
    const name = op.text.toLowerCase()
    if (!op.quoted && name === 'pr') return { op: 'pr', path: path.text }
    if (op.quoted || !COMPARISONS.has(name)) throw invalid(`'${op.text}' is not an operator.`)

    return { op: name as 'eq', path: path.text, value: value(next()) }
  }

  const tree = or()

  if (at < tokens.length) throw invalid(`Unexpected '${peek()}'.`)

  return tree
}

function value(token: Token) {
  if (token.quoted) return token.text

  const word = token.text.toLowerCase()
  if (word === 'true') return true
  if (word === 'false') return false
  if (word === 'null') return null

  const number = Number(token.text)
  if (token.text.trim() && Number.isFinite(number)) return number

  throw invalid(`'${token.text}' is not a value: a string needs quotes.`)
}
