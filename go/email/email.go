// Package email sends e-mail through a Sender: SMTP (net/smtp) or a logging sender for development.
package email

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"mime"
	"net"
	"net/mail"
	"net/smtp"
	"strconv"
	"strings"
	"time"
)

// Message is one e-mail.
type Message struct {
	To, Cc        []string
	Subject, Body string
	HTML          bool
	From          string // default: the sender's
	FromName      string
}

// Result says who delivered a message and its id there.
type Result struct{ Provider, ProviderMessageID string }

// Sender sends e-mail.
type Sender interface {
	Send(ctx context.Context, m Message) (Result, error)
}

// Validate refuses a message without a recipient.
func (m Message) Validate() error {
	for _, to := range m.To {
		if strings.TrimSpace(to) != "" {
			return nil
		}
	}
	return errors.New("email: an e-mail needs at least one recipient")
}

func newID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// LoggingSender writes messages to a logger instead of sending them: development and tests.
type LoggingSender struct{ Logger *slog.Logger }

func (s LoggingSender) Send(ctx context.Context, m Message) (Result, error) {
	if err := m.Validate(); err != nil {
		return Result{}, err
	}
	l := s.Logger
	if l == nil {
		l = slog.Default()
	}
	l.InfoContext(ctx, "[FAKE EMAIL]", "from", m.From, "to", strings.Join(m.To, ", "), "cc", strings.Join(m.Cc, ", "), "subject", m.Subject, "body", m.Body)
	return Result{Provider: "logging", ProviderMessageID: newID()}, nil
}

// SMTP sends through an SMTP server. Port 587 with STARTTLS by default; port 465 without StartTLS is implicit TLS.
type SMTP struct {
	Host               string
	Port               int  // default 587
	NoStartTLS         bool // StartTLS is required unless set
	Username, Password string
	From, FromName     string
	Timeout            time.Duration // default 30 s
	TLSConfig          *tls.Config
}

// Validate checks the options; call it at startup.
func (s *SMTP) Validate() error {
	if strings.TrimSpace(s.Host) == "" {
		return errors.New("email: SMTP host is required")
	}
	if s.Port < 0 || s.Port > 65535 {
		return errors.New("email: SMTP port must be between 1 and 65535")
	}
	if strings.TrimSpace(s.From) == "" {
		return errors.New("email: SMTP sender (From) is required")
	}
	return nil
}

func (s *SMTP) Send(ctx context.Context, m Message) (Result, error) {
	if err := m.Validate(); err != nil {
		return Result{}, err
	}
	if err := s.Validate(); err != nil {
		return Result{}, err
	}
	port, timeout := s.Port, s.Timeout
	if port == 0 {
		port = 587
	}
	if timeout == 0 {
		timeout = 30 * time.Second
	}
	tlsConfig := s.TLSConfig
	if tlsConfig == nil {
		tlsConfig = &tls.Config{ServerName: s.Host}
	}
	addr := net.JoinHostPort(s.Host, strconv.Itoa(port))
	dialer := &net.Dialer{Timeout: timeout}
	var conn net.Conn
	var err error
	if s.NoStartTLS && port == 465 {
		conn, err = (&tls.Dialer{NetDialer: dialer, Config: tlsConfig}).DialContext(ctx, "tcp", addr)
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return Result{}, err
	}
	_ = conn.SetDeadline(time.Now().Add(timeout))
	c, err := smtp.NewClient(conn, s.Host)
	if err != nil {
		conn.Close()
		return Result{}, err
	}
	defer c.Close()
	if !s.NoStartTLS {
		if err := c.StartTLS(tlsConfig); err != nil {
			return Result{}, err
		}
	}
	if s.Username != "" {
		if err := c.Auth(smtp.PlainAuth("", s.Username, s.Password, s.Host)); err != nil {
			return Result{}, err
		}
	}
	from := m.From
	if from == "" {
		from = s.From
	}
	name := m.FromName
	if name == "" {
		name = s.FromName
	}
	if err := c.Mail(from); err != nil {
		return Result{}, err
	}
	for _, to := range append(append([]string{}, m.To...), m.Cc...) {
		if strings.TrimSpace(to) == "" {
			continue
		}
		if err := c.Rcpt(to); err != nil {
			return Result{}, err
		}
	}
	w, err := c.Data()
	if err != nil {
		return Result{}, err
	}
	if _, err := w.Write(compose(m, (&mail.Address{Name: name, Address: from}).String())); err != nil {
		return Result{}, err
	}
	if err := w.Close(); err != nil {
		return Result{}, err
	}
	return Result{Provider: "smtp"}, c.Quit()
}

func compose(m Message, from string) []byte {
	var b bytes.Buffer
	header := func(k, v string) { fmt.Fprintf(&b, "%s: %s\r\n", k, v) }
	header("From", from)
	header("To", strings.Join(m.To, ", "))
	if len(m.Cc) > 0 {
		header("Cc", strings.Join(m.Cc, ", "))
	}
	header("Subject", mime.QEncoding.Encode("utf-8", m.Subject))
	header("Date", time.Now().Format(time.RFC1123Z))
	header("Message-ID", "<"+newID()+"@tars>")
	header("MIME-Version", "1.0")
	kind := "text/plain"
	if m.HTML {
		kind = "text/html"
	}
	header("Content-Type", kind+"; charset=utf-8")
	header("Content-Transfer-Encoding", "base64")
	b.WriteString("\r\n")
	// base64 in 76-character lines (RFC 2045)
	body := base64.StdEncoding.EncodeToString([]byte(m.Body))
	for len(body) > 76 {
		b.WriteString(body[:76] + "\r\n")
		body = body[76:]
	}
	b.WriteString(body + "\r\n")
	return b.Bytes()
}
