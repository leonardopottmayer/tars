use crate::hub::{RealtimeConnection, RealtimeHub, Replay};
use crate::wire::*;
use axum::body::Body;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{MethodRouter, get};
use chrono::Utc;
use futures::future::{BoxFuture, Either};
use std::collections::{HashSet, VecDeque};
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tars_core::{ErrorType, ProblemDetails, TarsError, codes};
use tars_http::HttpError;
use tars_user_context::User;
use tokio::time::{Instant, Sleep, sleep, sleep_until};

/// Called once a connection is admitted, before it starts, with its user, tenant and context as the current ones:
/// join it to groups here. An error refuses the connection with its status.
pub type OnConnect =
    Arc<dyn Fn(RealtimeConnection) -> BoxFuture<'static, Result<(), TarsError>> + Send + Sync>;

/// How an endpoint admits connections (spec/realtime.md, "Opening a connection"). Put it behind `TarsHttpLayer`,
/// `UserContextLayer` and (multitenant) `TenantLayer`: it reads the user, tenant and context they set. A token in the
/// query string is never read.
#[derive(Clone)]
pub struct RealtimeEndpoint {
    hub: RealtimeHub,
    allow_anonymous: bool,
    on_connect: Option<OnConnect>,
}

/// Who the connection is, fixed for its life.
#[derive(Clone)]
struct Scope {
    context: Option<tars_context::Context>,
    user: Option<User>,
    tenant: Option<String>,
}

impl Scope {
    fn current() -> Self {
        Self {
            context: tars_context::current(),
            user: tars_user_context::current_user(),
            tenant: tars_multitenancy::current_tenant(),
        }
    }

    /// Runs `future` with the connection's context, user and tenant as the current ones.
    async fn within<F: Future>(&self, future: F) -> F::Output {
        let f = match self.tenant.clone() {
            Some(t) => Either::Left(tars_multitenancy::scope(t, future)),
            None => Either::Right(future),
        };
        let f = match self.user.clone() {
            Some(u) => Either::Left(tars_user_context::scope(u, f)),
            None => Either::Right(f),
        };
        match self.context.clone() {
            Some(c) => tars_context::scope(c, f).await,
            None => f.await,
        }
    }

    /// When the access token expires (`exp`), or never.
    fn expiry(&self) -> Pin<Box<Sleep>> {
        let exp = self
            .user
            .as_ref()
            .and_then(|u| u.claims.0.get("exp"))
            .and_then(|v| v.as_i64());
        let left = exp.map_or(Duration::from_secs(365 * 86400), |exp| {
            Duration::from_secs(exp.saturating_sub(Utc::now().timestamp()).max(0) as u64)
        });
        Box::pin(sleep_until(Instant::now() + left))
    }
}

/// Removes the connection from the hub when the stream or socket ends.
struct Guard(RealtimeConnection);

impl Drop for Guard {
    fn drop(&mut self) {
        self.0.close();
    }
}

type Admitted = (
    Scope,
    RealtimeConnection,
    tokio::sync::mpsc::Receiver<RealtimeMessage>,
);

impl RealtimeEndpoint {
    pub fn new(hub: RealtimeHub) -> Self {
        Self {
            hub,
            allow_anonymous: false,
            on_connect: None,
        }
    }

    /// Lets in connections without a user. Default off: `401 Tars.Unauthorized`.
    pub fn allow_anonymous(mut self) -> Self {
        self.allow_anonymous = true;
        self
    }

    pub fn on_connect<F, Fut>(mut self, on_connect: F) -> Self
    where
        F: Fn(RealtimeConnection) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<(), TarsError>> + Send + 'static,
    {
        self.on_connect = Some(Arc::new(move |c| Box::pin(on_connect(c))));
        self
    }

    async fn admit(&self) -> Result<Admitted, TarsError> {
        self.hub
            .start()
            .await
            .map_err(|e| TarsError::unexpected(codes::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let scope = Scope::current();
        if scope.user.is_none() && !self.allow_anonymous {
            return Err(TarsError::of(ErrorType::Unauthorized).with_code(codes::UNAUTHORIZED));
        }
        let (connection, receiver) = self.hub.connect(
            scope.tenant.clone(),
            scope.user.as_ref().map(|u| u.id.clone()),
        );
        if let Some(on_connect) = &self.on_connect {
            if let Err(error) = scope.within(on_connect(connection.clone())).await {
                connection.close();
                return Err(error);
            }
        }
        Ok((scope, connection, receiver))
    }

    /// `GET` route serving Server-Sent Events: `.route("/events", endpoint.sse())`.
    pub fn sse<S: Clone + Send + Sync + 'static>(&self) -> MethodRouter<S> {
        let endpoint = self.clone();
        get(move |headers: HeaderMap| {
            let endpoint = endpoint.clone();
            async move { endpoint.open_event_stream(&headers).await }
        })
    }

    async fn open_event_stream(&self, headers: &HeaderMap) -> Response {
        let (scope, connection, receiver) = match self.admit().await {
            Ok(admitted) => admitted,
            Err(error) => return HttpError::from(error).into_response(),
        };
        let mut frames = VecDeque::from([sse_open(self.hub.options().retry_ms)]);
        let mut replayed = HashSet::new();
        if let Some(last) = headers
            .get("last-event-id")
            .and_then(|v| v.to_str().ok())
            .filter(|v| !v.is_empty())
        {
            match self.hub.replay(&connection, last) {
                Replay::Reset { newest_id } => {
                    frames.push_back(sse_reset_frame(newest_id.as_deref(), Utc::now()))
                }
                Replay::Messages(messages) => {
                    for m in messages {
                        frames.push_back(sse_frame(&m));
                        replayed.insert(m.id);
                    }
                }
            }
        }
        let state = SseState {
            frames,
            replayed,
            expiry: scope.expiry(),
            receiver,
            heartbeat: self.hub.options().heartbeat,
            _guard: Guard(connection),
        };
        let stream = futures::stream::unfold(state, |mut s| async move {
            if let Some(frame) = s.frames.pop_front() {
                return Some((Ok::<_, Infallible>(frame), s));
            }
            loop {
                tokio::select! {
                    message = s.receiver.recv() => match message {
                        Some(m) if s.replayed.remove(&m.id) => continue,
                        Some(m) => return Some((Ok(sse_frame(&m)), s)),
                        None => return None,
                    },
                    _ = sleep(s.heartbeat) => return Some((Ok(SSE_HEARTBEAT.to_owned()), s)),
                    _ = &mut s.expiry => return None,
                }
            }
        });
        let mut response = Body::from_stream(stream).into_response();
        let h = response.headers_mut();
        h.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/event-stream"),
        );
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        h.insert("x-accel-buffering", HeaderValue::from_static("no"));
        response
    }

