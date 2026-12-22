/** The decimal string format (spec/json.md), for validators: `z.string().regex(DECIMAL_PATTERN)`. */
export const DECIMAL_PATTERN = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/
const DECIMAL = DECIMAL_PATTERN

/** A decimal as JSON carries it: a string matching `DECIMAL_PATTERN` (`"149.90"`). Names the intent in types. */
export type DecimalString = string

/**
 * Whether a string is a decimal as the spec writes it (spec/json.md, "Decimal strings"): optional minus, no leading
 * zeros, no plus sign, exponent, separators or whitespace. Decimals travel as strings so no reader rounds them.
 */
export const isDecimalString = (value: string): boolean => DECIMAL.test(value)

/** Compares two decimal strings by value, exactly: `"149.90"` equals `"149.9"`, `"-0"` equals `"0"`. */
export function decimalEquals(a: string, b: string): boolean {
  return canonical(a) === canonical(b)
}

function canonical(value: string): string {
  if (!isDecimalString(value)) throw new TypeError(`Not a decimal string: "${value}"`)

  const negative = value.startsWith('-')
  const [integer = '0', fraction = ''] = (negative ? value.slice(1) : value).split('.')
  const digits = fraction.replace(/0+$/, '')
  const magnitude = digits ? `${integer}.${digits}` : integer

  return negative && magnitude !== '0' ? `-${magnitude}` : magnitude
}
