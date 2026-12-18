import { fileURLToPath } from 'node:url'
import { credentials, loadPackageDefinition, Server, ServerCredentials, type ServiceError } from '@grpc/grpc-js'
import { loadSync } from '@grpc/proto-loader'
import { currentContext } from '@leonardopottmayer/tars-context'
import { businessError, notFound, validationError } from '@leonardopottmayer/tars-core'
import { tarsClientInterceptor, tarsErrorOf, tarsService } from '@leonardopottmayer/tars-grpc/grpc-js'
import { currentTenant, headerSource } from '@leonardopottmayer/tars-multitenancy'

/** The Orders service both examples serve; the .NET example owns the .proto. */
export const PROTO = fileURLToPath(new URL('../../../../dotnet/examples/Pottmayer.Tars.Examples.Grpc/Protos/orders.proto', import.meta.url))
const { tars } = loadPackageDefinition(loadSync(PROTO)) as any
const Orders = tars.examples.Orders

/** A client of the Orders service at `address` (host:port) that sends the current correlation id and tenant. */
export const ordersClient = (address: string): any => new Orders(address, credentials.createInsecure(), { interceptors: [tarsClientInterceptor] })

/**
 * The Orders service on grpc-js, as spec/grpc.md says: Tars errors as gRPC statuses, the correlation id and the tenant
 * from the metadata. With `upstream` (host:port), the Relay methods call the Orders service there.
 */
export async function startOrders({ port = 0, upstream }: { port?: number; upstream?: string } = {}) {
  const client = upstream ? ordersClient(upstream) : undefined
  // A failed upstream call comes back as the Tars error it carries, which tarsService answers with the same status.
  const relay = <T>(method: string, request: unknown) =>
    new Promise<T>((resolve, reject) => {
      if (!client) return reject(businessError('Orders.NoUpstream', 'No upstream is configured: set upstream.'))
      client[method](request, (error: ServiceError | null, response: T) => (error ? reject(tarsErrorOf(error)) : resolve(response)))
    })

  const server = new Server()
  server.addService(
    Orders.service,
    tarsService(
      Orders.service,
      {
        Get: ({ id }: any) => {
          if (id === '') throw validationError([{ pointer: '#/id', detail: 'Id is required.' }], 'Orders.InvalidRequest', 'The request is not valid.')
          if (id === 'missing') throw notFound('Orders.NotFound', 'Order missing was not found.')
          if (id === 'boom') throw new Error('a secret the client must never see')
          return { id, servedBy: 'node' }
        },
        Whoami: () => ({ correlationId: currentContext()?.correlationId ?? '', tenant: currentTenant()?.key ?? '', servedBy: 'node' }),
        RelayGet: (request) => relay('Get', request),
        RelayWhoami: (request) => relay('Whoami', request),
      },
      { tenants: { sources: [headerSource()] } },
    ),
  )
  const bound = await new Promise<number>((resolve, reject) => server.bindAsync(`127.0.0.1:${port}`, ServerCredentials.createInsecure(), (e, p) => (e ? reject(e) : resolve(p))))
  return {
    address: `127.0.0.1:${bound}`,
    close: () => {
      client?.close()
      server.forceShutdown()
    },
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { address } = await startOrders({ port: Number(process.env.PORT ?? 5005), upstream: process.env.UPSTREAM })
  console.log(`Orders on ${address}`)
}
