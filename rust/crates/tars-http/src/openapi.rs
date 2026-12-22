//! The Tars contract in an OpenAPI 3.1 document, whatever generated it (utoipa, aide, a hand-written file): the
//! document as a `serde_json::Value` (`serde_json::to_value(&doc)`), changed in place.

use serde_json::{Value, json};
use tars_core::{ErrorType, ProblemDetails};

/// The Problem Details body (spec/http-responses.md): RFC 9457 members plus `code`, `errors` and `traceId`.
pub fn problem_schema() -> Value {
    json!({
        "type": "object",
        "required": ["type", "title", "status", "code"],
        "properties": {
            "type": { "type": "string" },
            "title": { "type": "string" },
            "status": { "type": "integer", "format": "int32" },
            "detail": { "type": "string" },
            "instance": { "type": "string" },
            "code": { "type": "string" },
            "errors": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["pointer", "detail"],
                    "properties": { "pointer": { "type": "string" }, "detail": { "type": "string" }, "code": { "type": "string" } }
                }
            },
            "traceId": { "type": "string" }
        }
    })
}

/// A decimal as the spec writes it (`"149.90"`), for a property's schema.
pub fn decimal_schema() -> Value {
    json!({ "type": "string", "pattern": "^-?(0|[1-9][0-9]*)(\\.[0-9]+)?$" })
}

/// An integer past 2^53 as the spec writes it: a string.
pub fn int64_schema() -> Value {
    json!({ "type": "string", "format": "int64", "pattern": "^-?(0|[1-9][0-9]*)$" })
}

/// The success envelope (`{ success, data, traceId? }`) around `data`, for applications that turn it on.
pub fn envelope_schema(data: Value) -> Value {
    json!({
        "type": "object",
        "required": ["success", "data"],
        "properties": { "success": { "type": "boolean", "const": true }, "data": data, "traceId": { "type": "string" } }
    })
}

const METHODS: [&str; 8] = [
    "get", "put", "post", "delete", "options", "head", "patch", "trace",
];
const TYPES: [ErrorType; 7] = [
    ErrorType::Validation,
    ErrorType::Unauthorized,
    ErrorType::Forbidden,
    ErrorType::NotFound,
    ErrorType::Conflict,
    ErrorType::Business,
    ErrorType::Unexpected,
];

/// Documents the errors every Tars service answers: the `HttpProblem` schema once in the components and, on every
/// operation, a response per status as `application/problem+json`. A status an operation already declares is kept.
/// `statuses` empty means one per error type (400, 401, 403, 404, 409, 422, 500).
pub fn with_tars_errors(document: &mut Value, statuses: &[u16]) {
    let mut statuses: Vec<u16> = if statuses.is_empty() {
        TYPES.iter().map(|t| t.status()).collect()
    } else {
        statuses.to_vec()
    };
    statuses.sort_unstable();
    statuses.dedup();
    let Some(root) = document.as_object_mut() else {
        return;
    };
    let schemas = root.entry("components").or_insert_with(|| json!({}));
    if let Some(schemas) = schemas
        .as_object_mut()
        .map(|c| c.entry("schemas").or_insert_with(|| json!({})))
    {
        if let Some(schemas) = schemas.as_object_mut() {
            schemas.entry("HttpProblem").or_insert_with(problem_schema);
        }
    }
    let content = json!({ "application/problem+json": { "schema": { "$ref": "#/components/schemas/HttpProblem" } } });
    let Some(paths) = root.get_mut("paths").and_then(Value::as_object_mut) else {
        return;
    };
    for item in paths.values_mut() {
        for method in METHODS {
            let Some(operation) = item.get_mut(method).and_then(Value::as_object_mut) else {
                continue;
            };
            let responses = operation.entry("responses").or_insert_with(|| json!({}));
            let Some(responses) = responses.as_object_mut() else {
                continue;
            };
            for status in &statuses {
                let title = ProblemDetails::for_status(*status, None).title;
                responses
                    .entry(status.to_string())
                    .or_insert_with(|| json!({ "description": title, "content": content }));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn documents_the_errors_on_every_operation_and_keeps_declared_ones() {
        let mut doc = json!({
            "openapi": "3.1.0",
            "paths": { "/orders": { "get": { "responses": { "404": { "description": "Mine" } } }, "parameters": [] } }
        });
        with_tars_errors(&mut doc, &[]);
        let responses = &doc["paths"]["/orders"]["get"]["responses"];
        assert_eq!(responses.as_object().unwrap().len(), 7);
        assert_eq!(responses["404"]["description"], "Mine");
        assert_eq!(responses["409"]["description"], "Conflict");
        assert_eq!(
            responses["400"]["content"]["application/problem+json"]["schema"]["$ref"],
            "#/components/schemas/HttpProblem"
        );
        assert_eq!(
            doc["components"]["schemas"]["HttpProblem"],
            problem_schema()
        );
    }
}
