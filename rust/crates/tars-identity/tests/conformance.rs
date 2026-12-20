use std::time::Duration;
use tars_conformance::{cases, vectors};
use tars_identity::{
    Algorithm, Jwks, KeySource, SigningKey, TokenIssuer, TokenRequest, TokenVerifier,
    VerifierOptions,
};

#[tokio::test]
async fn token_vectors() {
    let file = vectors("tokens");
    let options = VerifierOptions {
        issuer: file["issuer"].as_str().unwrap().into(),
        audience: vec![file["audience"].as_str().unwrap().into()],
        algorithms: file["algorithms"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| Algorithm::parse(a.as_str().unwrap()).unwrap())
            .collect(),
        clock_skew: Duration::from_secs(file["clockSkewSeconds"].as_u64().unwrap()),
    };
    let jwks: Jwks = serde_json::from_value(file["jwks"].clone()).unwrap();
    let verifier = TokenVerifier::new(options, KeySource::Static(jwks));
    let now = file["now"].as_i64().unwrap();
    for case in cases(&file, "cases") {
        let result = verifier
            .verify_at(case["token"].as_str().unwrap(), now)
            .await;
        match case["sub"].as_str() {
            Some(sub) => assert_eq!(
                result.as_ref().map(|c| c.subject()),
                Ok(sub),
                "{}",
                case["reason"]
            ),
            None => assert!(result.is_err(), "{}", case["reason"]),
        }
    }
}

fn request() -> TokenRequest {
    TokenRequest {
        subject: "user-1".into(),
        client_id: "orders-web".into(),
        audience: vec!["orders-api".into()],
        scope: Some("read write".into()),
        tenant_key: Some("acme".into()),
        ..Default::default()
    }
}

#[tokio::test]
async fn issues_what_it_verifies() {
    let issuer = TokenIssuer::new("https://issuer.example", SigningKey::generate_es256("k1"));
    let token = issuer.issue(&request());
    let verifier = TokenVerifier::new(
        VerifierOptions::new("https://issuer.example", "orders-api"),
        KeySource::Static(issuer.jwks()),
    );
    let claims = verifier.verify(&token).await.unwrap();
    assert_eq!(
        (
            claims.subject(),
            claims.client_id(),
            claims.tenant_key(),
            claims.scopes()
        ),
        ("user-1", "orders-web", Some("acme"), vec!["read", "write"])
    );
    let jti = claims.get("jti").unwrap().as_str().unwrap();
    assert!(
        jti.len() == 32
            && jti
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    );

    let hs = TokenIssuer::new(
        "https://issuer.example",
        SigningKey::hs256(b"0123456789abcdef0123456789abcdef".to_vec()),
    );
    let hs_verifier = TokenVerifier::new(
        VerifierOptions {
            algorithms: vec![Algorithm::HS256],
            ..VerifierOptions::new("https://issuer.example", "orders-api")
        },
        KeySource::Secret(b"0123456789abcdef0123456789abcdef".to_vec()),
    );
    assert!(hs_verifier.verify(&hs.issue(&request())).await.is_ok());
    assert!(
        verifier.verify(&hs.issue(&request())).await.is_err(),
        "HS256 is not accepted by an ES256 verifier"
    );
}

#[tokio::test]
async fn discovers_keys_from_the_issuer() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let issuer = TokenIssuer::new(base.clone(), SigningKey::generate_es256("k1"));
    let app = tars_identity::discovery_router::<()>(&issuer);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let verifier = TokenVerifier::discovery(VerifierOptions::new(base, "orders-api"));
    assert_eq!(
        verifier
            .verify(&issuer.issue(&request()))
            .await
            .unwrap()
            .subject(),
        "user-1"
    );
}
