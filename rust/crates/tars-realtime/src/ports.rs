use crate::wire::{RealtimeEnvelope, from_backplane, to_backplane};
use async_trait::async_trait;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub type BoxError = Box<dyn std::error::Error + Send + Sync>;
/// What the backplane calls for every message it delivers.
pub type Deliver = Arc<dyn Fn(RealtimeEnvelope) + Send + Sync>;

/// How instances exchange messages. Every instance receives every message, its own included: [`MemoryBackplane`]
/// for one instance, `tars-realtime-redis` for several, or your own.
#[async_trait]
pub trait Backplane: Send + Sync {
    async fn publish(&self, envelope: &RealtimeEnvelope) -> Result<(), BoxError>;
    async fn subscribe(&self, deliver: Deliver) -> Result<(), BoxError>;
}

/// The backplane of a single instance: a published message is delivered straight to this instance.
#[derive(Default)]
pub struct MemoryBackplane(Mutex<Vec<Deliver>>);

#[async_trait]
impl Backplane for MemoryBackplane {
    async fn publish(&self, envelope: &RealtimeEnvelope) -> Result<(), BoxError> {
        // Through the wire text, as a real backplane would: what reaches connections is what Redis would carry.
        let envelope = from_backplane(&to_backplane(envelope))?;
        let subscribers = self.0.lock().unwrap().clone();
        for deliver in subscribers {
            deliver(envelope.clone());
        }
        Ok(())
    }

    async fn subscribe(&self, deliver: Deliver) -> Result<(), BoxError> {
        self.0.lock().unwrap().push(deliver);
        Ok(())
    }
}

/// What a reconnect after `last_event_id` gets: the kept messages after it (oldest first), or `found: false`.
#[derive(Debug, Clone, PartialEq)]
pub struct Kept {
    pub found: bool,
    pub messages: Vec<RealtimeEnvelope>,
    pub newest_id: Option<String>,
}

/// The recent messages an instance keeps, so a client that reconnects with `Last-Event-ID` gets what it missed.
pub trait ReplayStore: Send + Sync {
    fn add(&self, envelope: RealtimeEnvelope);
    fn after(&self, last_event_id: &str) -> Kept;
}

/// Keeps the last `capacity` messages (default 1000), none older than `window` (default 5 minutes).
pub struct MemoryReplayStore {
    capacity: usize,
    window: Duration,
    kept: Mutex<VecDeque<(RealtimeEnvelope, Instant)>>,
}

impl Default for MemoryReplayStore {
    fn default() -> Self {
        Self::new(1000, Duration::from_secs(300))
    }
}

impl MemoryReplayStore {
    pub fn new(capacity: usize, window: Duration) -> Self {
        Self {
            capacity,
            window,
            kept: Mutex::default(),
        }
    }

    fn trim(&self, kept: &mut VecDeque<(RealtimeEnvelope, Instant)>) {
        while kept.len() > self.capacity
            || kept
                .front()
                .is_some_and(|(_, at)| at.elapsed() > self.window)
        {
            kept.pop_front();
        }
    }
}

impl ReplayStore for MemoryReplayStore {
    fn add(&self, envelope: RealtimeEnvelope) {
        let mut kept = self.kept.lock().unwrap();
        kept.push_back((envelope, Instant::now()));
        self.trim(&mut kept);
    }

    fn after(&self, last_event_id: &str) -> Kept {
        let mut kept = self.kept.lock().unwrap();
        self.trim(&mut kept);
        let newest_id = kept.back().map(|(e, _)| e.message.id.clone());
        match kept
            .iter()
            .rposition(|(e, _)| e.message.id == last_event_id)
        {
            None => Kept {
                found: false,
                messages: Vec::new(),
                newest_id,
            },
            Some(i) => Kept {
                found: true,
                messages: kept.iter().skip(i + 1).map(|(e, _)| e.clone()).collect(),
                newest_id,
            },
        }
    }
}
