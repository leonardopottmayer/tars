//! Against a fake Generative Language API: each test queues answers and reads what the client sent.

use axum::body::Body;
use axum::http::{HeaderMap, Response, Uri};
use futures::StreamExt;
use serde_json::{Map, Value, json};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tars_ai::*;
use tars_ai_gemini::*;

#[derive(Default)]
struct Fake {
    answers: Mutex<VecDeque<Response<Body>>>,
    requests: Mutex<Vec<(String, Option<String>, Value)>>,
}

fn reply(body: Value, status: u16) -> Response<Body> {
    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}
fn sse(events: &[Value]) -> Response<Body> {
    let text: String = events
        .iter()
        .map(|e| format!("data: {e}\r\n\r\n"))
        .collect();
    // Split mid-event, as a real stream may.
    let (a, b) = text.split_at(7);
    let chunks = futures::stream::iter([Ok::<_, std::io::Error>(a.to_owned()), Ok(b.to_owned())]);
    Response::builder()
        .header("content-type", "text/event-stream")
        .body(Body::from_stream(chunks))
        .unwrap()
}

async fn fake() -> (Arc<Fake>, String) {
    let state = Arc::new(Fake::default());
    let shared = state.clone();
    let app = axum::Router::new().fallback(move |uri: Uri, headers: HeaderMap, body: String| {
        let state = shared.clone();
        async move {
            let key = headers
                .get("x-goog-api-key")
                .map(|v| v.to_str().unwrap().to_owned());
            let body = serde_json::from_str(&body).unwrap_or(Value::Null);
            state
                .requests
                .lock()
                .unwrap()
                .push((uri.to_string(), key, body));
            state
                .answers
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| reply(json!({}), 500))
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (state, base)
}

fn options(base: &str) -> GeminiOptions {
    GeminiOptions {
        api_key: Some("default-key".into()),
        base_url: base.into(),
        retry_base_delay: Duration::from_millis(1),
        ..Default::default()
    }
}
fn request(model: &str, messages: Vec<ChatMessage>) -> ChatRequest {
    ChatRequest {
        model: model.into(),
        messages,
        ..Default::default()
    }
}
fn args(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

#[test]
fn moves_system_turns_and_sends_tools_temperature_reasoning_and_attachments() {
    let user = ChatMessage::user("Transcribe.").with_attachment(ChatAttachment {
        data: vec![1, 2, 3],
        mime_type: "audio/ogg".into(),
    });
    let wire = to_gemini_request(&ChatRequest {
        model: "m".into(),
        messages: vec![ChatMessage::system("Be brief."), user],
        tools: vec![ToolDefinition {
            name: "create_reminder".into(),
            description: "Creates a reminder.".into(),
            parameters: json!({ "type": "object" }),
        }],
        temperature: Some(0.0),
        reasoning: Some(ReasoningEffort::Low),
        api_key: None,
    });
    assert_eq!(
        wire,
        json!({
            "contents": [{ "role": "user", "parts": [{ "text": "Transcribe." }, { "inlineData": { "mimeType": "audio/ogg", "data": "AQID" } }] }],
            "tools": [{ "functionDeclarations": [{ "name": "create_reminder", "description": "Creates a reminder.", "parameters": { "type": "object" } }] }],
            "systemInstruction": { "parts": [{ "text": "Be brief." }] },
            "generationConfig": { "temperature": 0.0, "thinkingConfig": { "thinkingLevel": "low" } }
        })
    );
}

#[test]
fn pairs_tool_results_groups_parallel_ones_and_keeps_signatures() {
    let call = |name: &str, a: Value, signature: Option<&str>| ToolCall {
        name: name.into(),
        arguments: args(a),
        id: None,
        signature: signature.map(Into::into),
    };
    let assistant = ChatMessage {
        content: None,
        tool_calls: vec![
            call("a", json!({ "x": 1 }), Some("sig")),
            call("b", json!({}), None),
        ],
        ..ChatMessage::assistant("")
    };
    let wire = to_gemini_request(&request(
        "m",
        vec![
            ChatMessage::user("two things"),
            assistant,
            ChatMessage::tool("{\"ok\":true}"),
            ChatMessage::tool("plain text"),
        ],
    ));
    assert_eq!(
        wire["contents"].as_array().unwrap()[1..],
        [
            json!({ "role": "model", "parts": [{ "functionCall": { "name": "a", "args": { "x": 1 } }, "thoughtSignature": "sig" }, { "functionCall": { "name": "b", "args": {} } }] }),
            json!({ "role": "user", "parts": [
                { "functionResponse": { "name": "a", "response": { "result": { "ok": true } } } },
                { "functionResponse": { "name": "b", "response": { "result": "plain text" } } }
            ] })
        ]
    );
    let empty = ChatMessage {
        content: None,
        ..ChatMessage::assistant("")
    };
    assert_eq!(
        to_gemini_request(&request("m", vec![empty])),
        json!({ "contents": [{ "role": "model", "parts": [{ "text": "" }] }] })
    );
}

#[tokio::test]
async fn completes_with_prose_or_tool_calls_the_usage_and_the_right_key() {
    let (fake, base) = fake().await;
    fake.answers.lock().unwrap().extend([
        reply(json!({
            "candidates": [{ "content": { "parts": [{ "text": "On it." }, { "functionCall": { "name": "create_reminder", "args": { "title": "dentist" } }, "thoughtSignature": "s1" }] } }],
            "usageMetadata": { "promptTokenCount": 10, "candidatesTokenCount": 4, "cachedContentTokenCount": 2, "thoughtsTokenCount": 3 }
        }), 200),
        reply(json!({ "candidates": [{ "content": { "parts": [{ "text": "Hi" }] } }] }), 200),
    ]);
    let chat = GeminiChat::new(options(&base)).unwrap();
    let completion = chat
        .complete(request(
            "gemini-3-flash",
            vec![ChatMessage::user("remind me")],
        ))
        .await
        .unwrap();
    assert_eq!(completion.message.content.as_deref(), Some("On it."));
    assert_eq!(
        completion.tool_calls(),
        [ToolCall {
            name: "create_reminder".into(),
            arguments: args(json!({ "title": "dentist" })),
            id: None,
            signature: Some("s1".into())
        }]
    );
    assert_eq!(
        completion.usage,
        TokenUsage {
            prompt_tokens: 10,
            completion_tokens: 4,
            cached_prompt_tokens: 2,
            thinking_tokens: 3
        }
    );
    let mut users = request("m", vec![ChatMessage::user("hi")]);
    users.api_key = Some("users-key".into());
    let plain = chat.complete(users).await.unwrap();
    assert!(plain.tool_calls().is_empty() && plain.usage == TokenUsage::default());
    let requests = fake.requests.lock().unwrap();
    assert_eq!(
        (requests[0].0.as_str(), requests[0].1.as_deref()),
        (
            "/v1beta/models/gemini-3-flash:generateContent",
            Some("default-key")
        )
    );
    assert_eq!(requests[1].1.as_deref(), Some("users-key"));
}

#[tokio::test]
async fn streams_text_deltas_then_the_whole_completion() {
    let (fake, base) = fake().await;
    fake.answers.lock().unwrap().push_back(sse(&[
        json!({ "candidates": [{ "content": { "parts": [{ "text": "Hel" }] } }] }),
        json!({ "candidates": [{ "content": { "parts": [{ "text": "lo" }, { "functionCall": { "name": "x", "args": {} } }] } }], "usageMetadata": { "promptTokenCount": 5, "candidatesTokenCount": 2 } }),
    ]));
    let updates: Vec<_> = GeminiChat::new(options(&base))
        .unwrap()
        .stream(request("m", vec![ChatMessage::user("hi")]))
        .collect()
        .await;
    assert_eq!(
        fake.requests.lock().unwrap()[0].0,
        "/v1beta/models/m:streamGenerateContent?alt=sse"
    );
    assert_eq!(updates[0], Ok(ChatStreamUpdate::TextDelta("Hel".into())));
    assert_eq!(updates[1], Ok(ChatStreamUpdate::TextDelta("lo".into())));
    let Ok(ChatStreamUpdate::Completion(completion)) = &updates[2] else {
        panic!("{updates:?}")
    };
    assert_eq!(
        (
            completion.message.content.as_deref(),
            completion.tool_calls()[0].name.as_str()
        ),
        (Some("Hello"), "x")
    );
    assert_eq!(
        (
            completion.usage.prompt_tokens,
            completion.usage.completion_tokens
        ),
        (5, 2)
    );
}

#[tokio::test]
async fn classifies_failures_and_retries_transient_ones() {
    let (fake, base) = fake().await;
    let no_key = GeminiChat::new(GeminiOptions {
        base_url: base.clone(),
        ..Default::default()
    })
    .unwrap();
    let e = no_key.complete(request("m", vec![])).await.unwrap_err();
    assert!(e.permanent && e.provider == "gemini" && e.model.as_deref() == Some("m"));
    assert!(fake.requests.lock().unwrap().is_empty());

    let chat = GeminiChat::new(options(&base)).unwrap();
    fake.answers.lock().unwrap().push_back(reply(
        json!({ "error": { "message": "API key not valid." } }),
        400,
    ));
    let e = chat.complete(request("m", vec![])).await.unwrap_err();
    assert_eq!(
        (e.permanent, e.status, e.message.as_str()),
        (true, Some(400), "Gemini returned 400. API key not valid.")
    );

    let mut rate_limited = reply(json!({}), 429);
    rate_limited
        .headers_mut()
        .insert("retry-after", "0".parse().unwrap());
    let ok = reply(
        json!({ "candidates": [{ "content": { "parts": [{ "text": "ok" }] } }] }),
        200,
    );
    fake.answers
        .lock()
        .unwrap()
        .extend([reply(json!({}), 503), rate_limited, ok]);
    assert_eq!(
        chat.complete(request("m", vec![]))
            .await
            .unwrap()
            .message
            .content
            .as_deref(),
        Some("ok")
    );

    fake.requests.lock().unwrap().clear();
    fake.answers
        .lock()
        .unwrap()
        .extend((0..4).map(|_| reply(json!({}), 503)));
    let e = chat.complete(request("m", vec![])).await.unwrap_err();
    assert_eq!(
        (e.permanent, e.status, fake.requests.lock().unwrap().len()),
        (false, Some(503), 4)
    );

    let down = GeminiChat::new(GeminiOptions {
        max_retries: 1,
        ..options("http://127.0.0.1:1/")
    })
    .unwrap();
    let e = down.complete(request("m", vec![])).await.unwrap_err();
    assert!(
        !e.permanent && e.message.starts_with("Could not reach the Gemini endpoint"),
        "{e:?}"
    );

    assert!(
        GeminiChat::new(GeminiOptions {
            base_url: "/local".into(),
            ..Default::default()
        })
        .is_err()
    );
    assert!(
        GeminiChat::new(GeminiOptions {
            request_timeout: Duration::ZERO,
            ..Default::default()
        })
        .is_err()
    );
}

#[tokio::test]
async fn speech() {
    use base64::Engine;
    let pcm = base64::engine::general_purpose::STANDARD.encode([1u8, 0, 2, 0]);
    let (fake, base) = fake().await;
    let speech = GeminiSpeech::new(options(&base)).unwrap();
    let audio_reply = |mime: &str, data: &str| {
        reply(
            json!({ "candidates": [{ "content": { "parts": [{ "inlineData": { "mimeType": mime, "data": data } }] } }] }),
            200,
        )
    };
    fake.answers
        .lock()
        .unwrap()
        .push_back(audio_reply("audio/L16;codec=pcm;rate=16000", &pcm));
    let speak = |text: &str, voice: &str| SpeechRequest {
        model: "tts".into(),
        text: text.into(),
        voice: voice.into(),
        ..Default::default()
    };
    let audio = speech
        .synthesize(SpeechRequest {
            style: Some("calm".into()),
            language: Some("pt-BR".into()),
            ..speak("Olá", "Kore")
        })
        .await
        .unwrap();
    assert_eq!(
        fake.requests.lock().unwrap()[0].2,
        json!({
            "contents": [{ "role": "user", "parts": [{ "text": "### DIRECTOR'S NOTES\ncalm\n\n#### TRANSCRIPT\nOlá" }] }],
            "generationConfig": { "responseModalities": ["AUDIO"], "speechConfig": { "voiceConfig": { "prebuiltVoiceConfig": { "voiceName": "Kore" } }, "languageCode": "pt-BR" } }
        })
    );
    assert_eq!(
        (audio.mime_type.as_str(), audio.data.clone()),
        ("audio/wav", wav(&[1, 0, 2, 0], 16000))
    );
    assert_eq!(
        (&audio.data[..4], &audio.data[24..28], &audio.data[40..44]),
        (
            &b"RIFF"[..],
            &16000u32.to_le_bytes()[..],
            &4u32.to_le_bytes()[..]
        )
    );

    let whole = wav(&[9, 9], 24000);
    fake.answers.lock().unwrap().push_back(audio_reply(
        "audio/wav",
        &base64::engine::general_purpose::STANDARD.encode(&whole),
    ));
    assert_eq!(
        speech.synthesize(speak("x", "Puck")).await.unwrap().data,
        whole
    );

    let piece = |mime: &str| json!({ "candidates": [{ "content": { "parts": [{ "inlineData": { "mimeType": mime, "data": pcm } }] } }] });
    fake.answers
        .lock()
        .unwrap()
        .push_back(sse(&[piece("audio/L16;rate=24000"), piece("audio/L16")]));
    let chunks: Vec<_> = speech.stream(speak("x", "Puck")).collect().await;
    assert_eq!(
        chunks,
        vec![
            Ok(SpeechChunk {
                pcm: vec![1, 0, 2, 0],
                sample_rate: 24000
            });
            2
        ]
    );

    fake.answers.lock().unwrap().extend([
        reply(json!({ "candidates": [] }), 200),
        sse(&[json!({ "candidates": [] })]),
    ]);
    assert!(
        speech
            .synthesize(speak("x", "Kore"))
            .await
            .unwrap_err()
            .message
            .contains("carried no audio")
    );
    let chunks: Vec<_> = speech.stream(speak("x", "Kore")).collect().await;
    assert!(
        chunks[0]
            .as_ref()
            .unwrap_err()
            .message
            .contains("stream carried no audio")
    );

    assert_eq!(speech.voices().len(), 30);
    assert!(speech.voices().contains(&SpeechVoice {
        name: "Kore",
        gender: VoiceGender::Feminine,
        character: "firm"
    }));
    assert_eq!(
        (
            sample_rate("audio/L16;codec=pcm;rate=16000"),
            sample_rate("audio/L16")
        ),
        (16000, 24000)
    );
    assert_eq!(speech_prompt("hi", Some("  ")), "hi");
}