    /// `GET` route serving WebSocket with the `tars.v1` subprotocol: `.route("/ws", endpoint.websocket())`.
    pub fn websocket<S: Clone + Send + Sync + 'static>(&self) -> MethodRouter<S> {
        let endpoint = self.clone();
        get(move |upgrade: WebSocketUpgrade, headers: HeaderMap| {
            let endpoint = endpoint.clone();
            async move { endpoint.open_websocket(upgrade, &headers).await }
        })
    }

    async fn open_websocket(&self, upgrade: WebSocketUpgrade, headers: &HeaderMap) -> Response {
        let offered: Vec<&str> = headers
            .get_all(header::SEC_WEBSOCKET_PROTOCOL)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .collect();
        if !offered.is_empty() && !offered.contains(&SUBPROTOCOL) {
            let mut problem =
                ProblemDetails::from_error(&TarsError::of(ErrorType::Validation), None);
            problem.code = codes::HTTP_ERROR.into();
            problem.detail = Some(format!("The subprotocol must be {SUBPROTOCOL}."));
            problem.status = StatusCode::BAD_REQUEST.as_u16();
            return HttpError::Problem(Box::new(problem)).into_response();
        }
        let (scope, connection, receiver) = match self.admit().await {
            Ok(admitted) => admitted,
            Err(error) => return HttpError::from(error).into_response(),
        };
        let hub = self.hub.clone();
        upgrade
            .protocols([SUBPROTOCOL])
            .on_upgrade(move |socket| run_socket(socket, hub, scope, connection, receiver))
    }
}

struct SseState {
    frames: VecDeque<String>,
    replayed: HashSet<String>,
    expiry: Pin<Box<Sleep>>,
    receiver: tokio::sync::mpsc::Receiver<RealtimeMessage>,
    heartbeat: Duration,
    _guard: Guard,
}

fn close(code: u16) -> Message {
    Message::Close(Some(CloseFrame {
        code,
        reason: "".into(),
    }))
}

async fn run_socket(
    mut socket: WebSocket,
    hub: RealtimeHub,
    scope: Scope,
    connection: RealtimeConnection,
    mut receiver: tokio::sync::mpsc::Receiver<RealtimeMessage>,
) {
    let _guard = Guard(connection.clone());
    let mut expiry = scope.expiry();
    let mut ping = tokio::time::interval(hub.options().heartbeat);
    ping.tick().await;
    let mut unanswered = 0;
    loop {
        let outgoing = tokio::select! {
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Text(text))) if text.len() > hub.options().max_message_bytes => Some(close(1009)),
                // ponytail: requests are handled one at a time, and messages wait meanwhile. Spawn per request if
                // handlers are slow.
                Some(Ok(Message::Text(text))) => match scope.within(hub.handle(text.as_str(), &connection)).await {
                    Some(reply) => {
                        if socket.send(Message::Text(reply.into())).await.is_err() {
                            break;
                        }
                        continue;
                    }
                    None => continue,
                },
                Some(Ok(Message::Binary(_))) => Some(close(1003)),
                Some(Ok(Message::Pong(_))) => {
                    unanswered = 0;
                    continue;
                }
                Some(Ok(Message::Ping(_))) => continue,
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => None,
            },
            message = receiver.recv() => match message {
                Some(m) => {
                    if socket.send(Message::Text(to_json(&m).into())).await.is_err() {
                        break;
                    }
                    continue;
                }
                None => Some(close(if connection.is_behind() { 1013 } else { 1000 })),
            },
            _ = ping.tick() => {
                if unanswered >= 2 {
                    None
                } else {
                    unanswered += 1;
                    if socket.send(Message::Ping(Default::default())).await.is_err() {
                        break;
                    }
                    continue;
                }
            },
            _ = &mut expiry => Some(close(4401)),
        };
        if let Some(frame) = outgoing {
            let _ = socket.send(frame).await;
        }
        break;
    }
}
