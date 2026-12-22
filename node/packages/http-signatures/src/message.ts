/**
 * The parts of an HTTP message a signature can cover: a request has a method and a target URI, a response has a
 * status; both have header fields, in the order they were sent. Names are compared without case.
 */
export interface HttpSignatureMessage {
  method?: string
  /** The request's full target URI, as sent (not normalized, so `@query` keeps its encoding). */
  targetUri?: string
  status?: number
  headers: [name: string, value: string][]
}

/**
 * One signature's input (RFC 9421, section 4.1): its label, the covered components in order, each written as it is in
 * `signature-input` (`"@method"`, `"@query-param";name="id"`, `"content-type"`), and the parameters in order.
 */
export interface HttpSignatureInput {
  label: string
  components: string[]
  parameters: [name: string, value: number | string][]
}

/** A signature made over a message: the header values to send and the signed base. */
export interface HttpMessageSignature {
  /** `label=(...);created=...` */
  signatureInput: string
  /** `label=:base64:` */
  signature: string
  signatureBase: string
}

/** A signature base can't be built: a component is missing, repeated or not supported. */
export class HttpSignatureError extends Error {
  override name = 'HttpSignatureError'
}

/** A parameter of the input, by name. */
export const param = (input: HttpSignatureInput, name: string) => input.parameters.find(([k]) => k === name)?.[1]

/** A header field's value, its repeated lines joined with `, `; `name` is lowercase. */
export const field = (message: HttpSignatureMessage, name: string) => {
  const values = message.headers.filter(([k]) => k.toLowerCase() === name).map(([, v]) => v)
  return values.length ? values.join(', ') : undefined
}
