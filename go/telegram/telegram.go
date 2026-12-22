// Package telegram is the Telegram Bot API for one or more bots: sending messages and voice notes, inline buttons,
// polling and webhooks, downloads. Stateless: the polling offset, the queue and the retries are the caller's. Every
// failure is an *Error that says whether a retry can help; the token never appears in one.
package telegram

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Button is an inline button: CallbackData posts back to the bot, URL opens a link and never reaches it.
type Button struct{ Label, CallbackData, URL string }

// MaxCallbackDataBytes is the Bot API limit for callback_data: it holds a key, not a payload.
const MaxCallbackDataBytes = 64

// CallbackButton refuses data over 64 UTF-8 bytes, which Telegram would reject at send time.
func CallbackButton(label, data string) (Button, error) {
	if strings.TrimSpace(label) == "" || data == "" {
		return Button{}, errors.New("telegram: a button needs a label and callback data")
	}
	if len(data) > MaxCallbackDataBytes {
		return Button{}, fmt.Errorf("telegram: callback data is %d UTF-8 bytes; Telegram allows at most %d. Store the payload and use its id", len(data), MaxCallbackDataBytes)
	}
	return Button{Label: label, CallbackData: data}, nil
}

// LinkButton opens url.
func LinkButton(label, link string) (Button, error) {
	u, err := url.Parse(link)
	if strings.TrimSpace(label) == "" || err != nil || !u.IsAbs() {
		return Button{}, errors.New("telegram: a link button needs a label and an absolute URL")
	}
	return Button{Label: label, URL: u.String()}, nil
}

// Message is one outbound message; Text must already be escaped for ParseMode (EscapeMarkdownV2, EscapeHTML).
type Message struct {
	ChatID              string
	Text                string
	ParseMode           string // MarkdownV2 or HTML
	Keyboard            [][]Button
	DisableNotification bool
	DisableLinkPreview  bool
	ReplyToMessageID    int64
}

// Voice is a voice note: OGG with Opus (MP3 and M4A also work); Caption is plain text, up to 1024 characters.
type Voice struct {
	ChatID   string
	Audio    []byte
	Duration time.Duration
	Caption  string
}

// SendResult: MessageID is what a later reply's ReplyToMessageID points at.
type SendResult struct {
	ChatID    string
	MessageID int64
	SentAt    time.Time
}

// Update is one inbound update: Message or CallbackQuery, or neither for kinds not modelled (confirm and ignore).
type Update struct {
	UpdateID      int64
	Message       *IncomingMessage
	CallbackQuery *CallbackQuery
}

// IncomingMessage is text, media or both (a caption arrives as Text). An album is one message per file sharing
// MediaGroupID.
type IncomingMessage struct {
	MessageID        int64
	Chat             Chat
	From             *Sender
	SentAt           time.Time
	Text             string
	Media            *Media
	ReplyToMessageID int64
	MediaGroupID     string
}

// CallbackQuery is an inline button press; Data is the button's callback data.
type CallbackQuery struct {
	ID        string
	From      Sender
	Data      string
	Chat      *Chat
	MessageID int64
}

// Chat: Type is private, group, supergroup or channel.
type Chat struct {
	ID   int64  `json:"id"`
	Type string `json:"type"`
}

// Sender: ids are stable, usernames are not.
type Sender struct {
	ID           int64  `json:"id"`
	IsBot        bool   `json:"is_bot"`
	FirstName    string `json:"first_name"`
	LastName     string `json:"last_name"`
	Username     string `json:"username"`
	LanguageCode string `json:"language_code"`
}

// Media is a file on a message; FileID is what DownloadFile takes. Kind: voice, audio, photo, video, video-note,
// document.
type Media struct {
	Kind          string
	FileID        string `json:"file_id"`
	MimeType      string `json:"mime_type"`
	Duration      int    `json:"duration"`
	FileSizeBytes int64  `json:"file_size"`
	FileName      string `json:"file_name"`
}

