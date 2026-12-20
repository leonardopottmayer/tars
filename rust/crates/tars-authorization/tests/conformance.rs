use tars_authorization::{Authorizer, Grants, MemoryGrantStore, covers, is_permission_key};
use tars_conformance::{cases, vectors};

fn strings(v: &serde_json::Value) -> Vec<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn keys() {
    let file = vectors("permission-keys");
    for case in cases(&file, "cases") {
        assert_eq!(
            is_permission_key(case["key"].as_str().unwrap()),
            case["valid"].as_bool().unwrap(),
            "{case}"
        );
    }
}

#[test]
fn matches_and_grants() {
    let file = vectors("permission-grants");
    for case in cases(&file, "matches") {
        assert_eq!(
            covers(
                case["pattern"].as_str().unwrap(),
                case["key"].as_str().unwrap()
            ),
            case["covers"].as_bool().unwrap(),
            "{case}"
        );
    }
    for case in cases(&file, "grants") {
        let grants = Grants {
            roles: strings(&case["roles"]),
            allow: strings(&case["allow"]),
            deny: strings(&case["deny"]),
        };
        for (key, expected) in case["expect"].as_object().unwrap() {
            assert_eq!(
                grants.is_granted(key),
                expected.as_bool().unwrap(),
                "{key} in {case}"
            );
        }
    }
}

#[tokio::test]
async fn require_answers_permission_denied() {
    let mut store = MemoryGrantStore::default();
    store.0.insert(
        "u1".into(),
        Grants {
            roles: vec!["orders.*".into()],
            ..Default::default()
        },
    );
    let auth = Authorizer::new(std::sync::Arc::new(store));
    assert!(auth.require("u1", "orders.items.read").await.is_ok());
    let error = auth.require("u2", "orders.items.read").await.unwrap_err();
    assert_eq!(
        (error.status(), error.code()),
        (403, "Tars.PermissionDenied")
    );
}
