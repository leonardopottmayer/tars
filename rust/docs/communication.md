# Communication

## E-mail

`tars-email` is the contract; transports are adapters.

```rust
let sender: Arc<dyn EmailSender> = if production {
    Arc::new(SmtpEmailSender::new(SmtpEmailOptions {
        username: Some(user), password: Some(password), from_name: Some("Tars".into()),
        ..SmtpEmailOptions::new("smtp.example.com", "noreply@example.com")
    })?)                                              // bad host, port or sender: Err at startup
} else {
    Arc::new(LoggingEmailSender::default())           // writes the message to stderr
};

sender.send(&EmailMessage {
    to: vec!["ana@example.com".into()], subject: "Welcome".into(), body: "<h1>Hi</h1>".into(), html: true,
    ..Default::default()
}).await?;
```

- A sender fails when delivery fails (`EmailError::Delivery`) and refuses a message with no recipient or a malformed
  address (`EmailError::Invalid`); nothing queues or retries. To send reliably, put the e-mail on the outbox and send
  it from a handler.
- `tars-email-smtp` (lettre): port 587 with required STARTTLS by default; `start_tls: false` makes 465 implicit TLS and
  other ports upgrade when the server offers it (a local Mailpit on 1025). Credentials only when `username` is set.
- Another provider (SES, an HTTP API) is one `impl EmailSender`.

## Telegram

`tars-telegram` is a Bot API client behind the `TelegramClient` trait (fake it in tests), `BotApiClient` over reqwest.

```rust
let bot = BotApiClient::new(TelegramBotOptions::new(token))?;
bot.send_message(&TelegramMessage {
    parse_mode: Some(ParseMode::MarkdownV2),
    keyboard: vec![vec![callback_button("Done", "task:42:done")?]],
    ..TelegramMessage::new(chat_id, escape_markdown_v2("Water the plants (09:00)!"))
}).await?;
```

- Messages with inline keyboards (`callback_button` checks Telegram's 64-byte limit), voice notes, callback answers,
  long polling (`get_updates`), webhooks (`set_webhook` / `delete_webhook`) and file downloads.
- A webhook endpoint checks `X-Telegram-Bot-Api-Secret-Token` with `is_valid_secret_token` (constant time, fails
  closed) and maps the body with `parse_update`.
- `TelegramError` has `permanent` (a 4xx but 429: don't retry) and `retry_after_seconds` (a 429). Its message never
  holds the token.
- `TelegramBots` holds several bots by name; `parse_command`, `escape_markdown_v2` and `escape_html` are the text
  helpers.

## Composition

| Build | Needs |
|---|---|
| `LoggingEmailSender::default()` / `::new(log)` | nothing |
| `SmtpEmailSender::new(options)` | host, sender; optional credentials |
| `BotApiClient::new(options)` / `TelegramBots::new(bots)` | the bot token(s) |
