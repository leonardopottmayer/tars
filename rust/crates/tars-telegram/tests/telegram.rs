use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, Uri};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tars_telegram::*;

const TOKEN: &str = "123456:secret-token";

/// A fake Bot API: each test sets the answer and reads what the client sent.
#[derive(Default)]
struct Fake {
    answer: Mutex<(u16, Vec<u8>)>,
    last: Mutex<(String, String, String)>,
}

impl Fake {
    fn answer(&self, status: u16, body: Value) {
        *self.answer.lock().unwrap() = (status, body.to_string().into_bytes());
    }
    fn path(&self) -> String {
        self.last.lock().unwrap().0.clone()
    }
    fn json(&self) -> Value {
        serde_json::from_str(&self.last.lock().unwrap().2).unwrap()
    }
}

async fn serve() -> (Arc<Fake>, String) {
    let fake = Arc::new(Fake::default());
    fake.answer(200, json!({ "ok": true, "result": true }));
    let app = Router::new().fallback(
        |State(fake): State<Arc<Fake>>, uri: Uri, headers: HeaderMap, body: Bytes| async move {
            let content_type = headers
                .get("content-type")
                .map_or("", |v| v.to_str().unwrap())
                .to_owned();
            *fake.last.lock().unwrap() = (
                uri.path().to_owned(),
                content_type,
                String::from_utf8_lossy(&body).into_owned(),
            );
            let (status, body) = fake.answer.lock().unwrap().clone();
            (StatusCode::from_u16(status).unwrap(), body)
        },
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(axum::serve(listener, app.with_state(fake.clone())).into_future());
    (fake, base)
}

fn bot(base: &str) -> BotApiClient {
    BotApiClient::new(TelegramBotOptions {
        api_base_url: base.into(),
        ..TelegramBotOptions::new(TOKEN)
    })
    .unwrap()
}

fn sent(id: i64) -> Value {
    json!({ "ok": true, "result": { "message_id": id, "date": 1_700_000_000, "chat": { "id": 7, "type": "private" } } })
}

#[tokio::test]
async fn sends_messages_and_voice() {
    let (fake, base) = serve().await;
    fake.answer(200, sent(42));
    let message = TelegramMessage {
        parse_mode: Some(ParseMode::MarkdownV2),
        reply_to_message_id: Some(3),
        keyboard: vec![
            vec![
                callback_button("Yes", "y").unwrap(),
                callback_button("No", "n").unwrap(),
            ],
            vec![link_button("Docs", "https://example.com/").unwrap()],
        ],
        ..TelegramMessage::new(7, "Pick one")
    };
    let result = bot(&base).send_message(&message).await.unwrap();
    assert_eq!(result.message_id, 42);
    assert_eq!(result.sent_at.timestamp(), 1_700_000_000);
    assert_eq!(fake.path(), format!("/bot{TOKEN}/sendMessage"));
    assert_eq!(
        fake.json(),
        json!({
            "chat_id": 7, "text": "Pick one", "parse_mode": "MarkdownV2", "reply_parameters": { "message_id": 3 },
            "reply_markup": { "inline_keyboard": [
                [{ "text": "Yes", "callback_data": "y" }, { "text": "No", "callback_data": "n" }],
                [{ "text": "Docs", "url": "https://example.com/" }]
            ] }
        })
    );
    let quiet = TelegramMessage {
        disable_notification: true,
        disable_link_preview: true,
        ..TelegramMessage::new("@news", "Hi")
    };
    bot(&base).send_message(&quiet).await.unwrap();
    assert_eq!(
        fake.json(),
        json!({ "chat_id": "@news", "text": "Hi", "disable_notification": true, "link_preview_options": { "is_disabled": true } })
    );

    fake.answer(200, sent(9));
    let voice = TelegramVoice {
        chat_id: 7.into(),
        audio: vec![1, 2, 3],
        duration_seconds: Some(2.2),
        caption: Some("note".into()),
    };
    bot(&base).send_voice(&voice).await.unwrap();
    let (path, content_type, body) = fake.last.lock().unwrap().clone();
    assert_eq!(path, format!("/bot{TOKEN}/sendVoice"));
    assert!(content_type.starts_with("multipart/form-data"));
    assert!(
        body.to_lowercase()
            .contains("name=\"voice\"; filename=\"voice.ogg\"\r\ncontent-type: audio/ogg")
    );
    assert!(body.contains("name=\"duration\"\r\n\r\n3\r\n"));
    assert!(body.contains("name=\"caption\"\r\n\r\nnote\r\n"));
}

#[tokio::test]
async fn classifies_failures_without_the_token() {
    let (fake, base) = serve().await;
    let send = || async {
        bot(&base)
            .send_message(&TelegramMessage::new(7, "x"))
            .await
            .unwrap_err()
    };
    fake.answer(
        403,
        json!({ "ok": false, "error_code": 403, "description": "Forbidden: bot was blocked" }),
    );
    let e = send().await;
    assert!(e.permanent && e.error_code == Some(403) && e.method == "sendMessage");
    fake.answer(
        429,
        json!({ "ok": false, "error_code": 429, "parameters": { "retry_after": 12 } }),
    );
    let e = send().await;
    assert!(!e.permanent && e.retry_after_seconds == Some(12));
    fake.answer(500, json!({ "ok": false, "error_code": 500 }));
    assert!(!send().await.permanent);
    *fake.answer.lock().unwrap() = (502, b"<html>Bad Gateway</html>".to_vec());
    let e = send().await;
    assert!(!e.permanent && e.error_code == Some(502));

    let down = bot("http://127.0.0.1:1");
    let e = down
        .send_message(&TelegramMessage::new(7, "x"))
        .await
        .unwrap_err();
    assert!(!e.permanent && !e.message.contains(TOKEN), "{}", e.message);
}

#[tokio::test]
async fn polls_answers_webhooks_and_downloads() {
    let (fake, base) = serve().await;
    fake.answer(200, json!({ "ok": true, "result": [
        { "update_id": 10, "message": { "message_id": 1, "date": 1_700_000_000, "chat": { "id": 7, "type": "private" },
          "from": { "id": 5, "first_name": "Ana" }, "text": "/start" } },
        { "update_id": 11, "callback_query": { "id": "cb", "from": { "id": 5, "is_bot": false }, "data": "y",
          "message": { "message_id": 2, "chat": { "id": 7, "type": "private" } } } }
    ] }));
    let updates = bot(&base).get_updates(10, 25).await.unwrap();
    assert_eq!(fake.json(), json!({ "offset": 10, "timeout": 25 }));
    assert_eq!(
        updates[0].message.as_ref().unwrap().text.as_deref(),
        Some("/start")
    );
    assert_eq!(
        updates[0]
            .message
            .as_ref()
            .unwrap()
            .from
            .as_ref()
            .unwrap()
            .first_name
            .as_deref(),
        Some("Ana")
    );
    let query = updates[1].callback_query.as_ref().unwrap();
    assert_eq!(
        (query.data.as_deref(), query.message_id),
        (Some("y"), Some(2))
    );

    fake.answer(200, json!({ "ok": true, "result": true }));
    bot(&base)
        .answer_callback_query("cb", Some("Done"))
        .await
        .unwrap();
    assert_eq!(
        fake.json(),
        json!({ "callback_query_id": "cb", "text": "Done" })
    );
    bot(&base)
        .set_webhook("https://app.example.com/telegram", "s3cr3t")
        .await
        .unwrap();
    assert_eq!(
        fake.json(),
        json!({ "url": "https://app.example.com/telegram", "secret_token": "s3cr3t" })
    );
    bot(&base).delete_webhook().await.unwrap();
    assert_eq!(fake.path(), format!("/bot{TOKEN}/deleteWebhook"));

    fake.answer(200, json!({ "ok": true, "result": {} }));
    let e = bot(&base).download_file("f").await.unwrap_err();
    assert!(e.permanent && e.method == "getFile");
}

#[test]
fn options_and_bots() {
    let err = |o: TelegramBotOptions| BotApiClient::new(o).err().unwrap().message;
    assert!(err(TelegramBotOptions::new(" ")).contains("token"));
    assert!(
        err(TelegramBotOptions {
            api_base_url: "/local".into(),
            ..TelegramBotOptions::new(TOKEN)
        })
        .contains("apiBaseUrl")
    );
    let bots = TelegramBots::new([
        ("default".to_owned(), TelegramBotOptions::new(TOKEN)),
        ("Assistant".to_owned(), TelegramBotOptions::new(TOKEN)),
    ])
    .unwrap();
    assert!(bots.get(None).is_ok() && bots.get(Some("assistant")).is_ok());
    assert!(bots.get(Some("notifications")).is_err());
}

#[test]
fn parses_media() {
    let message = |extra: Value| {
        let mut m = json!({ "message_id": 1, "date": 0, "chat": { "id": 7, "type": "group" } });
        m.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        parse_update(json!({ "update_id": 1, "message": m }))
            .unwrap()
            .message
            .unwrap()
    };
    let m = message(
        json!({ "caption": "look", "reply_to_message": { "message_id": 4 }, "media_group_id": "album" }),
    );
    assert_eq!(
        (
            m.text.as_deref(),
            m.reply_to_message_id,
            m.media_group_id.as_deref()
        ),
        (Some("look"), Some(4), Some("album"))
    );
    let voice = message(json!({ "voice": { "file_id": "v", "mime_type": "audio/ogg", "duration": 3, "file_size": 100 } }))
        .media
        .unwrap();
    assert_eq!(
        (voice.kind, voice.duration_seconds),
        (MediaKind::Voice, Some(3))
    );
    let photo = message(json!({ "photo": [{ "file_id": "small" }, { "file_id": "big" }] }))
        .media
        .unwrap();
    assert_eq!(
        (photo.kind, photo.file_id.as_str()),
        (MediaKind::Photo, "big")
    );
    assert_eq!(
        message(json!({ "video_note": { "file_id": "n" } }))
            .media
            .unwrap()
            .kind,
        MediaKind::VideoNote
    );
    assert!(message(json!({ "text": "hi" })).media.is_none());
}

#[test]
fn text_helpers() {
    for c in "_*[]()~`>#+-=|{}.!\\".chars() {
        assert_eq!(escape_markdown_v2(&c.to_string()), format!("\\{c}"));
    }
    assert_eq!(
        escape_markdown_v2("Regar as plantas (09:00) - urgente!"),
        "Regar as plantas \\(09:00\\) \\- urgente\\!"
    );
    assert_eq!(escape_markdown_v2("Bom dia 123 çãé"), "Bom dia 123 çãé");
    assert_eq!(escape_html("<b>a & b</b>"), "&lt;b&gt;a &amp; b&lt;/b&gt;");

    let cmd = |t: &str| parse_command(t).map(|c| (c.command, c.argument));
    assert_eq!(cmd("/Start"), Some(("start".into(), None)));
    assert_eq!(
        cmd("  /remind@my_bot  9am water "),
        Some(("remind".into(), Some("9am water".into())))
    );
    for text in ["", "   ", "hello", "not /a command", "/", "/@bot"] {
        assert_eq!(cmd(text), None, "{text:?}");
    }

    assert!(is_valid_secret_token(Some("s3cr3t"), Some("s3cr3t")));
    for (h, s) in [
        (None, Some("s")),
        (Some("s"), None),
        (Some(""), Some("")),
        (Some("a"), Some("b")),
    ] {
        assert!(!is_valid_secret_token(h, s));
    }

    assert!(callback_button("ok", &"a".repeat(64)).is_ok());
    assert!(
        callback_button("ok", &"ç".repeat(33))
            .unwrap_err()
            .message
            .contains("66 UTF-8 bytes")
    );
    assert!(
        callback_button(" ", "a")
            .unwrap_err()
            .message
            .contains("label")
    );
    let permanent: Vec<bool> = [Some(400), Some(403), Some(409), Some(429), Some(500), None]
        .into_iter()
        .map(is_permanent_telegram_error)
        .collect();
    assert_eq!(permanent, [true, true, true, false, false, false]);
}