// Error is a failed Bot API call. Permanent is what callers act on: retrying a permanent failure fails the same way.
type Error struct {
	Method     string
	Message    string
	Permanent  bool
	Code       int
	RetryAfter time.Duration
	Cause      error
}

func (e *Error) Error() string { return e.Message }
func (e *Error) Unwrap() error { return e.Cause }

// IsPermanent: every 4xx but 429 is permanent; 429 and 5xx are worth a retry.
func IsPermanent(code int) bool { return code >= 400 && code < 500 && code != 429 }

// Options configure one bot.
type Options struct {
	Token          string
	APIBaseURL     string        // default https://api.telegram.org
	RequestTimeout time.Duration // default 30 s
	PollGrace      time.Duration // added to a long poll's timeout; default 10 s
	Client         *http.Client
}

// Client is one bot.
type Client struct {
	o    Options
	base string
}

// New checks the options; a bot is checked at startup.
func New(o Options) (*Client, error) {
	if strings.TrimSpace(o.Token) == "" {
		return nil, errors.New("telegram: the bot token is required")
	}
	if o.APIBaseURL == "" {
		o.APIBaseURL = "https://api.telegram.org"
	}
	if !strings.HasPrefix(o.APIBaseURL, "http://") && !strings.HasPrefix(o.APIBaseURL, "https://") {
		return nil, errors.New("telegram: APIBaseURL must be an http or https URL")
	}
	if o.RequestTimeout == 0 {
		o.RequestTimeout = 30 * time.Second
	}
	if o.PollGrace == 0 {
		o.PollGrace = 10 * time.Second
	}
	if o.Client == nil {
		o.Client = http.DefaultClient
	}
	return &Client{o: o, base: strings.TrimRight(o.APIBaseURL, "/")}, nil
}

// DefaultBot is the name Bots.Get resolves for "".
const DefaultBot = "default"

// Bots are several bots by name, each with its own token.
type Bots map[string]*Client

// NewBots checks every bot.
func NewBots(bots map[string]Options) (Bots, error) {
	out := Bots{}
	for name, o := range bots {
		c, err := New(o)
		if err != nil {
			return nil, fmt.Errorf("%w (bot %q)", err, name)
		}
		out[strings.ToLower(name)] = c
	}
	return out, nil
}

// Get is the bot by name, DefaultBot for "".
func (b Bots) Get(name string) (*Client, error) {
	if name == "" {
		name = DefaultBot
	}
	if c, ok := b[strings.ToLower(name)]; ok {
		return c, nil
	}
	return nil, &Error{Method: "getClient", Message: fmt.Sprintf("No Telegram bot is configured under '%s'.", name), Permanent: true}
}

