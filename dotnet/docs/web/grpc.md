# Web - gRPC

gRPC services and clients that speak the Tars contracts, as [spec/grpc.md](../../../spec/grpc.md) says: the correlation
id, the user and the tenant in metadata, and failures as gRPC statuses whose `grpc-status-details-bin` carries the Tars
error code and field errors (`google.rpc.ErrorInfo`, `google.rpc.BadRequest`). A .NET client reads a Node server's
failures the same way, and the other way round. Built on `Grpc.AspNetCore` and `Grpc.Net.Client`.

## Packages

| Package | What it has |
|---|---|
| `Pottmayer.Tars.Web.Grpc.Abstractions` | `IGrpcErrorMapper`, `TarsGrpcException` (what a client catches) |
| `Pottmayer.Tars.Web.Grpc` | `GrpcErrorMapper` (HTTP status to gRPC code, the details), `TarsGrpcClientInterceptor` |
| `Pottmayer.Tars.Web.Grpc.AspNetCore` | `TarsGrpcErrorInterceptor`, `TarsGrpcPermissionInterceptor`, `UseTarsGrpcErrors` |

## Serving

```csharp
services.AddGrpc();
services.AddTarsGrpcErrorMapper();                     // Tars errors <-> gRPC statuses, needed by everything below
services.AddTarsGrpcErrorInterceptor();                // Tars errors as gRPC statuses
services.AddTarsGrpcPermissionInterceptor();           // [RequiresPermission] on service methods

app.UseTarsGrpcErrors();                               // before the middlewares whose refusals it converts
app.UseAuthentication();
app.UseTarsTenantResolution();
app.MapGrpcService<OrdersService>();
```

gRPC metadata are HTTP/2 headers, so the correlation id, the user (`authorization`, `x-api-key`) and the tenant
(`x-tenant-key`) come from the middlewares an HTTP request goes through. What they refuse (a `401`, a `403
Tars.TenantMismatch`, a `429`) is an HTTP answer with Problem Details; `UseTarsGrpcErrors` turns it into the gRPC status
for a gRPC request, so the client sees `UNAUTHENTICATED` and the Tars code instead of a broken call.

A service method throws as an endpoint does: an exception that carries Tars errors (`IExpectedException`) is answered
with the status of its first error, anything else with `INTERNAL` and nothing of its message:

```csharp
public sealed class OrdersService(IOrders orders) : Orders.OrdersBase
{
    [RequiresPermission("orders.read")]
    public override async Task<Order> Get(GetRequest request, ServerCallContext context) =>
        await orders.FindAsync(request.Id) ?? throw new OrderNotFound(request.Id);
}

public sealed class OrderNotFound(string id) : Exception, IExpectedException
{
    public IReadOnlyList<Error> Errors { get; } = [Error.NotFound("Orders.NotFound", $"Order {id} was not found.")];
}
```

A validation error's metadata (field name to message) becomes the `BadRequest`, one violation per field.

A method without a user fails with `UNAUTHENTICATED` (`Tars.Unauthorized`), a user without the permission with
`PERMISSION_DENIED` (`Tars.PermissionDenied`).

## Calling

```csharp
services.AddTarsGrpcErrorMapper();
services.AddTarsGrpcClientInterceptor();
services.AddGrpcClient<Orders.OrdersClient>(o => o.Address = new Uri("https://orders"))
    .AddInterceptor<TarsGrpcClientInterceptor>()
    .AddCallCredentials((context, metadata, sp) => { metadata.Add("Authorization", $"Bearer {token}"); return Task.CompletedTask; });
```

The interceptor sends the current correlation id and tenant on every call, and turns a failed unary call into a
`TarsGrpcException`: its `Error` (code, type, detail) and `FieldErrors`, read back from the details. Tokens go in the
call credentials.

## Customizing

Register your own `IGrpcErrorMapper` instead of `AddTarsGrpcErrorMapper` to change the codes or the details. Without one,
the server interceptors stop the host from starting.

## Example

[`dotnet/examples/Pottmayer.Tars.Examples.Grpc`](../../examples/Pottmayer.Tars.Examples.Grpc) serves an Orders service
with Tars errors, the correlation id and the tenant; with `Upstream` set, its Relay methods call another Orders service
through the client interceptor. Its tests run two instances over HTTP/2. Node's `node/examples/grpc` serves the same
service, and its interop test has each call the other.
