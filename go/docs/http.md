# HTTP (`web`)

Errors are returned, not written: a handler of type `web.HandlerFunc` returns an `error`, and `Options.Handle` answers
it as Problem Details (spec/http-responses.md).

```go
o := web.Options{IncludeTraceID: true}
mux := http.NewServeMux()
mux.Handle("GET /orders/{id}", o.Handle(func(w http.ResponseWriter, r *http.Request) error {
	return core.NewNotFound("Orders.NotFound", "Order not found.")
}))
handler := requestcontext.Middleware(o.Recover(o.Mux(mux)))
```

| Piece | What it does |
|---|---|
| `Options.Handle(h)` | a returned `*core.Error` keeps its type, code, detail and field errors; a `web.StatusError` with a 4xx status gets that status; anything else is a 500 that reveals nothing and is logged with `slog` |
| `Options.Recover` | a panic becomes a 500 Problem Details instead of a dropped connection |
| `Options.Mux(mux)` | the 404 and 405 of `http.ServeMux` as Problem Details (`Tars.NotFound`, `Tars.HttpError` with `Allow`) |
| `web.Decode(r, &v)` | JSON body; malformed JSON or a wrong type is a 400 with a pointer; a body implementing `Validatable` is checked |
| `web.JSON(w, status, v)` | a success body, no envelope |
| `web.SetPagination` | `X-Pagination-Page`, `-PageSize`, `-TotalCount`, `-TotalPages` |
| `Options.Enveloped(r, data)` | the optional `{ success, data, traceId }` envelope |
| `openapi.WithTarsErrors(doc)` | the `HttpProblem` schema and a problem response per error status on every operation of an OpenAPI document |

JSON conventions with `encoding/json`: decimals are `string` fields (check with `core.IsDecimalString`); an `int64` that
can pass 2⁵³ takes the `,string` option (`json:"id,string"`); `time.Time` writes RFC 3339 — store times in UTC.

Example: [`examples/http`](../examples/http/main.go).
