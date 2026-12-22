//! Delivers [`EmailMessage`]s over SMTP with lettre. One sender serves the whole application (lettre pools the
//! connections). The options are checked in [`SmtpEmailSender::new`], so a missing host or sender stops the
//! application at startup.

use async_trait::async_trait;
use lettre::message::{Mailbox, header::ContentType};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use tars_email::{EmailDeliveryResult, EmailError, EmailMessage, EmailSender, check_message};

#[derive(Debug, Clone)]
pub struct SmtpEmailOptions {
    pub host: String,
    /// Default 587 (submission with STARTTLS).
    pub port: u16,
    /// Require STARTTLS. With `false`, port 465 is TLS from the start and others upgrade when offered. Default `true`.
    pub start_tls: bool,
    /// Authenticates only when set: leave it out for an open relay such as a local Mailpit.
    pub username: Option<String>,
    pub password: Option<String>,
    /// The sender when a message sets none.
    pub from: String,
    pub from_name: Option<String>,
}

impl SmtpEmailOptions {
    pub fn new(host: impl Into<String>, from: impl Into<String>) -> Self {
        Self {
            host: host.into(),
            port: 587,
            start_tls: true,
            username: None,
            password: None,
            from: from.into(),
            from_name: None,
        }
    }
}

pub struct SmtpEmailSender {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    options: SmtpEmailOptions,
}

impl SmtpEmailSender {
    pub fn new(options: SmtpEmailOptions) -> Result<Self, EmailError> {
        let invalid = |m: &str| Err(EmailError::Invalid(m.into()));
        if options.host.trim().is_empty() {
            return invalid("SMTP host is required.");
        }
        if options.port == 0 {
            return invalid("SMTP port must be between 1 and 65535.");
        }
        if options.from.trim().is_empty() {
            return invalid("SMTP sender (from) is required.");
        }
        let delivery = |e: lettre::transport::smtp::Error| EmailError::Delivery(Box::new(e));
        let host = options.host.as_str();
        let mut builder = if options.start_tls {
            AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host).map_err(delivery)?
        } else if options.port == 465 {
            AsyncSmtpTransport::<Tokio1Executor>::relay(host).map_err(delivery)?
        } else {
            let tls = TlsParameters::new(host.into()).map_err(delivery)?;
            AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host)
                .tls(Tls::Opportunistic(tls))
        }
        .port(options.port);
        if let Some(user) = &options.username {
            builder = builder.credentials(Credentials::new(
                user.clone(),
                options.password.clone().unwrap_or_default(),
            ));
        }
        Ok(Self {
            transport: builder.build(),
            options,
        })
    }

    fn build(&self, message: &EmailMessage) -> Result<Message, EmailError> {
        let mailbox = |name: Option<&String>, address: &str| -> Result<Mailbox, EmailError> {
            let address = address
                .parse()
                .map_err(|e| EmailError::Invalid(format!("'{address}': {e}")))?;
            Ok(Mailbox::new(name.cloned(), address))
        };
        let from = message.from.as_deref().unwrap_or(&self.options.from);
        let name = message
            .from_name
            .as_ref()
            .or(self.options.from_name.as_ref());
        let mut builder = Message::builder()
            .from(mailbox(name, from)?)
            .subject(&message.subject)
            .header(if message.html {
                ContentType::TEXT_HTML
            } else {
                ContentType::TEXT_PLAIN
            });
        for to in message.to.iter().filter(|t| !t.trim().is_empty()) {
            builder = builder.to(mailbox(None, to)?);
        }
        for cc in &message.cc {
            builder = builder.cc(mailbox(None, cc)?);
        }
        builder
            .body(message.body.clone())
            .map_err(|e| EmailError::Invalid(e.to_string()))
    }
}

#[async_trait]
impl EmailSender for SmtpEmailSender {
    async fn send(&self, message: &EmailMessage) -> Result<EmailDeliveryResult, EmailError> {
        check_message(message)?;
        let response = self
            .transport
            .send(self.build(message)?)
            .await
            .map_err(|e| EmailError::Delivery(Box::new(e)))?;
        let text: Vec<&str> = response.message().collect();
        Ok(EmailDeliveryResult {
            provider: "smtp".into(),
            provider_message_id: Some(format!("{} {}", response.code(), text.join(" "))),
        })
    }
}
