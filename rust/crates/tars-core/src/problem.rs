use crate::{FieldError, TarsError};
use serde::{Deserialize, Serialize};

/// An RFC 9457 Problem Details body with the Tars extensions (`code`, `errors`, `traceId`), as
/// spec/http-responses.md fixes it. Served with `Content-Type: application/problem+json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemDetails {
    #[serde(rename = "type")]
    pub type_uri: String,
    pub title: String,
    pub status: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance: Option<String>,
    pub code: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<FieldError>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trace_id: Option<String>,
}

impl ProblemDetails {
    /// The media type of a Problem Details body.
    pub const CONTENT_TYPE: &'static str = "application/problem+json";

    /// The body of `error`, answered at `instance` (the request path).
    pub fn from_error(error: &TarsError, instance: Option<&str>) -> Self {
        let status = error.status();
        Self {
            type_uri: "about:blank".into(),
            title: reason_phrase(status).into(),
            status,
            detail: error.detail.clone(),
            instance: instance.map(Into::into),
            code: error.code().into(),
            errors: error.errors.clone(),
            trace_id: None,
        }
    }

    /// A body for a status the framework answers by itself (405, 415...), with code `Tars.HttpError` unless the
    /// status belongs to an error type.
    pub fn for_status(status: u16, instance: Option<&str>) -> Self {
        let code = crate::ErrorType::from_status(status)
            .map_or(crate::codes::HTTP_ERROR, |t| t.default_code());
        Self {
            type_uri: "about:blank".into(),
            title: reason_phrase(status).into(),
            status,
            detail: None,
            instance: instance.map(Into::into),
            code: code.into(),
            errors: Vec::new(),
            trace_id: None,
        }
    }

    pub fn with_trace_id(mut self, trace_id: impl Into<String>) -> Self {
        self.trace_id = Some(trace_id.into());
        self
    }

    /// The error this body describes, read back from another service.
    pub fn to_error(&self) -> TarsError {
        let error_type =
            crate::ErrorType::from_status(self.status).unwrap_or(crate::ErrorType::Unexpected);
        TarsError {
            error_type,
            code: Some(self.code.clone()),
            detail: self.detail.clone(),
            errors: self.errors.clone(),
        }
    }
}

/// The reason phrase of an HTTP status, the `title` of an `about:blank` problem.
pub fn reason_phrase(status: u16) -> &'static str {
    match status {
        400 => "Bad Request",
        401 => "Unauthorized",
        402 => "Payment Required",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        406 => "Not Acceptable",
        408 => "Request Timeout",
        409 => "Conflict",
        410 => "Gone",
        411 => "Length Required",
        412 => "Precondition Failed",
        413 => "Content Too Large",
        414 => "URI Too Long",
        415 => "Unsupported Media Type",
        416 => "Range Not Satisfiable",
        417 => "Expectation Failed",
        421 => "Misdirected Request",
        422 => "Unprocessable Content",
        423 => "Locked",
        424 => "Failed Dependency",
        425 => "Too Early",
        426 => "Upgrade Required",
        428 => "Precondition Required",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        451 => "Unavailable For Legal Reasons",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        505 => "HTTP Version Not Supported",
        _ => "Error",
    }
}
