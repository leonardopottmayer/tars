//! E-mail through whatever transport backs it: [`LoggingEmailSender`] in development and tests, SMTP
//! (`tars-email-smtp`) or your own [`EmailSender`] in production. A sender fails when delivery fails, so the caller
//! decides how to retry; nothing here queues, retries or persists.

use async_trait::async_trait;

pub type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// One e-mail to deliver. `from` / `from_name` fall back to the sender's configured default.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EmailMessage {
    /// At least one address.
    pub to: Vec<String>,
    pub subject: String,
    /// Plain text, or HTML with `html: true`.
    pub body: String,
    pub html: bool,
    pub cc: Vec<String>,
    pub from: Option<String>,
    pub from_name: Option<String>,
}

/// The provider that accepted the message, and its message id when it gives one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmailDeliveryResult {
    pub provider: String,
    pub provider_message_id: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum EmailError {
    /// The message can't be sent as it is (no recipient, a malformed address).
    #[error("invalid e-mail: {0}")]
    Invalid(String),
    /// The transport failed; retrying may help.
    #[error("e-mail delivery failed: {0}")]
    Delivery(BoxError),
}

#[async_trait]
pub trait EmailSender: Send + Sync {
    async fn send(&self, message: &EmailMessage) -> Result<EmailDeliveryResult, EmailError>;
}

/// Refuses a message with no recipient: every sender checks it before delivering.
pub fn check_message(message: &EmailMessage) -> Result<(), EmailError> {
    if message.to.iter().any(|to| !to.trim().is_empty()) {
        Ok(())
    } else {
        Err(EmailError::Invalid(
            "An e-mail needs at least one recipient.".into(),
        ))
    }
}

/// Writes the message to the log (stderr by default) instead of delivering it.
pub struct LoggingEmailSender {
    log: Box<dyn Fn(&str) + Send + Sync>,
}

impl Default for LoggingEmailSender {
    fn default() -> Self {
        Self::new(|line| eprintln!("{line}"))
    }
}

impl LoggingEmailSender {
    pub fn new(log: impl Fn(&str) + Send + Sync + 'static) -> Self {
        Self { log: Box::new(log) }
    }
}

#[async_trait]
impl EmailSender for LoggingEmailSender {
    async fn send(&self, message: &EmailMessage) -> Result<EmailDeliveryResult, EmailError> {
        check_message(message)?;
        let cc = if message.cc.is_empty() {
            "-".into()
        } else {
            message.cc.join(", ")
        };
        (self.log)(&format!(
            "[FAKE EMAIL] From: {} | To: {} | Cc: {cc} | Subject: {}\n{}",
            message.from.as_deref().unwrap_or("(default sender)"),
            message.to.join(", "),
            message.subject,
            message.body
        ));
        Ok(EmailDeliveryResult {
            provider: "logging".into(),
            provider_message_id: Some(uuid::Uuid::new_v4().simple().to_string()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[tokio::test]
    async fn logs_instead_of_sending() {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let sink = lines.clone();
        let sender = LoggingEmailSender::new(move |l| sink.lock().unwrap().push(l.to_owned()));
        let message = EmailMessage {
            to: vec!["ana@tars.test".into()],
            subject: "Hi".into(),
            body: "Body".into(),
            ..Default::default()
        };
        let result = sender.send(&message).await.unwrap();
        assert_eq!(result.provider, "logging");
        assert!(lines.lock().unwrap()[0].contains("To: ana@tars.test | Cc: - | Subject: Hi"));
        let empty = EmailMessage {
            to: vec![" ".into()],
            ..message
        };
        assert!(matches!(
            sender.send(&empty).await,
            Err(EmailError::Invalid(_))
        ));
    }
}
