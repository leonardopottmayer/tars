use axum::extract::rejection::JsonRejection;
use axum::extract::{FromRequest, Request};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::de::DeserializeOwned;
use tars_core::{ErrorType, FieldError, ProblemDetails, TarsError, codes};

/// What a handler returns as its error: a [`TarsError`] (answered with the status of its type), or a Problem Details
/// body for a status no error type has (415...). `?` converts a `TarsError`; anything else goes through
/// [`HttpError::internal`], a 500 `Tars.InternalServerError` that hides the cause.
#[derive(Debug)]
pub enum HttpError {
    Tars(TarsError),
    Problem(Box<ProblemDetails>),
}

impl HttpError {
    /// An unexpected failure: logged to stderr, answered without its details.
    pub fn internal(error: impl std::fmt::Display) -> Self {
        eprintln!("tars-http: unhandled error: {error}");
        Self::Tars(TarsError::of(ErrorType::Unexpected))
    }
}

impl From<TarsError> for HttpError {
    fn from(error: TarsError) -> Self {
        Self::Tars(error)
    }
}

impl IntoResponse for HttpError {
    fn into_response(self) -> Response {
        problem_response(match self {
            Self::Tars(error) => ProblemDetails::from_error(&error, None),
            Self::Problem(problem) => *problem,
        })
    }
}

/// A Problem Details response. [`crate::TarsHttpLayer`] fills `instance` (the request path) and, when configured,
/// `traceId` on the way out.
pub fn problem_response(problem: ProblemDetails) -> Response {
    let status = StatusCode::from_u16(problem.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let body = serde_json::to_vec(&problem).expect("problem details serialize");
    let mut response = (status, body).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static(ProblemDetails::CONTENT_TYPE),
    );
    response.extensions_mut().insert(problem);
    response
}

/// `axum::Json` whose failures are Problem Details: a body that doesn't match the type is 400 `Tars.Validation` with
/// a pointer to the field when serde names it; a missing JSON content type is 415 `Tars.HttpError`.
pub struct Json<T>(pub T);

impl<T: DeserializeOwned, S: Send + Sync> FromRequest<S> for Json<T> {
    type Rejection = HttpError;

    async fn from_request(request: Request, state: &S) -> Result<Self, Self::Rejection> {
        match axum::Json::<T>::from_request(request, state).await {
            Ok(axum::Json(value)) => Ok(Self(value)),
            Err(rejection) => Err(rejected(rejection)),
        }
    }
}

const DATA_ERROR_PREFIX: &str = "Failed to deserialize the JSON body into the target type: ";

fn rejected(rejection: JsonRejection) -> HttpError {
    match rejection {
        JsonRejection::JsonDataError(e) => {
            // "Failed to deserialize the JSON body into the target type: items[0].sku: invalid type ..."
            let text = e.body_text();
            let rest = text.strip_prefix(DATA_ERROR_PREFIX).unwrap_or(&text);
            let (pointer, detail) = match rest.split_once(": ") {
                Some((path, detail)) if !path.contains(' ') => (json_pointer(path), detail),
                _ => ("#".to_owned(), rest),
            };
            HttpError::Tars(
                TarsError::validation(vec![FieldError::new(pointer, detail)])
                    .with_detail("The request body is invalid."),
            )
        }
        JsonRejection::MissingJsonContentType(_) => {
            let mut problem = ProblemDetails::for_status(415, None);
            problem.detail = Some("Expected a JSON body (content-type: application/json).".into());
            HttpError::Problem(Box::new(problem))
        }
        other => HttpError::Tars(
            TarsError::of(ErrorType::Validation)
                .with_code(codes::VALIDATION)
                .with_detail(other.body_text()),
        ),
    }
}

/// `items[0].sku` to `#/items/0/sku`.
fn json_pointer(path: &str) -> String {
    let mut pointer = String::from("#");
    for part in path.split(['.', '[']) {
        let part = part.trim_end_matches(']');
        if !part.is_empty() {
            pointer.push('/');
            pointer.push_str(part);
        }
    }
    pointer
}

#[cfg(test)]
mod tests {
    #[test]
    fn json_pointers() {
        assert_eq!(super::json_pointer("items[0].sku"), "#/items/0/sku");
        assert_eq!(super::json_pointer("quantity"), "#/quantity");
    }
}
