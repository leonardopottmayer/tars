use tars_conformance::vectors;
use tars_webhooks::*;

#[test]
fn standard_webhooks() {
    let file = vectors("webhooks");
    let sw = &file["standardWebhooks"];
    for c in sw["v1"].as_array().unwrap() {
        let key = SigningKey::v1(c["secret"].as_str().unwrap()).unwrap();
        assert_eq!(
            key.sign(
                c["id"].as_str().unwrap(),
                c["timestamp"].as_i64().unwrap(),
                c["body"].as_str().unwrap().as_bytes()
            ),
            c["signature"].as_str().unwrap(),
            "{}",
            c["reason"]
        );
    }
    for c in sw["v2a"].as_array().unwrap() {
        let key = SigningKey::v2a(
            c["privateKey"].as_str().unwrap(),
            c["endpointId"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(
            key.sign(
                c["id"].as_str().unwrap(),
                c["timestamp"].as_i64().unwrap(),
                c["body"].as_str().unwrap().as_bytes()
            ),
            c["signature"].as_str().unwrap(),
            "{}",
            c["reason"]
        );
        let trusted = TrustedKey::v2a(c["publicKey"].as_str().unwrap()).unwrap();
        let ts = c["timestamp"].as_i64().unwrap();
        WebhookVerifier::new(
            vec![trusted],
            Some(c["endpointId"].as_str().unwrap().into()),
        )
        .verify(
            c["id"].as_str(),
            Some(&ts.to_string()),
            c["signature"].as_str(),
            c["body"].as_str().unwrap().as_bytes(),
            ts,
        )
        .unwrap();
    }
    let v = &sw["verify"];
    let mut keys: Vec<TrustedKey> = v["secrets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| TrustedKey::v1(s.as_str().unwrap()).unwrap())
        .collect();
    keys.extend(
        v["publicKeys"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| TrustedKey::v2a(s.as_str().unwrap()).unwrap()),
    );
    let verifier = WebhookVerifier::new(keys, Some(v["endpointId"].as_str().unwrap().into()))
        .tolerance(v["toleranceSeconds"].as_i64().unwrap());
    for c in v["cases"].as_array().unwrap() {
        let h = &c["headers"];
        let got = verifier.verify(
            h["webhook-id"].as_str(),
            h["webhook-timestamp"].as_str(),
            h["webhook-signature"].as_str(),
            c["body"].as_str().unwrap().as_bytes(),
            v["now"].as_i64().unwrap(),
        );
        assert_eq!(
            got.err().map(|e| e.code().to_owned()).as_deref(),
            c["fails"].as_str(),
            "{}",
            c["reason"]
        );
    }
}

#[test]
fn digests_and_delivery() {
    let file = vectors("webhooks");
    for c in file["contentDigests"].as_array().unwrap() {
        assert_eq!(
            content_digest(
                c["algorithm"].as_str().unwrap(),
                c["body"].as_str().unwrap().as_bytes()
            )
            .as_deref(),
            c["value"].as_str()
        );
    }
    let d = &file["delivery"];
    assert_eq!(serde_json::json!(SCHEDULE), d["scheduleSeconds"]);
    assert_eq!(MAX_ATTEMPTS as u64, d["maxAttempts"].as_u64().unwrap());
    assert_eq!(TIMEOUT.as_secs(), d["timeoutSeconds"].as_u64().unwrap());
    for c in d["outcomes"].as_array().unwrap() {
        let want = match c["outcome"].as_str().unwrap() {
            "delivered" => Outcome::Delivered,
            "disable" => Outcome::Disable,
            _ => Outcome::Retry,
        };
        assert_eq!(outcome(c["status"].as_u64().map(|s| s as u16)), want, "{c}");
    }
    for c in d["nextAttempt"].as_array().unwrap() {
        let got = next_attempt(
            c["failedAttempt"].as_u64().unwrap() as u32,
            c["retryAfter"].as_str(),
            c["failedAt"].as_i64().unwrap_or(0),
        );
        assert_eq!(got, c["delaySeconds"].as_u64(), "{c}");
    }
}

#[tokio::test]
async fn delivers_a_signed_webhook() {
    let secret = generate_secret();
    let verifier = WebhookVerifier::new(vec![TrustedKey::v1(&secret).unwrap()], None);
    let app = axum::Router::new().route(
        "/hook",
        axum::routing::post(
            move |headers: axum::http::HeaderMap, body: axum::body::Bytes| async move {
                match verifier.verify_headers(&headers, &body) {
                    Ok(()) => axum::http::StatusCode::NO_CONTENT,
                    Err(_) => axum::http::StatusCode::UNAUTHORIZED,
                }
            },
        ),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/hook", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let body =
        br#"{"type":"orders.order-paid","version":1,"timestamp":"2026-12-17T13:05:00Z","data":{}}"#;
    let good = Endpoint {
        url: url.clone(),
        keys: vec![SigningKey::v1(&secret).unwrap()],
    };
    let sent = deliver(
        &client(),
        &good,
        "0193e9a2-6c1f-7b3a-9d2e-5f4c3b2a1908",
        body,
        1,
    )
    .await;
    assert_eq!(
        (sent.outcome, sent.status, sent.retry_in),
        (Outcome::Delivered, Some(204), None)
    );
    let bad = Endpoint {
        url,
        keys: vec![SigningKey::v1(&generate_secret()).unwrap()],
    };
    let sent = deliver(&client(), &bad, "x", body, 1).await;
    assert_eq!(
        (sent.outcome, sent.retry_in.map(|d| d.as_secs())),
        (Outcome::Retry, Some(5))
    );
}
