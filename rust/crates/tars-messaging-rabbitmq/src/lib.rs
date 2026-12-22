//! The RabbitMQ transport, with the topology of the .NET and Node packages: an exchange named after each event
//! (`fanout` for a broadcast event, `topic` for a keyed one), one durable queue per service bound to the events it
//! consumes, and `{queue}.dlq` for what fails for good. Publishing waits for the broker's confirm.

use async_trait::async_trait;
use futures::StreamExt;
use lapin::options::{
    BasicAckOptions, BasicConsumeOptions, BasicPublishOptions, BasicQosOptions, BasicRejectOptions,
    ConfirmSelectOptions, ExchangeDeclareOptions, QueueBindOptions, QueueDeclareOptions,
};
use lapin::types::{AMQPValue, FieldTable};
use lapin::{BasicProperties, Channel, Connection, ConnectionProperties, ExchangeKind};
use std::collections::HashSet;
use std::sync::Arc;
use tars_messaging::{
    Binding, Deliver, IncomingMessage, MessagingError, OutgoingMessage, Result, Transport,
};
use tokio::sync::{Mutex, Semaphore};

fn failed(e: lapin::Error) -> MessagingError {
    MessagingError::Transport(Box::new(e))
}

/// The transport over one connection.
pub struct RabbitMqTransport {
    connection: Connection,
    publisher: Channel,
    queue: String,
    concurrency: usize,
    declared: Mutex<HashSet<String>>,
}

impl RabbitMqTransport {
    /// Connects to `url` (`amqp://user:pass@host:5672/vhost`). `queue` is this service's queue (`orders-api`);
    /// `concurrency` messages are handled at once (the prefetch is twice that).
    pub async fn connect(url: &str, queue: impl Into<String>, concurrency: usize) -> Result<Self> {
        let properties = ConnectionProperties::default()
            .with_executor(tokio_executor_trait::Tokio::current())
            .with_reactor(tokio_reactor_trait::Tokio);
        let connection = Connection::connect(url, properties).await.map_err(failed)?;
        let publisher = connection.create_channel().await.map_err(failed)?;
        publisher
            .confirm_select(ConfirmSelectOptions::default())
            .await
            .map_err(failed)?;
        Ok(Self {
            connection,
            publisher,
            queue: queue.into(),
            concurrency: concurrency.max(1),
            declared: Mutex::default(),
        })
    }

    /// A readiness check for tars-health: fails while the connection is down.
    pub fn ping(&self) -> Result<()> {
        if self.connection.status().connected() {
            Ok(())
        } else {
            Err(MessagingError::Transport(
                "RabbitMQ connection is not ready".into(),
            ))
        }
    }

    async fn declare(&self, channel: &Channel, name: &str, keyed: bool) -> Result<()> {
        let kind = if keyed {
            ExchangeKind::Topic
        } else {
            ExchangeKind::Fanout
        };
        let options = ExchangeDeclareOptions {
            durable: true,
            ..Default::default()
        };
        channel
            .exchange_declare(name, kind, options, FieldTable::default())
            .await
            .map_err(failed)
    }
}

#[async_trait]
impl Transport for RabbitMqTransport {
    fn keyed_routing(&self) -> bool {
        true
    }

    async fn publish(&self, message: OutgoingMessage) -> Result<()> {
        // Declared once per process; declaring is idempotent on the broker, so other services may declare it too.
        if !self.declared.lock().await.contains(&message.name) {
            self.declare(&self.publisher, &message.name, message.keyed)
                .await?;
            self.declared.lock().await.insert(message.name.clone());
        }
        let properties = BasicProperties::default()
            .with_content_type(message.content_type.clone().into())
            .with_message_id(message.event_id.clone().into())
            .with_delivery_mode(2);
        let confirm = self
            .publisher
            .basic_publish(
                &message.name,
                &message.routing_key,
                BasicPublishOptions::default(),
                message.body.as_bytes(),
                properties,
            )
            .await
            .map_err(failed)?
            .await
            .map_err(failed)?;
        if confirm.is_nack() {
            return Err(MessagingError::Transport(
                format!("the broker refused {} ({})", message.name, message.event_id).into(),
            ));
        }
        Ok(())
    }

    async fn start(&self, bindings: Vec<Binding>, deliver: Deliver) -> Result<()> {
        if bindings.is_empty() {
            return Ok(());
        }
        let channel = self.connection.create_channel().await.map_err(failed)?;
        let dead_letters = format!("{}.dlq", self.queue);
        let durable = QueueDeclareOptions {
            durable: true,
            ..Default::default()
        };
        channel
            .queue_declare(&dead_letters, durable, FieldTable::default())
            .await
            .map_err(failed)?;
        let mut arguments = FieldTable::default();
        arguments.insert(
            "x-dead-letter-exchange".into(),
            AMQPValue::LongString("".into()),
        );
        arguments.insert(
            "x-dead-letter-routing-key".into(),
            AMQPValue::LongString(dead_letters.as_str().into()),
        );
        channel
            .queue_declare(&self.queue, durable, arguments)
            .await
            .map_err(failed)?;
        for binding in &bindings {
            self.declare(&channel, &binding.name, binding.keyed).await?;
            // A fanout exchange ignores the key; a topic one without a pattern takes every key.
            let key = if binding.keyed {
                binding.pattern.clone().unwrap_or_else(|| "#".into())
            } else {
                String::new()
            };
            channel
                .queue_bind(
                    &self.queue,
                    &binding.name,
                    &key,
                    QueueBindOptions::default(),
                    FieldTable::default(),
                )
                .await
                .map_err(failed)?;
        }
        channel
            .basic_qos((self.concurrency * 2) as u16, BasicQosOptions::default())
            .await
            .map_err(failed)?;
        let mut consumer = channel
            .basic_consume(
                &self.queue,
                "",
                BasicConsumeOptions::default(),
                FieldTable::default(),
            )
            .await
            .map_err(failed)?;
        let permits = Arc::new(Semaphore::new(self.concurrency));
        tokio::spawn(async move {
            while let Some(Ok(delivery)) = consumer.next().await {
                let permit = permits
                    .clone()
                    .acquire_owned()
                    .await
                    .expect("semaphore open");
                let deliver = deliver.clone();
                tokio::spawn(async move {
                    let message = IncomingMessage {
                        content_type: delivery
                            .properties
                            .content_type()
                            .as_ref()
                            .map(|c| c.to_string())
                            .unwrap_or_default(),
                        body: String::from_utf8_lossy(&delivery.data).into_owned(),
                    };
                    let outcome = match deliver(message).await {
                        Ok(()) => delivery.ack(BasicAckOptions::default()).await,
                        // To the dead-letter queue.
                        Err(_) => delivery.reject(BasicRejectOptions { requeue: false }).await,
                    };
                    if let Err(error) = outcome {
                        eprintln!("tars-messaging-rabbitmq: could not settle a delivery: {error}");
                    }
                    drop(permit);
                });
            }
        });
        Ok(())
    }

    async fn close(&self) -> Result<()> {
        self.connection.close(200, "closing").await.map_err(failed)
    }
}
