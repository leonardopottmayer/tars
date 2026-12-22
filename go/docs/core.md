# Core, request context and configuration

## Errors (`core`)

Return a `*core.Error`; its type decides the status (spec/http-responses.md):

```go
return core.NewNotFound("Orders.NotFound", "Order not found.")
return core.NewValidation([]core.FieldError{{Pointer: core.Pointer("items", 0, "sku"), Detail: "Required."}}, "", "")
```

Wrap it freely (`fmt.Errorf("...: %w", err)`): `core.ProblemFor(err, opts)` finds it with `errors.As`. Any other error
becomes a 500 `Tars.InternalServerError` whose detail reveals nothing. `core.ProblemForStatus` builds the body of a
status the framework answers by itself (405, 415, 429...).

Decimals travel as strings: `core.IsDecimalString`, `core.DecimalEquals`.

## Request context (`requestcontext`)

`requestcontext.Middleware` reads `X-Correlation-ID`, else the trace id of `traceparent`, else generates one; echoes it
on the response and puts it on the request's `context.Context`. `requestcontext.CorrelationID(ctx)` reads it, and
`requestcontext.Transport{}` sends it on outgoing `http.Client` calls.

## Configuration (`config`)

```go
type Settings struct {
	Caching struct {
		RedisURL string `env:"REDIS_URL,required"`
	} `envPrefix:"CACHING__"`
}

func (s *Settings) Validate() error { ... } // optional

settings := config.MustLoad[Settings]("TARS") // reads TARS__CACHING__REDIS_URL
```

A missing required variable, a value that doesn't parse, or a failing `Validate` stops the program at startup.
