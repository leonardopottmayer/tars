# Health checks

`v1, draft`. How a Tars service tells an orchestrator (Docker, Kubernetes, a load balancer) whether to restart it or
send it traffic. The body follows the IETF draft `draft-inadarei-api-health-check` (revision -06), the format monitoring
tools read; the draft expired without becoming an RFC, so the rules below pin it.

## Endpoints

| Endpoint | Asks | Checks run | Used for |
|---|---|---|---|
| `GET /health/live` | is the process alive? | none: answering is the proof | restarting the container (liveness) |
| `GET /health/ready` | can it serve requests? | every registered check | routing traffic to it (readiness) |

Liveness never looks at a dependency: a database outage must not restart every container. Both are anonymous, so an
orchestrator can call them; the paths are configurable.

## Checks

- A check has a **name** (`postgres`, `redis`, `rabbitmq`) and answers `pass`, `warn` (works, degraded) or `fail`.
- A check that throws, or runs past its timeout (default **5 seconds**), is `fail`.
- Checks run in parallel.
- A failure is logged with its error. The body never carries error messages, hosts or connection strings.

## The answer

- **Status**: `fail` when any check failed, else `warn` when any warned, else `pass`; no checks is `pass`.
- **HTTP status**: `200` for `pass` and `warn`, `503` for `fail`.
- **Headers**: `Content-Type: application/health+json`, `Cache-Control: no-store`.
- **Body**: the status and a `checks` object (empty for liveness): each check's name maps to an array with one object
  holding its `status`, and its duration as `observedValue` (whole milliseconds, rounded) with `observedUnit: "ms"`.

```json
{
  "status": "fail",
  "checks": {
    "postgres": [{ "status": "pass", "observedValue": 12, "observedUnit": "ms" }],
    "redis": [{ "status": "fail", "observedValue": 5000, "observedUnit": "ms" }]
  }
}
```

The format is the default, not the only one (principle 2): an application may write another body, such as the plain
text `Healthy` of ASP.NET Core, or its own. The status codes stay.

Vectors: [`conformance/health.json`](conformance/health.json).
