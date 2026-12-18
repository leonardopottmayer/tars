import { serverSentEvents } from '@leonardopottmayer/tars-realtime/fetch'
import { bearer } from '@leonardopottmayer/tars-user-context'
import { hub } from '../../realtime'

export const dynamic = 'force-dynamic'

export const GET = serverSentEvents({ hub, authenticate: bearer({ issuer: process.env.AUTH_ISSUER ?? 'http://localhost:4000', audience: 'orders-api' }) })
