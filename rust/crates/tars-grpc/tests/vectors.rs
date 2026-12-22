use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use tars_conformance::{cases, vectors};
use tars_core::ProblemDetails;
use tars_grpc::{from_grpc_status, to_grpc_status};

#[test]
fn to_status() {
    let file = vectors("grpc");
    for case in cases(&file, "toStatus") {
        let mut problem = case["problem"].clone();
        problem["type"] = "about:blank".into();
        let problem: ProblemDetails = serde_json::from_value(problem).unwrap();
        let status = to_grpc_status(&problem);
        assert_eq!(
            status.code as i64,
            case["grpcCode"].as_i64().unwrap(),
            "{}",
            case["reason"]
        );
        assert_eq!(
            status.message,
            case["message"].as_str().unwrap(),
            "{}",
            case["reason"]
        );
        assert_eq!(
            STANDARD.encode(&status.details),
            case["details"].as_str().unwrap(),
            "{}",
            case["reason"]
        );
    }
}

#[test]
fn from_status() {
    let file = vectors("grpc");
    for case in cases(&file, "fromStatus") {
        let details = case["details"]
            .as_str()
            .map(|d| STANDARD.decode(d).unwrap());
        let error = from_grpc_status(
            case["grpcCode"].as_i64().unwrap() as i32,
            case["message"].as_str().unwrap(),
            details.as_deref(),
        );
        let expected = &case["error"];
        assert_eq!(
            error.code(),
            expected["code"].as_str().unwrap(),
            "{}",
            case["reason"]
        );
        assert_eq!(
            error.error_type.to_string(),
            expected["type"].as_str().unwrap(),
            "{}",
            case["reason"]
        );
        assert_eq!(
            error.detail.as_deref(),
            expected["detail"].as_str(),
            "{}",
            case["reason"]
        );
        let errors = serde_json::to_value(&error.errors).unwrap();
        assert_eq!(
            errors,
            expected
                .get("errors")
                .cloned()
                .unwrap_or(serde_json::json!([])),
            "{}",
            case["reason"]
        );
    }
}
