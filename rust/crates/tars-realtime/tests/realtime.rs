use axum::Router;
use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::time::Duration;
use tars_conformance::{cases, vectors};
use tars_core::{TarsError, codes};
use tars_realtime::*;
use tokio_tungstenite::tungstenite::{self, client::IntoClientRequest};

fn message(v: &Value) -> RealtimeMessage {
    serde_json::from_value(v.clone()).unwrap()
}

/// A hub-side connection shaped as a vector's `connections` entry.
fn connection(hub: &RealtimeHub, v: &Value) -> RealtimeConnection {
    let (c, _rx) = hub.connect(
        v["tenant"].as_str().map(Into::into),
        v["user"].as_str().map(Into::into),
    );
    for g in v["groups"].as_array().unwrap() {
        c.join(g.as_str().unwrap());
    }
    c
}

#[test]
fn sse_frames() {
    let file = vectors("realtime");
    assert_eq!(sse_open(3000), file["sse"]["open"].as_str().unwrap());
    assert_eq!(SSE_HEARTBEAT, file["sse"]["heartbeat"].as_str().unwrap());
    for case in cases(&file["sse"], "messages") {
        assert_eq!(
            sse_frame(&message(&case["message"])),
            case["frame"].as_str().unwrap(),
            "{}",
            case["reason"]
        );
    }
}

