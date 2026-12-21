//! spec/conformance/scim.json, and the endpoints end to end.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use chrono::Utc;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::sync::Arc;
use tars_conformance::{cases, vectors};
use tars_scim::*;
use tower::ServiceExt;

#[test]
fn filters_parse_into_the_spec_tree() {
    let v = vectors("scim");
    for case in cases(&v, "filters") {
        let filter = case["filter"].as_str().unwrap();
        let tree = parse_filter(filter).unwrap_or_else(|e| panic!("{filter}: {e}"));
        assert_eq!(tree.to_json(), case["tree"], "{filter}");
    }
    for case in cases(&v, "invalidFilters") {
        let error = parse_filter(case["filter"].as_str().unwrap()).unwrap_err();
        assert_eq!(
            (error.status, error.scim_type.as_deref()),
            (400, Some("invalidFilter")),
            "{}",
            case["reason"]
        );
    }
}

fn without_meta(mut json: Value) -> Value {
    json.as_object_mut().unwrap().shift_remove("meta");
    json
}

#[test]
fn patches() {
    let v = vectors("scim");
    let now = Utc::now();
    for case in cases(&v, "patches") {
        let request = json!({ "schemas": [PATCH_OP], "Operations": case["operations"] });
        let result = match case["resource"].as_str().unwrap() {
            "user" => {
                let json = user_json(&to_user(&v["user"], "u1", now, now).unwrap(), None, &[]);
                apply_patch(&json, &request, Kind::User)
                    .and_then(|p| to_user(&p, "u1", now, now))
                    .map(|u| user_json(&u, None, &[]))
            }
            _ => {
                let json = group_json(&to_group(&v["group"], "g1", now, now).unwrap(), None);
                apply_patch(&json, &request, Kind::Group)
                    .and_then(|p| to_group(&p, "g1", now, now))
                    .map(|g| group_json(&g, None))
            }
        };
        let reason = case["reason"].as_str().unwrap();
        match &case["result"] {
            Value::Null => {
                let e = result.unwrap_err();
                assert_eq!(json!(e.status.to_string()), case["status"], "{reason}");
                assert_eq!(
                    e.scim_type.as_deref(),
                    case["scimType"].as_str(),
                    "{reason}"
                );
            }
            expected => assert_eq!(
                &without_meta(result.unwrap_or_else(|e| panic!("{reason}: {e}"))),
                expected,
                "{reason}"
            ),
        }
    }
}

#[test]
fn filters_match_case_insensitively_except_ids() {
    let user = json!({ "id": "U1", "userName": "Ana@Example.com", "emails": [{ "value": "ana@example.com", "type": "work" }] });
    let hit = |f: &str| matches(&parse_filter(f).unwrap(), &user, Kind::User);
    assert!(hit("userName eq \"ana@example.com\""));
    assert!(hit(
        "emails[type eq \"work\" and value co \"@example.com\"]"
    ));
    assert!(hit("emails co \"example.com\""));
    assert!(!hit("id eq \"u1\""));
    assert!(hit("not (title pr) and id eq \"U1\""));
    assert!(check_filter(&parse_filter("nope eq 1").unwrap(), Kind::User).is_err());
}

async fn call(
    app: &axum::Router,
    method: &str,
    uri: &str,
    body: Option<Value>,
    scopes: &[&str],
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", "id.example");
    if let Some(b) = &body {
        request = request
            .header("content-type", CONTENT_TYPE)
            .header("content-length", b.to_string().len());
    }
    let mut request = request
        .body(body.map_or(Body::empty(), |b| Body::from(b.to_string())))
        .unwrap();
    if !scopes.is_empty() {
        let claims = tars_identity::Claims(
            json!({ "sub": "entra", "client_id": "entra", "scope": scopes.join(" ") })
                .as_object()
                .unwrap()
                .clone(),
        );
        request
            .extensions_mut()
            .insert(tars_user_context::User::from_claims(claims));
    }
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn endpoints() {
    let service = Arc::new(ScimService::new(
        Arc::new(MemoryScimStore::default()),
        Arc::new(MemoryScimStore::default()),
    ));
    let app = axum::Router::new().nest("/scim/v2", service.router("scim"));

    assert_eq!(
        call(&app, "GET", "/scim/v2/Users", None, &[]).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        call(&app, "GET", "/scim/v2/Users", None, &["other"])
            .await
            .0,
        StatusCode::FORBIDDEN
    );

    let ana =
        json!({ "schemas": [USER], "userName": "ana@example.com", "active": "True", "ignored": 1 });
    let (status, created) =
        call(&app, "POST", "/scim/v2/Users", Some(ana.clone()), &["scim"]).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(created["active"], true);
    assert!(created.get("ignored").is_none());
    let id = created["id"].as_str().unwrap().to_owned();
    assert_eq!(
        created["meta"]["location"],
        format!("http://id.example/scim/v2/Users/{id}")
    );

    let (status, conflict) = call(
        &app,
        "POST",
        "/scim/v2/Users",
        Some(json!({ "userName": "ANA@example.com" })),
        &["scim"],
    )
    .await;
    assert_eq!(
        (
            status,
            conflict["scimType"].as_str(),
            conflict["status"].as_str()
        ),
        (StatusCode::CONFLICT, Some("uniqueness"), Some("409"))
    );

    let group = json!({ "displayName": "Engineering", "members": [{ "value": id }] });
    assert_eq!(
        call(&app, "POST", "/scim/v2/Groups", Some(group), &["scim"])
            .await
            .0,
        StatusCode::CREATED
    );
    let (_, user) = call(
        &app,
        "GET",
        &format!("/scim/v2/Users/{id}"),
        None,
        &["scim"],
    )
    .await;
    assert_eq!(user["groups"][0]["display"], "Engineering");

    let (status, list) = call(
        &app,
        "GET",
        "/scim/v2/Users?filter=userName%20eq%20%22ANA%40example.com%22",
        None,
        &["scim"],
    )
    .await;
    assert_eq!(
        (status, list["totalResults"].as_u64()),
        (StatusCode::OK, Some(1))
    );
    let (status, bad) = call(
        &app,
        "GET",
        "/scim/v2/Users?filter=userName%20eq",
        None,
        &["scim"],
    )
    .await;
    assert_eq!(
        (status, bad["scimType"].as_str()),
        (StatusCode::BAD_REQUEST, Some("invalidFilter"))
    );

    let patch = json!({ "schemas": [PATCH_OP], "Operations": [{ "op": "replace", "path": "active", "value": false }] });
    let (_, patched) = call(
        &app,
        "PATCH",
        &format!("/scim/v2/Users/{id}"),
        Some(patch),
        &["scim"],
    )
    .await;
    assert_eq!(patched["active"], false);

    assert_eq!(
        call(
            &app,
            "DELETE",
            &format!("/scim/v2/Users/{id}"),
            None,
            &["scim"]
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    let (status, missing) = call(
        &app,
        "GET",
        &format!("/scim/v2/Users/{id}"),
        None,
        &["scim"],
    )
    .await;
    assert_eq!(
        (status, missing.get("scimType")),
        (StatusCode::NOT_FOUND, None)
    );

    let (_, config) = call(
        &app,
        "GET",
        "/scim/v2/ServiceProviderConfig",
        None,
        &["scim"],
    )
    .await;
    assert_eq!(config["filter"]["maxResults"], 1000);
    let (_, schemas) = call(&app, "GET", "/scim/v2/Schemas", None, &["scim"]).await;
    assert_eq!(schemas["totalResults"], 3);
}
