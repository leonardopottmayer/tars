# Webhooks

Packages: `signatures` (the four algorithms and trusted keys), `httpsignatures` (RFC 9421 and Content-Digest),
`webhooks` (signing, verifying, the dispatcher, the receiver), `webhooks/sqlwebhooks` (the tables shared with .NET and
Node). spec/webhooks.md is the contract; spec/conformance/webhooks.json the vectors.

## Sending

```go
db := &sqldb.DB{DB: conn, Dialect: sqldb.Postgres}
store := &sqlwebhooks.Store{DB: db} // tars_webhook_endpoint, tars_webhook_message (sqldb.Schema("webhooks", ...))
protector, _ := dataprotection.New(keys, "v1")

// Register: the secret is stored protected, under webhooks.ProtectionContext(id).
id := uuid.NewString()
store.AddEndpoint(ctx, sqlwebhooks.Endpoint{ID: id, URL: url, Scheme: webhooks.StandardWebhooks,
    ProtectedSecret: protector.Protect(webhooks.NewStandardSecret(), webhooks.ProtectionContext(id)), CreatedAt: time.Now()})

// Publish in the transaction of the change it reports.
db.Run(ctx, func(ctx context.Context) error {
    // ... the change ...
    return store.Publish(ctx, webhooks.Event{ID: uuid.NewString(), Type: "orders.order-paid", Version: 1, OccurredAt: time.Now(), Data: order}, "")
})

d := webhooks.NewDispatcher(webhooks.DispatcherOptions{Store: store, Sender: webhooks.HTTPSender(webhooks.HTTPSenderOptions{Protector: protector})})
d.Start()
defer d.Stop()
```

An endpoint signs with Standard Webhooks (`whsec_` v1, `whsk_` v2a; several keys separated by spaces during a
rotation) or with the RFC 9421 profile (`Scheme: webhooks.HTTPSignatures`, `KeyID`, `Algorithm`, and a base64 secret or
a PEM private key). The dispatcher follows the spec: 2xx delivered, 410 disables the endpoint, anything else retries
on `webhooks.DefaultSchedule` (with jitter, a longer `Retry-After` wins), and an endpoint failing for 5 days is
disabled. Delivered messages are purged after 7 days.

## Receiving

```go
receiver := webhooks.Receiver{
    Sources: map[string]webhooks.Source{
        "billing": {Keys: []string{os.Getenv("BILLING_WEBHOOK_SECRET")}},
        "partner": {Scheme: webhooks.HTTPSignatures, HTTPSignatureKeys: signatures.Keys{partnerKey}},
    },
    Duplicates: webhooks.CacheDuplicates{Cache: cache},
    HTTP:       webhooks.HTTPVerifier{Verifier: httpsignatures.Verifier{Algorithms: signatures.NewCatalog()}},
}
mux.Handle("POST /hooks/billing", receiver.Middleware("billing", web.Options{}.WriteError)(handler))
```

A bad signature answers 401 `Tars.Webhooks.InvalidSignature`, a timestamp outside 5 minutes 401
`Tars.Webhooks.TimestampOutOfRange`. A webhook id already handled answers 204 without calling the handler; when the
handler answers other than 2xx the id is released, so the sender's retry runs it.

## Example

[examples/webhooks](../examples/webhooks) has the API of the .NET and Node examples; its test sends both schemes to
the .NET example and back when `TARS_DOTNET_WEBHOOKS_EXAMPLE` names the built .dll.
