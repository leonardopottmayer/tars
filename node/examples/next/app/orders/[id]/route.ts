import { withTarsContext } from '@leonardopottmayer/tars-context/fetch'
import { notFound } from '@leonardopottmayer/tars-core'
import { withTarsHttp } from '@leonardopottmayer/tars-http/fetch'

export const dynamic = 'force-dynamic'

export const GET = withTarsContext(
  withTarsHttp(async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params
    throw notFound('Orders.NotFound', `Order ${id} not found.`)
  }),
)
