import { withTarsContext } from '@leonardopottmayer/tars-context/fetch'
import { withTarsHttp } from '@leonardopottmayer/tars-http/fetch'
import { bearer, requireUser } from '@leonardopottmayer/tars-user-context'
import { withTarsUser } from '@leonardopottmayer/tars-user-context/fetch'

export const dynamic = 'force-dynamic'

const authenticate = bearer({ issuer: process.env.AUTH_ISSUER ?? 'http://localhost:4000', audience: 'orders-api' })

export const GET = withTarsContext(
  withTarsHttp(
    withTarsUser(async () => {
      const { id, clientId } = requireUser()
      return Response.json({ id, clientId })
    }, authenticate),
  ),
)
