import { realtimeHub } from '@leonardopottmayer/tars-realtime'

// Server push (tars-realtime): one hub per server process. A Next.js route handler serves Server-Sent Events only; a
// WebSocket needs a long-lived server (`attachWebSocket` in a custom server).
export const hub = realtimeHub()
