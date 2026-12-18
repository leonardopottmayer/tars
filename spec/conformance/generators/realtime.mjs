// Writes spec/conformance/realtime.json. Run from the repository root: node spec/conformance/generators/realtime.mjs
// The frames are what spec/realtime.md says, written from the messages with JSON.stringify (fields in contract order).
import { writeFileSync } from 'node:fs'

const msg = (id, type, data, version = 1, timestamp = '2026-12-17T13:05:00Z') => ({ id, type, version, timestamp, data })
const frame = (m) => `id: ${m.id}\nevent: ${m.type}\ndata: ${JSON.stringify(m)}\n\n`

const sseMessages = [
  ['an event', msg('0193e9a2-6c1f-7b3a-9d2e-5f4c3b2a1908', 'orders.order-paid', { orderId: '42', total: '149.90' })],
  ['a later version', msg('0193e9a2-6c1f-7b3a-9d2e-5f4c3b2a1909', 'orders.order-paid', { orderId: '43' }, 2)],
  ['line breaks and unicode in the payload stay on one line', msg('m-2', 'chat.message-sent', { text: 'linha 1\nlinha 2 ✓' })],
  ['null data', msg('m-3', 'tars.reset', null, 1, '2026-12-17T13:06:00Z')],
  ['an array payload', msg('m-4', 'inventory.levels-changed', [{ sku: 'A-1', quantity: 3 }])],
].map(([reason, message]) => ({ reason, message, frame: frame(message) }))

const kept = [
  { target: {}, message: msg('a', 'orders.order-paid', { orderId: '1' }) },
  { target: { user: '42' }, message: msg('b', 'orders.order-paid', { orderId: '2' }) },
  { target: { tenant: 'acme' }, message: msg('c', 'orders.order-paid', { orderId: '3' }) },
  { target: {}, message: msg('d', 'orders.order-paid', { orderId: '4' }) },
]

const connections = [
  { id: 'c1', tenant: 'acme', user: '42', groups: ['room-1'] },
  { id: 'c2', groups: [] },
  { id: 'c3', tenant: 'globex', user: '42', groups: [] },
]

const backplane = [
  { target: {}, message: kept[0].message },
  { target: { tenant: 'acme', user: '42' }, message: msg('0193e9a2-6c1f-7b3a-9d2e-5f4c3b2a1908', 'orders.order-paid', { orderId: '42' }) },
  { target: { tenant: 'acme', user: '42', group: 'room-1', connection: 'c1' }, message: msg('m-9', 'chat.message-sent', { text: 'oi' }) },
].map((e) => ({ ...e, text: JSON.stringify({ target: e.target, message: e.message }) }))

writeFileSync('spec/conformance/realtime.json', JSON.stringify({
  description: "Realtime as spec/realtime.md says. 'sse': the first frame, the heartbeat, and the frame of each message (exact text). 'targets': which of 'connections' each target reaches. 'replay': an instance kept 'kept' (oldest first; each case may keep its own) and 'connection' reconnects with 'lastEventId': it is sent the ids in 'sends', in order, or a tars.reset whose id is 'reset'. 'clientMessages': a text frame from a client, with 'handles' the types the application handles: the request it reads ('request', absent fields left out) or the error code it fails with. 'backplane': the Redis message of each published message (exact text, absent target fields not written).",
  sse: { open: 'retry: 3000\n\n', heartbeat: ': ping\n\n', messages: sseMessages },
  targets: {
    connections,
    cases: [
      { target: {}, delivered: ['c1', 'c2', 'c3'] },
      { target: { tenant: 'acme' }, delivered: ['c1'] },
      { target: { user: '42' }, delivered: ['c1', 'c3'] },
      { target: { tenant: 'acme', user: '42' }, delivered: ['c1'] },
      { target: { group: 'room-1' }, delivered: ['c1'] },
      { target: { connection: 'c2' }, delivered: ['c2'] },
      { target: { tenant: 'acme', group: 'room-2' }, delivered: [] },
      { target: { user: '7' }, delivered: [] },
    ],
  },
  replay: {
    kept,
    connection: { id: 'c9', tenant: 'acme', user: '7', groups: [] },
    cases: [
      { reason: 'the messages after it that the connection matches', lastEventId: 'a', sends: ['c', 'd'] },
      { reason: 'the newest: nothing to send', lastEventId: 'd', sends: [] },
      { reason: 'an id the instance did not keep', lastEventId: 'zzz', reset: 'd' },
      { reason: 'an instance that kept nothing', lastEventId: 'a', kept: [], reset: '' },
    ],
  },
  clientMessages: {
    handles: ['chat.send-message', 'chat.typing'],
    cases: [
      { text: '{"type":"chat.send-message","id":"c-17","data":{"text":"hi"}}', request: { type: 'chat.send-message', id: 'c-17', data: { text: 'hi' } } },
      { text: '{"type":"chat.typing"}', request: { type: 'chat.typing' } },
      { text: '{"type":"chat.send-message","data":null}', request: { type: 'chat.send-message', data: null } },
      { text: '{"data":1,"type":"chat.typing","extra":true}', request: { type: 'chat.typing', data: 1 } },
      { text: 'not json', fails: 'Tars.Realtime.InvalidMessage' },
      { text: '[1,2]', fails: 'Tars.Realtime.InvalidMessage' },
      { text: '"chat.typing"', fails: 'Tars.Realtime.InvalidMessage' },
      { text: '{"id":"1"}', fails: 'Tars.Realtime.InvalidMessage' },
      { text: '{"type":"Chat.Send"}', fails: 'Tars.Realtime.InvalidMessage' },
      { text: '{"type":"chat"}', fails: 'Tars.Realtime.InvalidMessage' },
      { text: '{"type":"chat.send-message","id":17}', fails: 'Tars.Realtime.InvalidMessage' },
      { text: '{"type":"chat.delete-message"}', fails: 'Tars.Realtime.UnknownMessage' },
      { text: '{"type":"tars.ack"}', fails: 'Tars.Realtime.UnknownMessage' },
    ],
  },
  backplane,
}, null, 2) + '\n')
console.log('spec/conformance/realtime.json written')
