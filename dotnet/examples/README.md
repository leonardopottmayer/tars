# Examples

Runnable apps that use the packages the way an application would, each with tests that run it over HTTP. They are in
the solution, so CI builds and tests them with everything else. Not packed.

| Example | |
|---|---|
| [`Pottmayer.Tars.Examples.Grpc`](Pottmayer.Tars.Examples.Grpc) | an Orders service over gRPC with Tars errors, the correlation id and the tenant, relaying to another; `node/examples/grpc` serves the same service and calls to and from it |
| [`Pottmayer.Tars.Examples.IdentityProvider`](Pottmayer.Tars.Examples.IdentityProvider) | an OAuth 2.1 / OpenID Connect provider and a SAML identity provider, plus an API and a SAML SP for the Node provider; `node/examples/identity-provider` runs the Node provider and tests each against the other (its own tests are the provider's, in `Pottmayer.Tars.Security.Tests.Unit`) |
| [`Pottmayer.Tars.Examples.Webhooks`](Pottmayer.Tars.Examples.Webhooks) | sends webhooks from a SQLite database (Standard Webhooks and RFC 9421) and receives them; `node/examples/webhooks` has the same API and sends to and from it |

Run one with `dotnet run --project examples/Pottmayer.Tars.Examples.Webhooks`. Its keys are examples: never reuse them.
