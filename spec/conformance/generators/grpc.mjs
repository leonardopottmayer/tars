// Writes spec/conformance/grpc.json. Run from the repository root: node spec/conformance/generators/grpc.mjs
// The google.rpc.Status bytes come from a plain protobuf encoder (fields in number order, proto3 defaults omitted), the
// way every protobuf runtime writes these messages.
import { writeFileSync } from 'node:fs'

const varint = (n) => {
  const out = []
  for (let v = BigInt(n); ; ) {
    const b = Number(v & 0x7fn)
    v >>= 7n
    if (v === 0n) return out.push(b), Buffer.from(out)
    out.push(b | 0x80)
  }
}
const tag = (field, wire) => varint((field << 3) | wire)
const bytesField = (field, value) => {
  const b = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8')
  return b.length ? Buffer.concat([tag(field, 2), varint(b.length), b]) : Buffer.alloc(0)
}
const any = (type, value) => Buffer.concat([bytesField(1, `type.googleapis.com/${type}`), bytesField(2, value)])
const errorInfo = (reason) => Buffer.concat([bytesField(1, reason), bytesField(2, 'tars')])
const badRequest = (errors) =>
  Buffer.concat(errors.map((e) => bytesField(1, Buffer.concat([bytesField(1, e.pointer), bytesField(2, e.detail), bytesField(3, e.code ?? '')]))))
const status = (code, message, details) =>
  Buffer.concat([tag(1, 0), varint(code), bytesField(2, message), ...details.map((d) => bytesField(3, d))]).toString('base64')

const CODES = { 400: 3, 401: 16, 403: 7, 404: 5, 409: 6, 422: 9, 429: 8, 503: 14 }
const grpcCode = (s) => CODES[s] ?? (s >= 500 ? 13 : 2)

const problems = [
  { reason: 'not found', problem: { title: 'Not Found', status: 404, code: 'Orders.NotFound', detail: 'Order 42 was not found.' } },
  { reason: 'a business rule', problem: { title: 'Unprocessable Entity', status: 422, code: 'Orders.AlreadyPaid', detail: 'The order is already paid.' } },
  { reason: 'a conflict', problem: { title: 'Conflict', status: 409, code: 'Tars.Conflict', detail: 'Ação já realizada ✓' } },
  { reason: 'unauthenticated', problem: { title: 'Unauthorized', status: 401, code: 'Tars.Unauthorized', detail: 'Authentication is required.' } },
  { reason: 'a missing permission', problem: { title: 'Forbidden', status: 403, code: 'Tars.PermissionDenied', detail: 'You do not have permission to perform this action.' } },
  { reason: 'rate limited', problem: { title: 'Too Many Requests', status: 429, code: 'Tars.RateLimited', detail: 'Too many requests.' } },
  { reason: 'unexpected: reveals nothing', problem: { title: 'Internal Server Error', status: 500, code: 'Tars.InternalServerError', detail: 'An unexpected error occurred.' } },
  { reason: 'unavailable', problem: { title: 'Service Unavailable', status: 503, code: 'Tars.HttpError' } },
  { reason: 'another status: UNKNOWN', problem: { title: 'Method Not Allowed', status: 405, code: 'Tars.HttpError', detail: 'Method not allowed.' } },
  {
    reason: 'validation errors become a BadRequest',
    problem: {
      title: 'Bad Request', status: 400, code: 'Orders.InvalidOrder', detail: 'One or more validation errors occurred.',
      errors: [
        { pointer: '#/quantity', detail: 'Quantity must be greater than zero.', code: 'Orders.QuantityNotPositive' },
        { pointer: '#/items/0/sku', detail: 'SKU is required.' },
      ],
    },
  },
]

const toStatus = problems.map(({ reason, problem }) => {
  const code = grpcCode(problem.status)
  const message = problem.detail ?? problem.title
  const details = [any('google.rpc.ErrorInfo', errorInfo(problem.code))]
  if (problem.errors) details.push(any('google.rpc.BadRequest', badRequest(problem.errors)))
  return { reason, problem, grpcCode: code, message, details: status(code, message, details) }
})

const fromStatus = [
  ...toStatus.map((c) => ({
    reason: c.reason,
    grpcCode: c.grpcCode,
    message: c.message,
    details: c.details,
    error: {
      code: c.problem.code,
      type: { 3: 'validation', 16: 'unauthorized', 7: 'forbidden', 5: 'not-found', 6: 'conflict', 9: 'business' }[c.grpcCode] ?? 'unexpected',
      detail: c.message,
      ...(c.problem.errors ? { errors: c.problem.errors } : {}),
    },
  })),
  { reason: 'no details: the framework code of the type', grpcCode: 5, message: 'no such row', details: null, error: { code: 'Tars.NotFound', type: 'not-found', detail: 'no such row' } },
  { reason: 'ABORTED is a conflict', grpcCode: 10, message: 'try again', details: null, error: { code: 'Tars.Conflict', type: 'conflict', detail: 'try again' } },
  { reason: 'OUT_OF_RANGE is a validation error', grpcCode: 11, message: 'page past the end', details: null, error: { code: 'Tars.Validation', type: 'validation', detail: 'page past the end' } },
  { reason: 'DEADLINE_EXCEEDED is unexpected', grpcCode: 4, message: 'Deadline Exceeded', details: null, error: { code: 'Tars.InternalServerError', type: 'unexpected', detail: 'Deadline Exceeded' } },
  {
    reason: 'an ErrorInfo of another domain is ignored',
    grpcCode: 9,
    message: 'quota',
    details: status(9, 'quota', [any('google.rpc.ErrorInfo', Buffer.concat([bytesField(1, 'QUOTA_EXCEEDED'), bytesField(2, 'example.com')]))]),
    error: { code: 'Tars.Business', type: 'business', detail: 'quota' },
  },
]

writeFileSync('spec/conformance/grpc.json', JSON.stringify({
  description: "gRPC errors as spec/grpc.md says. 'toStatus': the Problem Details body of a failure, and the gRPC status code, status message and grpc-status-details-bin (base64 of the google.rpc.Status bytes) a server answers. 'fromStatus': a status a client receives (details null: no trailer) and the Tars error it reads from it.",
  toStatus,
  fromStatus,
}, null, 2) + '\n')
console.log('spec/conformance/grpc.json written')
