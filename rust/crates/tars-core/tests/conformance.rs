//! spec/conformance: error-codes, http-error-status, json-decimals.

use tars_conformance::{cases, vectors};
use tars_core::{ErrorType, ProblemDetails, TarsError, decimal_eq, is_decimal, is_error_code};

#[test]
fn error_codes() {
    let file = vectors("error-codes");
    for case in cases(&file, "cases") {
        let code = case["code"].as_str().unwrap();
        assert_eq!(
            is_error_code(code),
            case["valid"].as_bool().unwrap(),
            "{code}"
        );
    }
}

#[test]
fn http_error_status() {
    let file = vectors("http-error-status");
    for case in cases(&file, "cases") {
        let error_type: ErrorType = serde_json::from_value(case["type"].clone()).unwrap();
        assert_eq!(
            u64::from(error_type.status()),
            case["status"].as_u64().unwrap()
        );
        assert_eq!(error_type.as_str(), case["type"].as_str().unwrap());
    }
}

#[test]
fn json_decimals() {
    let file = vectors("json-decimals");
    for case in cases(&file, "parse") {
        let value = case["value"].as_str().unwrap();
        assert_eq!(
            is_decimal(value),
            case["valid"].as_bool().unwrap(),
            "{value:?}"
        );
    }
    for case in cases(&file, "equal") {
        let (a, b) = (case["a"].as_str().unwrap(), case["b"].as_str().unwrap());
        assert_eq!(
            decimal_eq(a, b),
            case["equal"].as_bool().unwrap(),
            "{a} {b}"
        );
    }
}

#[test]
fn problem_details_shape() {
    let error = TarsError::validation(vec![
        tars_core::FieldError::new("#/quantity", "Must be positive.")
            .with_code("Orders.QuantityNotPositive"),
    ])
    .with_code("Orders.InvalidOrder")
    .with_detail("The order is invalid.");
    let body = serde_json::to_value(
        ProblemDetails::from_error(&error, Some("/orders")).with_trace_id("4bf9"),
    )
    .unwrap();
    assert_eq!(
        body,
        serde_json::json!({
            "type": "about:blank", "title": "Bad Request", "status": 400, "detail": "The order is invalid.",
            "instance": "/orders", "code": "Orders.InvalidOrder",
            "errors": [{ "pointer": "#/quantity", "detail": "Must be positive.", "code": "Orders.QuantityNotPositive" }],
            "traceId": "4bf9"
        })
    );
    let unknown = serde_json::to_value(ProblemDetails::from_error(
        &TarsError::of(ErrorType::NotFound),
        None,
    ))
    .unwrap();
    assert_eq!(
        unknown,
        serde_json::json!({ "type": "about:blank", "title": "Not Found", "status": 404, "code": "Tars.NotFound" })
    );
}
