# Core - JSON conventions

`TarsJson` (in `Pottmayer.Tars.Core.Primitives`, namespace `Pottmayer.Tars.Core.Primitives.Json`)
applies the conventions of [`spec/json.md`](../../../spec/json.md) to a `JsonSerializerOptions`, so
every language reads the same value back.

| Value | Written as | Converter |
|---|---|---|
| property names | `camelCase` | `PropertyNamingPolicy` |
| `decimal` | string, scale kept: `"149.90"` | `DecimalStringJsonConverter` |
| `long` | string: `"9007199254740993"` | `Int64StringJsonConverter` |
| `DateTimeOffset` | RFC 3339 in UTC with `Z`: `"2026-12-11T18:30:00Z"` | `UtcDateTimeOffsetJsonConverter` |
| `TimeSpan` | ISO 8601 duration: `"PT15M"` | `Iso8601DurationJsonConverter` |
| enums | kebab-case string: `"pending-confirmation"` | `JsonStringEnumConverter(KebabCaseLower)` |

`DateOnly`, `TimeOnly`, `Guid`, `int` and `bool` already follow the spec with `System.Text.Json`'s
defaults. A `DateTime` is written as is: give it `DateTimeKind.Utc`, or use `DateTimeOffset`.

Use `int` for integers that fit 2⁵³; a `long` is always written as a string, whatever its value.

## Where it is applied

| Where | How |
|---|---|
| HTTP bodies (Minimal APIs and controllers) | `builder.Services.AddTarsJsonConventions()` (`Web.Http.AspNetCore`) |
| OpenAPI schemas | `options.AddTarsJsonSchemas()` (`Web.Http.OpenApi`) |
| Outbox payloads | the default `JsonIntegrationEventSerializer` |
| anything else | `TarsJson.CreateOptions()` or `TarsJson.Apply(options)` |

## Reading older payloads

Readers are lenient: a decimal, a `long` or an enum written as a JSON number is still read, so bodies
and outbox rows written before the conventions keep deserializing. A string is read only when it is
valid: a decimal string must match `^-?(0|[1-9][0-9]*)(\.[0-9]+)?$` (no exponent, no `+`, no leading
zero, `.` as separator).

## Customizing

- **One field:** put `[JsonConverter(...)]` on the property; it wins over the options.
- **Globally:** remove the converter after applying the conventions.

```csharp
builder.Services.AddTarsJsonConventions();
builder.Services.ConfigureHttpJsonOptions(o =>
{
    var longs = o.SerializerOptions.Converters.OfType<Int64StringJsonConverter>().Single();
    o.SerializerOptions.Converters.Remove(longs); // longs back to JSON numbers
});
```

The conformance vectors in `spec/conformance/json-decimals.json` run in `Core.Tests.Unit`.
