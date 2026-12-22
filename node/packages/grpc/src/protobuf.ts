// Protobuf, just the wire format the gRPC error details need: fields in number order, proto3 defaults omitted.
const utf8 = new TextEncoder()
const varint = (n: number): number[] => {
  const out: number[] = []
  for (let v = n >>> 0; ; v >>>= 7) {
    if (v < 0x80) return out.push(v), out
    out.push((v & 0x7f) | 0x80)
  }
}

/** A length-delimited field; empty values are omitted, as proto3 does. */
export const field = (number: number, value: string | Uint8Array): number[] => {
  const bytes = typeof value === 'string' ? utf8.encode(value) : value
  return bytes.length ? [...varint((number << 3) | 2), ...varint(bytes.length), ...bytes] : []
}

/** A `google.protobuf.Any`. */
export const any = (typeUrl: string, value: number[]) => [...field(1, typeUrl), ...field(2, Uint8Array.from(value))]

/** A varint field. */
export const varintField = (number: number, value: number): number[] => [...varint(number << 3), ...varint(value)]

/** The fields of a message: number and value (a number for varints, bytes for length-delimited). */
export function* fields(bytes: Uint8Array): Generator<[number, number | Uint8Array]> {
  let at = 0
  const readVarint = () => {
    let value = 0
    for (let shift = 0; ; shift += 7) {
      const b = bytes[at++]
      if (b === undefined) throw new Error('Truncated protobuf.')
      value += (b & 0x7f) * 2 ** shift
      if (b < 0x80) return value
    }
  }

  while (at < bytes.length) {
    const key = readVarint()
    const wire = key & 7

    if (wire === 0) yield [Math.floor(key / 8), readVarint()]
    else if (wire === 2) {
      const length = readVarint()
      yield [Math.floor(key / 8), bytes.subarray(at, (at += length))]
    } else if (wire === 1) at += 8
    else if (wire === 5) at += 4
    else throw new Error(`Unsupported protobuf wire type ${wire}.`)
  }
}

const text = new TextDecoder()

/** A string. */
export const decode = (bytes: Uint8Array): string => text.decode(bytes)

/** The string fields of a message, by number. */
export const strings = (bytes: Uint8Array) => {
  const out: Record<number, string> = {}
  for (const [n, v] of fields(bytes)) if (v instanceof Uint8Array) out[n] = text.decode(v)
  return out
}
