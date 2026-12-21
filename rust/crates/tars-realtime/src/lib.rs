//! Messages a service pushes to browsers and other clients over Server-Sent Events and WebSocket, shared between
//! instances through a backplane (spec/realtime.md). [`RealtimeHub`] publishes and delivers; [`RealtimeEndpoint`]
//! serves both transports on axum. The backplane and the store of recent messages are ports: [`MemoryBackplane`] for
//! one instance, `tars-realtime-redis` for several.

mod hub;
mod ports;
mod serve;
mod wire;

pub use hub::{
    RealtimeConnection, RealtimeHandler, RealtimeHub, RealtimeHubBuilder, RealtimeOptions, Replay,
};
pub use ports::{
    Backplane, BoxError, Deliver, Kept, MemoryBackplane, MemoryReplayStore, ReplayStore,
};
pub use serve::{OnConnect, RealtimeEndpoint};
pub use wire::*;
