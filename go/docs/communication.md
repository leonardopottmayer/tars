# Communication

## E-mail

```go
var sender email.Sender = &email.SMTP{Host: "smtp.example.com", Username: user, Password: pass, From: "noreply@example.com", FromName: "Orders"}
// development: email.LoggingSender{}
_, err := sender.Send(ctx, email.Message{To: []string{"ana@example.com"}, Subject: "Your order", Body: html, HTML: true})
```

Port 587 with STARTTLS (required) by default; `NoStartTLS` with port 465 is implicit TLS. `SMTP.Validate` at startup.

## Telegram

```go
bots, err := telegram.NewBots(map[string]telegram.Options{"default": {Token: os.Getenv("TELEGRAM_TOKEN")}})
bot, _ := bots.Get("")
approve, _ := telegram.CallbackButton("Approve", "approve:42")
bot.SendMessage(ctx, telegram.Message{ChatID: chat, Text: telegram.EscapeMarkdownV2(text), ParseMode: "MarkdownV2",
    Keyboard: [][]telegram.Button{{approve}}})

// webhook
if !telegram.IsValidSecretToken(r.Header.Get(telegram.SecretTokenHeader), secret) { w.WriteHeader(401); return }
body, _ := io.ReadAll(r.Body)
update, err := telegram.ParseUpdate(body)
```

The client is stateless: the polling offset, a queue and retries are the caller's. Every failure is a
`*telegram.Error`; `Permanent` (every 4xx but 429) says a retry can't help, `RetryAfter` comes from a 429. The token
never appears in an error.
