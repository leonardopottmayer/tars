//! Redis pub/sub between instances (spec/realtime.md): one Redis message per published message, the JSON every Tars
//! implementation writes, on the channel `tars:realtime` by default, so .NET, Node and Rust instances share it.

use async_trait::async_trait;
use futures::StreamExt;
use redis::AsyncCommands;
use redis::aio::ConnectionManager;
use tars_realtime::{Backplane, BoxError, Deliver, RealtimeEnvelope, from_backplane, to_backplane};

pub const DEFAULT_CHANNEL: &str = "tars:realtime";

pub struct RedisBackplane {
    client: redis::Client,
    publisher: ConnectionManager,
    channel: String,
}

impl RedisBackplane {
    /// Publishes over a [`ConnectionManager`]; subscribing opens its own connection, as pub/sub needs.
    pub async fn connect(url: &str, channel: Option<&str>) -> Result<Self, BoxError> {
        let client = redis::Client::open(url)?;
        Ok(Self {
            publisher: ConnectionManager::new(client.clone()).await?,
            client,
            channel: channel.unwrap_or(DEFAULT_CHANNEL).into(),
        })
    }
}

#[async_trait]
impl Backplane for RedisBackplane {
    async fn publish(&self, envelope: &RealtimeEnvelope) -> Result<(), BoxError> {
        let mut connection = self.publisher.clone();
        let _: i64 = connection
            .publish(&self.channel, to_backplane(envelope))
            .await?;
        Ok(())
    }

    // ponytail: the subscription doesn't reconnect if Redis drops it; messages stop until restart. Loop on
    // get_async_pubsub with backoff if Redis restarts under a running service.
    async fn subscribe(&self, deliver: Deliver) -> Result<(), BoxError> {
        let mut pubsub = self.client.get_async_pubsub().await?;
        pubsub.subscribe(&self.channel).await?;
        tokio::spawn(async move {
            let mut messages = pubsub.on_message();
            while let Some(message) = messages.next().await {
                let Ok(text) = message.get_payload::<String>() else {
                    continue;
                };
                match from_backplane(&text) {
                    Ok(envelope) => deliver(envelope),
                    Err(error) => eprintln!(
                        "tars-realtime-redis: skipped a message that doesn't parse: {error}"
                    ),
                }
            }
        });
        Ok(())
    }
}