#[test]
fn targets() {
    let file = vectors("realtime");
    let hub = RealtimeHub::builder().build();
    let connections: Vec<(String, RealtimeConnection)> = cases(&file["targets"], "connections")
        .iter()
        .map(|v| (v["id"].as_str().unwrap().to_owned(), connection(&hub, v)))
        .collect();
    for case in cases(&file["targets"], "cases") {
        let mut target: RealtimeTarget = serde_json::from_value(case["target"].clone()).unwrap();
        // The vectors name connections by their own ids; ours are UUIDs.
        if let Some(name) = target.connection.take() {
            target.connection = connections
                .iter()
                .find(|(n, _)| *n == name)
                .map(|(_, c)| c.id().to_owned());
        }
        let delivered: Vec<&str> = connections
            .iter()
            .filter(|(_, c)| c.matches(&target))
            .map(|(n, _)| n.as_str())
            .collect();
        let expected: Vec<&str> = case["delivered"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert_eq!(delivered, expected, "{}", case["target"]);
    }
}

#[test]
fn replay() {
    let file = vectors("realtime");
    let replay = &file["replay"];
    for case in cases(replay, "cases") {
        let hub = RealtimeHub::builder().build();
        for kept in case
            .get("kept")
            .unwrap_or(&replay["kept"])
            .as_array()
            .unwrap()
        {
            hub.deliver(serde_json::from_value(kept.clone()).unwrap());
        }
        let c = connection(&hub, &replay["connection"]);
        match hub.replay(&c, case["lastEventId"].as_str().unwrap()) {
            Replay::Messages(messages) => {
                let ids: Vec<&str> = messages.iter().map(|m| m.id.as_str()).collect();
                let sends: Vec<&str> = case["sends"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap())
                    .collect();
                assert_eq!(ids, sends, "{}", case["reason"]);
            }
            Replay::Reset { newest_id } => {
                assert_eq!(
                    newest_id.unwrap_or_default(),
                    case["reset"].as_str().unwrap(),
                    "{}",
                    case["reason"]
                );
            }
        }
    }
}

#[tokio::test]
async fn client_messages() {
    let file = vectors("realtime");
    let client = &file["clientMessages"];
    let mut builder = RealtimeHub::builder();
    for kind in client["handles"].as_array().unwrap() {
        builder = builder.handle(kind.as_str().unwrap(), |request, _| async move {
            let mut echoed = json!({ "type": request.kind });
            if let Some(id) = request.id {
                echoed["id"] = json!(id);
            }
            if let Some(data) = request.data {
                echoed["data"] = data;
            }
            Ok(echoed)
        });
    }
    let hub = builder.build();
    let (c, _rx) = hub.connect(None, None);
    for case in cases(client, "cases") {
        let text = case["text"].as_str().unwrap();
        // With an id, the ack carries the parsed request; without, check the parse directly.
        match case.get("request") {
            Some(request) => assert_eq!(&parse_request_json(text), request, "{text}"),
            None => {
                let reply: Value =
                    serde_json::from_str(&hub.handle(text, &c).await.unwrap()).unwrap();
                assert_eq!(reply["type"], "tars.error");
                assert_eq!(reply["error"]["code"], case["fails"], "{text}");
                assert!(reply["error"].get("instance").is_none());
            }
        }
    }
}

fn parse_request_json(text: &str) -> Value {
    let r = parse_request(text).unwrap();
    let mut v = json!({ "type": r.kind });
    if let Some(id) = r.id {
        v["id"] = json!(id);
    }
    if let Some(data) = r.data {
        v["data"] = data;
    }
    v
}

#[test]
fn backplane_text() {
    let file = vectors("realtime");
    for case in cases(&file, "backplane") {
        let envelope = RealtimeEnvelope {
            target: serde_json::from_value(case["target"].clone()).unwrap(),
            message: message(&case["message"]),
        };
        assert_eq!(to_backplane(&envelope), case["text"].as_str().unwrap());
        assert_eq!(
            from_backplane(case["text"].as_str().unwrap()).unwrap(),
            envelope
        );
    }
}

#[tokio::test]
async fn acks_and_handler_errors() {
    let hub = RealtimeHub::builder()
        .handle("chat.send-message", |r, c| async move {
            match r.data {
                Some(Value::Null) => Err(TarsError::not_found("Chat.RoomNotFound", "No room.")),
                _ => Ok(json!({ "by": c.user() })),
            }
        })
        .build();
    let (c, _rx) = hub.connect(None, Some("42".into()));
    let ack = hub
        .handle(r#"{"type":"chat.send-message","id":"c-17","data":{}}"#, &c)
        .await
        .unwrap();
    assert_eq!(
        ack,
        r#"{"type":"tars.ack","replyTo":"c-17","data":{"by":"42"}}"#
    );
    assert_eq!(
        hub.handle(r#"{"type":"chat.send-message"}"#, &c).await,
        None
    );
    let error: Value = serde_json::from_str(
        &hub.handle(r#"{"type":"chat.send-message","id":"x","data":null}"#, &c)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(
        (error["replyTo"].as_str(), error["error"]["status"].as_u64()),
        (Some("x"), Some(404))
    );
    assert_eq!(error["error"]["code"], "Chat.RoomNotFound");
}

async fn serve(endpoint: RealtimeEndpoint) -> String {
    let app = Router::new()
        .route("/events", endpoint.sse())
        .route("/ws", endpoint.websocket())
        .layer(tars_http::TarsHttpLayer::default());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    tokio::spawn(axum::serve(listener, app).into_future());
    address
}

#[tokio::test]
async fn refuses_anonymous_connections() {
    let address = serve(RealtimeEndpoint::new(RealtimeHub::builder().build())).await;
    let response = reqwest::get(format!("http://{address}/events"))
        .await
        .unwrap();
    assert_eq!(response.status(), 401);
    let body: Value = response.json().await.unwrap();
    assert_eq!(body["code"], codes::UNAUTHORIZED);
}

#[tokio::test]
async fn streams_events_and_replays() {
    let hub = RealtimeHub::builder().build();
    let address = serve(
        RealtimeEndpoint::new(hub.clone())
            .allow_anonymous()
            .on_connect(|c| async move {
                c.join("room-1");
                Ok(())
            }),
    )
    .await;
    let first = hub
        .publish(
            RealtimeTarget::everyone(),
            "orders.order-paid",
            json!({ "orderId": "1" }),
        )
        .await
        .unwrap();
    let mut response = reqwest::Client::new()
        .get(format!("http://{address}/events"))
        .header("last-event-id", "unknown")
        .send()
        .await
        .unwrap();
    assert_eq!(response.headers()["content-type"], "text/event-stream");
    assert_eq!(response.headers()["x-accel-buffering"], "no");
    let mut text = String::new();
    while !text.contains("tars.reset") {
        text.push_str(&String::from_utf8_lossy(
            &response.chunk().await.unwrap().unwrap(),
        ));
    }
    assert!(text.starts_with("retry: 3000\n\n"));
    assert!(
        text.contains(&format!("id: {}\nevent: tars.reset\n", first.id)),
        "{text}"
    );

    let live = hub
        .publish(
            RealtimeTarget::group("room-1"),
            "chat.message-sent",
            json!({ "text": "oi" }),
        )
        .await
        .unwrap();
    hub.publish(
        RealtimeTarget::group("room-2"),
        "chat.message-sent",
        json!({ "text": "no" }),
    )
    .await
    .unwrap();
    let chunk = String::from_utf8_lossy(&response.chunk().await.unwrap().unwrap()).into_owned();
    assert_eq!(chunk, sse_frame(&live));

    let mut replayed = reqwest::Client::new()
        .get(format!("http://{address}/events"))
        .header("last-event-id", first.id.as_str())
        .send()
        .await
        .unwrap();
    let mut text = String::new();
    while !text.contains(&live.id) {
        text.push_str(&String::from_utf8_lossy(
            &replayed.chunk().await.unwrap().unwrap(),
        ));
    }
    assert!(
        !text.contains("tars.reset") && !text.contains("\"no\""),
        "{text}"
    );
}

#[tokio::test]
async fn websocket_requests_and_pushes() {
    let hub = RealtimeHub::builder()
        .handle("chat.typing", |_, _| async { Ok(json!("ok")) })
        .build();
    let address = serve(RealtimeEndpoint::new(hub.clone()).allow_anonymous()).await;

    let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("sec-websocket-protocol", "other".parse().unwrap());
    let refused = tokio_tungstenite::connect_async(request).await.unwrap_err();
    assert!(matches!(refused, tungstenite::Error::Http(r) if r.status() == 400));

    let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("sec-websocket-protocol", "tars.v1".parse().unwrap());
    let (mut socket, response) = tokio_tungstenite::connect_async(request).await.unwrap();
    assert_eq!(response.headers()["sec-websocket-protocol"], "tars.v1");

    socket
        .send(tungstenite::Message::text(
            r#"{"type":"chat.typing","id":"1"}"#,
        ))
        .await
        .unwrap();
    let reply = socket.next().await.unwrap().unwrap();
    assert_eq!(
        reply.to_text().unwrap(),
        r#"{"type":"tars.ack","replyTo":"1","data":"ok"}"#
    );

    let pushed = hub
        .publish(
            RealtimeTarget::everyone(),
            "orders.order-paid",
            json!({ "orderId": "9" }),
        )
        .await
        .unwrap();
    let frame = socket.next().await.unwrap().unwrap();
    assert_eq!(frame.to_text().unwrap(), to_json(&pushed));

    socket
        .send(tungstenite::Message::binary(vec![1u8]))
        .await
        .unwrap();
    let closed = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(matches!(closed, tungstenite::Message::Close(Some(f)) if u16::from(f.code) == 1003));
}

#[tokio::test]
async fn a_connection_that_falls_behind_is_ended() {
    let hub = RealtimeHub::builder()
        .options(RealtimeOptions {
            max_queued_messages: 2,
            ..Default::default()
        })
        .build();
    let (c, mut rx) = hub.connect(None, None);
    for i in 0..3 {
        hub.publish(RealtimeTarget::everyone(), "orders.order-paid", json!(i))
            .await
            .unwrap();
    }
    assert!(c.is_behind());
    assert!(rx.recv().await.is_some() && rx.recv().await.is_some());
    assert!(rx.recv().await.is_none());
}
