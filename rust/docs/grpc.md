# gRPC

`tars-grpc` is the contract, framework-free: `to_grpc_status(&problem)` gives the code, message and
`grpc-status-details-bin` bytes (`google.rpc.Status` with `ErrorInfo` and `BadRequest`) a server answers, and
`from_grpc_status(code, message, details)` the `TarsError` a client reads back. `tars-grpc-tonic` is the tonic adapter.

```rust
#[tonic::async_trait]
impl Orders for Service {
    async fn get(&self, request: Request<GetOrderRequest>) -> Result<Response<Order>, Status> {
        require_permission(&self.authorizer, "orders.read").await?;           // UNAUTHENTICATED / PERMISSION_DENIED
        let order = self.orders.find(&request.into_inner().id).await
            .map_err(|e| status_of(&e))?;                                     // a TarsError, as the spec says
        Ok(Response::new(order))
    }
}

Server::builder()
    .layer(TarsGrpcLayer::new().verifier(verifier).tenants(TenantOptions::default()))
    .add_service(OrdersServer::new(service))
    .serve(address).await?;

let client = OrdersClient::with_interceptor(channel, TarsClientInterceptor::default());
let error = client.get(request).await.map_err(|s| tars_error_of(&s));   // back to a TarsError
```

- `TarsGrpcLayer` runs each call with the correlation id (`x-correlation-id`, else the trace id, else new), the user
  (`authorization: Bearer`, verified) and the tenant (`x-tenant-key` and the token's `tenant_key`) of its metadata as
  the current ones. A bad token is `UNAUTHENTICATED`; sources that disagree, `PERMISSION_DENIED` `Tars.TenantMismatch`.
- `TarsClientInterceptor` sends the current correlation id and tenant, and `with_token` a bearer token.
- `unexpected(error)` logs a failure and answers `INTERNAL` without its details.
- Another framework is another adapter over `tars-grpc`.

## Example

[`examples/grpc`](../examples/grpc) serves the Orders service of the .NET example's `orders.proto` (compiled with
`protox`, no `protoc` needed). `node/examples/grpc/test/interop-rust.test.ts` has Node and Rust call each other
(`TARS_RUST_GRPC_EXAMPLE`).

## Composition

| Build | Needs |
|---|---|
| `TarsGrpcLayer::new()` | optional `TokenVerifier` (`.verifier`) and `TenantOptions` (`.tenants`) |
| `TarsClientInterceptor::default()` / `::with_token(token)` | nothing |
| `require_permission(&authorizer, key)` | an `Authorizer` |