func (c *Client) do(parent context.Context, method, target string, body io.Reader, contentType string, timeout time.Duration) (*http.Response, error) {
	ctx, cancel := context.WithTimeout(parent, timeout)
	verb := http.MethodGet
	if body != nil {
		verb = http.MethodPost
	}
	req, err := http.NewRequestWithContext(ctx, verb, target, body)
	if err != nil {
		cancel()
		return nil, &Error{Method: method, Message: "The Telegram request could not be built.", Permanent: true}
	}
	if body != nil {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := c.o.Client.Do(req)
	if err != nil {
		cancel()
		if parent.Err() != nil {
			return nil, parent.Err()
		}
		// Never the URL: it holds the token.
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return nil, &Error{Method: method, Message: "Could not reach the Telegram Bot API: " + err.Error(), Cause: err}
	}
	res.Body = cancelOnClose{res.Body, cancel}
	return res, nil
}

type cancelOnClose struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (c cancelOnClose) Close() error { defer c.cancel(); return c.ReadCloser.Close() }

func (c *Client) call(ctx context.Context, method string, body any, result any, timeout time.Duration) error {
	var reader io.Reader
	contentType := "application/json"
	if form, ok := body.(*multipartBody); ok {
		reader, contentType = form.buf, form.contentType
	} else {
		b, _ := json.Marshal(body)
		reader = bytes.NewReader(b)
	}
	res, err := c.do(ctx, method, c.base+"/bot"+c.o.Token+"/"+method, reader, contentType, timeout)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	var payload struct {
		OK          bool            `json:"ok"`
		Result      json.RawMessage `json:"result"`
		ErrorCode   int             `json:"error_code"`
		Description string          `json:"description"`
		Parameters  struct {
			RetryAfter *int `json:"retry_after"`
		} `json:"parameters"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		return &Error{Method: method, Message: fmt.Sprintf("Telegram returned a body that is not a Bot API response (HTTP %d).", res.StatusCode), Code: res.StatusCode, Cause: err}
	}
	if !payload.OK {
		code := payload.ErrorCode
		if code == 0 {
			code = res.StatusCode
		}
		desc := strings.TrimSpace(payload.Description)
		if desc == "" {
			desc = "(no description)"
		}
		e := &Error{Method: method, Message: fmt.Sprintf("Telegram rejected %s with error %d: %s", method, code, desc), Permanent: IsPermanent(code), Code: code}
		if payload.Parameters.RetryAfter != nil {
			e.RetryAfter = time.Duration(*payload.Parameters.RetryAfter) * time.Second
		}
		return e
	}
	if len(payload.Result) == 0 || string(payload.Result) == "null" {
		return &Error{Method: method, Message: "Telegram reported success but returned no result."}
	}
	return json.Unmarshal(payload.Result, result)
}

func sent(chatID string, m wireMessage) SendResult {
	return SendResult{ChatID: chatID, MessageID: m.MessageID, SentAt: time.Unix(m.Date, 0).UTC()}
}

// SendMessage sends a text message.
func (c *Client) SendMessage(ctx context.Context, m Message) (SendResult, error) {
	req := map[string]any{"chat_id": m.ChatID, "text": m.Text}
	if m.ParseMode != "" {
		req["parse_mode"] = m.ParseMode
	}
	if m.DisableNotification {
		req["disable_notification"] = true
	}
	if m.DisableLinkPreview {
		req["link_preview_options"] = map[string]any{"is_disabled": true}
	}
	if m.ReplyToMessageID != 0 {
		req["reply_parameters"] = map[string]any{"message_id": m.ReplyToMessageID}
	}
	if m.Keyboard != nil {
		rows := make([][]map[string]string, len(m.Keyboard))
		for i, row := range m.Keyboard {
			for _, b := range row {
				if b.URL != "" {
					rows[i] = append(rows[i], map[string]string{"text": b.Label, "url": b.URL})
				} else {
					rows[i] = append(rows[i], map[string]string{"text": b.Label, "callback_data": b.CallbackData})
				}
			}
		}
		req["reply_markup"] = map[string]any{"inline_keyboard": rows}
	}
	var w wireMessage
	if err := c.call(ctx, "sendMessage", req, &w, c.o.RequestTimeout); err != nil {
		return SendResult{}, err
	}
	return sent(m.ChatID, w), nil
}

type multipartBody struct {
	buf         *bytes.Buffer
	contentType string
}

// SendVoice uploads a voice note (multipart: the one call whose body is not JSON).
func (c *Client) SendVoice(ctx context.Context, v Voice) (SendResult, error) {
	buf := &bytes.Buffer{}
	w := multipart.NewWriter(buf)
	_ = w.WriteField("chat_id", v.ChatID)
	if v.Duration > 0 {
		_ = w.WriteField("duration", strconv.Itoa(int(math.Ceil(v.Duration.Seconds()))))
	}
	if v.Caption != "" {
		_ = w.WriteField("caption", v.Caption)
	}
	part, _ := w.CreateFormFile("voice", "voice.ogg")
	_, _ = part.Write(v.Audio)
	_ = w.Close()
	var m wireMessage
	if err := c.call(ctx, "sendVoice", &multipartBody{buf, w.FormDataContentType()}, &m, c.o.RequestTimeout); err != nil {
		return SendResult{}, err
	}
	return sent(v.ChatID, m), nil
}

// AnswerCallbackQuery confirms a button press, with an optional toast text.
func (c *Client) AnswerCallbackQuery(ctx context.Context, id, text string) error {
	if strings.TrimSpace(id) == "" {
		return errors.New("telegram: the callback query id is required")
	}
	req := map[string]any{"callback_query_id": id}
	if text != "" {
		req["text"] = text
	}
	var ok bool
	return c.call(ctx, "answerCallbackQuery", req, &ok, c.o.RequestTimeout)
}

// GetUpdates long-polls from offset for up to pollTimeout.
func (c *Client) GetUpdates(ctx context.Context, offset int64, pollTimeout time.Duration) ([]Update, error) {
	if pollTimeout < 0 {
		return nil, errors.New("telegram: the poll timeout must not be negative")
	}
	seconds := int(pollTimeout / time.Second)
	var raw []json.RawMessage
	if err := c.call(ctx, "getUpdates", map[string]any{"offset": offset, "timeout": seconds}, &raw, time.Duration(seconds)*time.Second+c.o.PollGrace); err != nil {
		return nil, err
	}
	updates := make([]Update, 0, len(raw))
	for _, r := range raw {
		u, err := ParseUpdate(r)
		if err != nil {
			return nil, &Error{Method: "getUpdates", Message: "Telegram returned an update that does not parse.", Cause: err}
		}
		updates = append(updates, u)
	}
	return updates, nil
}

// DownloadFile reads a file by its id.
func (c *Client) DownloadFile(ctx context.Context, fileID string) ([]byte, error) {
	if strings.TrimSpace(fileID) == "" {
		return nil, errors.New("telegram: the file id is required")
	}
	var file struct {
		FilePath string `json:"file_path"`
	}
	if err := c.call(ctx, "getFile", map[string]any{"file_id": fileID}, &file, c.o.RequestTimeout); err != nil {
		return nil, err
	}
	if file.FilePath == "" {
		return nil, &Error{Method: "getFile", Message: fmt.Sprintf("Telegram returned no file path for file id '%s'.", fileID), Permanent: true}
	}
	res, err := c.do(ctx, "getFile", c.base+"/file/bot"+c.o.Token+"/"+file.FilePath, nil, "", c.o.RequestTimeout)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		return nil, &Error{Method: "getFile", Message: fmt.Sprintf("Downloading file '%s' failed with HTTP %d.", fileID, res.StatusCode), Permanent: IsPermanent(res.StatusCode), Code: res.StatusCode}
	}
	return io.ReadAll(res.Body)
}

// SetWebhook points the bot at url, authenticated by secretToken.
func (c *Client) SetWebhook(ctx context.Context, link, secretToken string) error {
	if strings.TrimSpace(secretToken) == "" {
		return errors.New("telegram: the webhook secret token is required")
	}
	var ok bool
	return c.call(ctx, "setWebhook", map[string]any{"url": link, "secret_token": secretToken}, &ok, c.o.RequestTimeout)
}

// DeleteWebhook goes back to polling.
func (c *Client) DeleteWebhook(ctx context.Context) error {
	var ok bool
	return c.call(ctx, "deleteWebhook", map[string]any{}, &ok, c.o.RequestTimeout)
}

var markdownV2Reserved = regexp.MustCompile("[_*\\[\\]()~`>#+\\-=|{}.!\\\\]")

// EscapeMarkdownV2 escapes text for MarkdownV2: Telegram rejects a whole message over one unescaped . or -.
func EscapeMarkdownV2(text string) string { return markdownV2Reserved.ReplaceAllString(text, `\$0`) }

// EscapeHTML escapes text for the Bot API's HTML subset: only &, < and >.
func EscapeHTML(text string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(text)
}

// ParseCommand reads /command, /command argument and /command@bot: the command lowercased, without slash or bot.
func ParseCommand(text string) (command, argument string, ok bool) {
	t := strings.TrimLeft(text, " \t\r\n")
	if len(t) < 2 || t[0] != '/' {
		return "", "", false
	}
	token, rest, _ := strings.Cut(t[1:], " ")
	token, _, _ = strings.Cut(token, "@")
	if token == "" {
		return "", "", false
	}
	return strings.ToLower(token), strings.TrimSpace(rest), true
}

// SecretTokenHeader carries the webhook's secret token.
const SecretTokenHeader = "X-Telegram-Bot-Api-Secret-Token"

// IsValidSecretToken compares in constant time; false when either is missing, so a misconfigured endpoint fails
// closed. The webhook is anonymous: this is its only authentication.
func IsValidSecretToken(header, secret string) bool {
	return header != "" && secret != "" && subtle.ConstantTimeCompare([]byte(header), []byte(secret)) == 1
}

type wireMessage struct {
	MessageID      int64   `json:"message_id"`
	Date           int64   `json:"date"`
	Chat           Chat    `json:"chat"`
	From           *Sender `json:"from"`
	Text           *string `json:"text"`
	Caption        *string `json:"caption"`
	ReplyToMessage *struct {
		MessageID int64 `json:"message_id"`
	} `json:"reply_to_message"`
	MediaGroupID string  `json:"media_group_id"`
	Voice        *Media  `json:"voice"`
	Audio        *Media  `json:"audio"`
	VideoNote    *Media  `json:"video_note"`
	Video        *Media  `json:"video"`
	Document     *Media  `json:"document"`
	Photo        []Media `json:"photo"`
}

func (m wireMessage) media() *Media {
	kinds := []struct {
		f    *Media
		kind string
	}{{m.Voice, "voice"}, {m.Audio, "audio"}, {m.VideoNote, "video-note"}, {m.Video, "video"}, {m.Document, "document"}}
	if len(m.Photo) > 0 {
		kinds = append(kinds, struct {
			f    *Media
			kind string
		}{&m.Photo[len(m.Photo)-1], "photo"}) // every size; the original last
	}
	for _, k := range kinds {
		if k.f != nil {
			out := *k.f
			out.Kind = k.kind
			return &out
		}
	}
	return nil
}

// ParseUpdate normalizes a raw update: what getUpdates returns, and the JSON body a webhook receives.
func ParseUpdate(raw []byte) (Update, error) {
	var u struct {
		UpdateID      int64        `json:"update_id"`
		Message       *wireMessage `json:"message"`
		CallbackQuery *struct {
			ID      string `json:"id"`
			From    Sender `json:"from"`
			Data    string `json:"data"`
			Message *struct {
				MessageID int64 `json:"message_id"`
				Chat      Chat  `json:"chat"`
			} `json:"message"`
		} `json:"callback_query"`
	}
	if err := json.Unmarshal(raw, &u); err != nil {
		return Update{}, err
	}
	out := Update{UpdateID: u.UpdateID}
	if m := u.Message; m != nil {
		in := &IncomingMessage{MessageID: m.MessageID, Chat: m.Chat, From: m.From, SentAt: time.Unix(m.Date, 0).UTC(), Media: m.media(), MediaGroupID: m.MediaGroupID}
		if m.Text != nil {
			in.Text = *m.Text
		} else if m.Caption != nil {
			in.Text = *m.Caption
		}
		if m.ReplyToMessage != nil {
			in.ReplyToMessageID = m.ReplyToMessage.MessageID
		}
		out.Message = in
	}
	if q := u.CallbackQuery; q != nil {
		out.CallbackQuery = &CallbackQuery{ID: q.ID, From: q.From, Data: q.Data}
		if q.Message != nil {
			out.CallbackQuery.Chat, out.CallbackQuery.MessageID = &q.Message.Chat, q.Message.MessageID
		}
	}
	return out, nil
}
