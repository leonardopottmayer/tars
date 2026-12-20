# gRPC

```go
opts := tarsgrpc.ServerOptions{
    Authenticate: verifier.Bearer(""),                      // authorization / x-api-key metadata, as HTTP headers
    Tenants:      &multitenancy.Resolution{Sources: []multitenancy.Source{multitenancy.ClaimSource(""), multitenancy.HeaderSource("")}},
    Permissions:  map[string][]string{"/orders.Orders/Cancel": {"orders.orders.cancel"}},
    Authorize:    authorizer.Authorize,
}
server := grpc.NewServer(grpc.UnaryInterceptor(opts.UnaryServer()), grpc.StreamInterceptor(opts.StreamServer()))

conn, err := grpc.NewClient(address, grpc.WithTransportCredentials(insecure.NewCredentials()),
    grpc.WithUnaryInterceptor(tarsgrpc.UnaryClient()), grpc.WithStreamInterceptor(tarsgrpc.StreamClient()))
```

- A handler returns a `*core.Error` as over HTTP; it is answered with the gRPC code of its HTTP status, the detail as
  the status message, and `grpc-status-details-bin` holding `google.rpc.ErrorInfo` (`reason` = the code, `domain` =
  `tars`) and, for field errors, `google.rpc.BadRequest`. Anything else is `INTERNAL` and reveals nothing.
- A client call that fails returns the `*core.Error` the status carries (`core.AsError`); a server that returns it
  as is answers the same status, so a relay passes the upstream's failure on.
- The server runs each call with the correlation id (`x-correlation-id`), the user and the tenant (`x-tenant-key`,
  403 `Tars.TenantMismatch` when it disagrees with the token) of its metadata; the client sends the current
  correlation id and tenant.

The example ([examples/grpc](../examples/grpc)) serves the Orders service of the .NET and Node examples and runs the
interop test against the .NET one (`TARS_DOTNET_GRPC_EXAMPLE`). It describes `orders.proto` in Go and uses
`dynamicpb` instead of generated code ([decision 27](../DECISIONS.md)); an application generates its code with
`protoc-gen-go` as usual.
