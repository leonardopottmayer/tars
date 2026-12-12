# JSON (v1, draft)

How values are written in every JSON a Tars service produces: HTTP bodies, event payloads, anything another process reads. The point is that every language reads the same value back, exactly.

| Value | Written as | Example | Why |
|---|---|---|---|
| field names | `camelCase` | `createdAt` | |
| date and time | string, RFC 3339 with offset; producers write UTC with `Z` | `"2026-12-11T18:30:00Z"`, `"2026-12-11T18:30:00.123Z"` | one unambiguous instant |
| date only | string, RFC 3339 `full-date` | `"2026-12-11"` | a calendar day has no time zone |
| time only | string, RFC 3339 `partial-time` | `"08:30:00"` | |
| duration | string, ISO 8601 duration | `"PT15M"` | |
| decimal (money, quantities, rates) | **string** | `"149.90"`, `"-0.5"` | a JSON number is a binary float in JavaScript: `0.1 + 0.2 !== 0.3` |
| integer up to 2⁵³ − 1 | number | `42` | |
| integer beyond 2⁵³ − 1 (int64 counters, snowflake ids) | string | `"9007199254740993"` | JavaScript loses precision past 2⁵³ |
| id | string; UUIDs lowercase, producers generate v7 | `"0193b2a4-7c1e-7a3f-9d2e-5f6a7b8c9d0e"` | |
| enum | string, kebab-case | `"pending-confirmation"`, `"api-key"` | readable, stable when members are reordered |
| boolean | `true` / `false` | | |
| optional value | omitted or `null`; readers treat both the same | | |

## Decimal strings

A decimal string matches `^-?(0|[1-9][0-9]*)(\.[0-9]+)?$`: optional minus, no leading zeros, `.` as the separator, no exponent, no thousands separator, no `+`. Trailing zeros are allowed and carry the scale (`"149.90"` is two decimal places); readers compare by value.

Vectors: [`conformance/json-decimals.json`](conformance/json-decimals.json).

## Customizing

An application can change any of these per field or globally (a decimal as a number for a third-party client, another date format for a legacy integration). The defaults above are what a Tars service produces when nothing is configured.
