//! Tars core: errors as the spec names them (`spec/http-responses.md`), Problem Details (RFC 9457) and decimal
//! strings (`spec/json.md`). No I/O, no framework: every other Tars crate builds on these.

mod decimal;
mod error;
mod problem;

pub use decimal::{decimal_eq, is_decimal};
pub use error::{ErrorType, FieldError, TarsError, codes, is_error_code};
pub use problem::{ProblemDetails, reason_phrase};

/// `Result` with a [`TarsError`].
pub type Result<T, E = TarsError> = std::result::Result<T, E>;
