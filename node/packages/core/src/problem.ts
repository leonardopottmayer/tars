import { STATUS_CODES } from 'node:http'

/** The content type of a Problem Details body (RFC 9457). */
export const PROBLEM_CONTENT_TYPE = 'application/problem+json'

/** One field that failed validation: a JSON Pointer to it in the request body, as a URI fragment (`#/items/0/quantity`). */
export interface ProblemFieldError {
  pointer: string
  detail: string
  code?: string
}

/** An error body (spec/http-responses.md): RFC 9457 members plus the Tars extensions `code`, `errors` and `traceId`. */
export interface HttpProblem {
  type: string
  title: string
  status: number
  detail?: string
  instance?: string
  code: string
  errors?: ProblemFieldError[]
  traceId?: string
}

export interface ProblemInit {
  status: number
  code: string
  detail?: string
  title?: string
  type?: string
  instance?: string
  errors?: ProblemFieldError[]
  traceId?: string
}

/** Builds a Problem Details body. `type` defaults to `about:blank` and `title` to the status's reason phrase. */
export function problem(init: ProblemInit): HttpProblem {
  const { status, code, type = 'about:blank', title = STATUS_CODES[status] ?? 'Error', ...rest } = init
  const body: HttpProblem = { type, title, status, code }
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined) Object.assign(body, { [key]: value })
  }
  return body
}
