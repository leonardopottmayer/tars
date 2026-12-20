use serde::{Deserialize, Serialize};
use std::fmt;

/// The kind of failure, which alone decides the HTTP status (spec/http-responses.md, "Error types and status codes").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ErrorType {
    Validation,
    Unauthorized,
    Forbidden,
    NotFound,
    Conflict,
    Business,
    Unexpected,
}

impl ErrorType {
    /// The HTTP status every Tars service answers for this type.
    pub const fn status(self) -> u16 {
        match self {
            Self::Validation => 400,
            Self::Unauthorized => 401,
            Self::Forbidden => 403,
            Self::NotFound => 404,
            Self::Conflict => 409,
            Self::Business => 422,
            Self::Unexpected => 500,
        }
    }

    /// The name the spec uses: `not-found`, `business`...
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Validation => "validation",
            Self::Unauthorized => "unauthorized",
            Self::Forbidden => "forbidden",
            Self::NotFound => "not-found",
            Self::Conflict => "conflict",
            Self::Business => "business",
            Self::Unexpected => "unexpected",
        }
    }

    /// The type of an HTTP status, for errors read back from another service; `None` for a status no type has.
    pub const fn from_status(status: u16) -> Option<Self> {
        Some(match status {
            400 => Self::Validation,
            401 => Self::Unauthorized,
            403 => Self::Forbidden,
            404 => Self::NotFound,
            409 => Self::Conflict,
            422 => Self::Business,
            500 => Self::Unexpected,
            _ => return None,
        })
    }

    /// The framework code (`Tars.*`) used when an error of this type names none.
    pub const fn default_code(self) -> &'static str {
        match self {
            Self::Validation => codes::VALIDATION,
            Self::Unauthorized => codes::UNAUTHORIZED,
            Self::Forbidden => codes::FORBIDDEN,
            Self::NotFound => codes::NOT_FOUND,
            Self::Conflict => codes::CONFLICT,
            Self::Business => codes::BUSINESS,
            Self::Unexpected => codes::INTERNAL_SERVER_ERROR,
        }
    }
}

impl fmt::Display for ErrorType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Framework error codes, in the reserved `Tars.` area (spec/http-responses.md, "Error codes").
pub mod codes {
    pub const INTERNAL_SERVER_ERROR: &str = "Tars.InternalServerError";
    pub const VALIDATION: &str = "Tars.Validation";
    pub const UNAUTHORIZED: &str = "Tars.Unauthorized";
    pub const FORBIDDEN: &str = "Tars.Forbidden";
    pub const NOT_FOUND: &str = "Tars.NotFound";
    pub const CONFLICT: &str = "Tars.Conflict";
    pub const BUSINESS: &str = "Tars.Business";
    pub const HTTP_ERROR: &str = "Tars.HttpError";
    pub const PERMISSION_DENIED: &str = "Tars.PermissionDenied";
    pub const FEATURE_DISABLED: &str = "Tars.FeatureDisabled";
    pub const RATE_LIMITED: &str = "Tars.RateLimited";
    pub const TENANT_REQUIRED: &str = "Tars.TenantRequired";
    pub const TENANT_MISMATCH: &str = "Tars.TenantMismatch";
    pub const IDEMPOTENCY_KEY_MISSING: &str = "Tars.IdempotencyKeyMissing";
    pub const IDEMPOTENCY_KEY_INVALID: &str = "Tars.IdempotencyKeyInvalid";
    pub const IDEMPOTENCY_KEY_REUSED: &str = "Tars.IdempotencyKeyReused";
    pub const IDEMPOTENCY_IN_PROGRESS: &str = "Tars.IdempotencyInProgress";
}

/// Whether a code follows `Area.PascalCase`: `^[A-Z][A-Za-z0-9]*(\.[A-Z][A-Za-z0-9]*)+$`.
pub fn is_error_code(code: &str) -> bool {
    let mut segments = 0;
    for segment in code.split('.') {
        let mut chars = segment.chars();
        if !chars.next().is_some_and(|c| c.is_ascii_uppercase())
            || !chars.all(|c| c.is_ascii_alphanumeric())
        {
            return false;
        }
        segments += 1;
    }
    segments >= 2
}

/// One invalid field of a validation error.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldError {
    /// JSON Pointer to the field in the request body, as a URI fragment: `#/items/0/sku`.
    pub pointer: String,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl FieldError {
    pub fn new(pointer: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            pointer: pointer.into(),
            detail: detail.into(),
            code: None,
        }
    }

    pub fn with_code(mut self, code: impl Into<String>) -> Self {
        self.code = Some(code.into());
        self
    }
}

/// An error the application raises on purpose. The HTTP and gRPC crates answer it with the status of its type;
/// any other error becomes a 500 `Tars.InternalServerError` that reveals nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TarsError {
    pub error_type: ErrorType,
    /// `Area.Name`; `None` means the `Tars.*` code of the type.
    pub code: Option<String>,
    /// Human-readable. Never exception details.
    pub detail: Option<String>,
    pub errors: Vec<FieldError>,
}

impl TarsError {
    pub fn new(error_type: ErrorType, code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            error_type,
            code: Some(code.into()),
            detail: Some(detail.into()),
            errors: Vec::new(),
        }
    }

    /// An error of `error_type` with neither code nor detail.
    pub fn of(error_type: ErrorType) -> Self {
        Self {
            error_type,
            code: None,
            detail: None,
            errors: Vec::new(),
        }
    }

    pub fn not_found(code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self::new(ErrorType::NotFound, code, detail)
    }
    pub fn conflict(code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self::new(ErrorType::Conflict, code, detail)
    }
    pub fn business(code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self::new(ErrorType::Business, code, detail)
    }
    pub fn unauthorized(code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self::new(ErrorType::Unauthorized, code, detail)
    }
    pub fn forbidden(code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self::new(ErrorType::Forbidden, code, detail)
    }
    pub fn unexpected(code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self::new(ErrorType::Unexpected, code, detail)
    }
    /// A validation error with its field errors.
    pub fn validation(errors: Vec<FieldError>) -> Self {
        Self {
            errors,
            ..Self::of(ErrorType::Validation)
        }
    }

    pub fn with_code(mut self, code: impl Into<String>) -> Self {
        self.code = Some(code.into());
        self
    }
    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    /// The HTTP status of the error's type.
    pub fn status(&self) -> u16 {
        self.error_type.status()
    }

    /// The code, or the framework code of the type.
    pub fn code(&self) -> &str {
        self.code
            .as_deref()
            .unwrap_or(self.error_type.default_code())
    }
}

impl fmt::Display for TarsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({})", self.code(), self.error_type)?;
        if let Some(detail) = &self.detail {
            write!(f, ": {detail}")?;
        }
        Ok(())
    }
}

impl std::error::Error for TarsError {}
