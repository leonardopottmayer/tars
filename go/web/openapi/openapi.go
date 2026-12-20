// Package openapi documents the Tars errors in an OpenAPI 3.x document produced by any generator.
package openapi

import (
	"slices"
	"strconv"

	"github.com/leonardopottmayer/tars/go/core"
)

// ProblemSchema is the Problem Details body: RFC 9457 members plus code, errors and traceId.
func ProblemSchema() map[string]any {
	str := map[string]any{"type": "string"}
	return map[string]any{
		"type":     "object",
		"required": []any{"type", "title", "status", "code"},
		"properties": map[string]any{
			"type": str, "title": str, "status": map[string]any{"type": "integer", "format": "int32"},
			"detail": str, "instance": str, "code": str, "traceId": str,
			"errors": map[string]any{
				"type": "array",
				"items": map[string]any{
					"type":       "object",
					"required":   []any{"pointer", "detail"},
					"properties": map[string]any{"pointer": str, "detail": str, "code": str},
				},
			},
		},
	}
}

// DecimalSchema is a decimal as the spec writes it ("149.90").
func DecimalSchema() map[string]any {
	return map[string]any{"type": "string", "pattern": core.DecimalPattern}
}

// Int64Schema is an integer past 2^53, written as a string.
func Int64Schema() map[string]any {
	return map[string]any{"type": "string", "format": "int64", "pattern": "^-?(0|[1-9][0-9]*)$"}
}

var methods = []string{"get", "put", "post", "delete", "options", "head", "patch", "trace"}

// WithTarsErrors adds the HttpProblem schema to the components and, on every operation, an
// application/problem+json response per status (default: 400, 401, 403, 404, 409, 422, 500). A status an operation
// already declares is kept. The document is changed in place and returned.
func WithTarsErrors(doc map[string]any, statuses ...int) map[string]any {
	if len(statuses) == 0 {
		statuses = []int{400, 401, 403, 404, 409, 422, 500}
	}
	statuses = slices.Clone(statuses)
	slices.Sort(statuses)
	schemas := child(child(doc, "components"), "schemas")
	if _, ok := schemas["HttpProblem"]; !ok {
		schemas["HttpProblem"] = ProblemSchema()
	}
	content := map[string]any{core.ProblemContentType: map[string]any{"schema": map[string]any{"$ref": "#/components/schemas/HttpProblem"}}}
	paths, _ := doc["paths"].(map[string]any)
	for _, item := range paths {
		item, _ := item.(map[string]any)
		for _, m := range methods {
			op, ok := item[m].(map[string]any)
			if !ok {
				continue
			}
			responses := child(op, "responses")
			for _, s := range statuses {
				key := strconv.Itoa(s)
				if _, ok := responses[key]; !ok {
					responses[key] = map[string]any{"description": core.Title(s), "content": content}
				}
			}
		}
	}
	return doc
}

func child(m map[string]any, k string) map[string]any {
	c, ok := m[k].(map[string]any)
	if !ok {
		c = map[string]any{}
		m[k] = c
	}
	return c
}
