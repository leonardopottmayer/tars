package email_test

import (
	"bufio"
	"context"
	"encoding/base64"
	"net"
	"strings"
	"testing"

	"github.com/leonardopottmayer/tars/go/email"
)

// A minimal SMTP server: records the envelope and the data.
func fakeSMTP(t *testing.T) (port int, got chan []string) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	got = make(chan []string, 1)
	go func() {
		c, err := l.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		r := bufio.NewReader(c)
		var lines []string
		say := func(s string) { c.Write([]byte(s + "\r\n")) }
		say("220 fake")
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			line = strings.TrimRight(line, "\r\n")
			lines = append(lines, line)
			switch cmd := strings.ToUpper(strings.SplitN(line, " ", 2)[0]); cmd {
			case "EHLO":
				say("250-fake\r\n250 AUTH PLAIN")
			case "AUTH":
				say("235 ok")
			case "DATA":
				say("354 go")
				for {
					d, _ := r.ReadString('\n')
					if d == ".\r\n" {
						break
					}
					lines = append(lines, strings.TrimRight(d, "\r\n"))
				}
				say("250 queued")
			case "QUIT":
				say("221 bye")
				got <- lines
				return
			default:
				say("250 ok")
			}
		}
	}()
	return l.Addr().(*net.TCPAddr).Port, got
}

func TestSMTP(t *testing.T) {
	port, got := fakeSMTP(t)
	s := &email.SMTP{Host: "127.0.0.1", Port: port, NoStartTLS: true, Username: "u", Password: "p", From: "noreply@example.com", FromName: "Tars"}
	if _, err := s.Send(context.Background(), email.Message{To: []string{"ana@example.com"}, Cc: []string{"bob@example.com"}, Subject: "Olá", Body: "Seu pedido"}); err != nil {
		t.Fatal(err)
	}
	all := strings.Join(<-got, "\n")
	for _, want := range []string{"MAIL FROM:<noreply@example.com>", "RCPT TO:<ana@example.com>", "RCPT TO:<bob@example.com>",
		`From: "Tars" <noreply@example.com>`, "Subject: =?utf-8?q?Ol=C3=A1?=", base64.StdEncoding.EncodeToString([]byte("Seu pedido"))} {
		if !strings.Contains(all, want) {
			t.Errorf("missing %q in\n%s", want, all)
		}
	}
	if _, err := s.Send(context.Background(), email.Message{To: []string{" "}}); err == nil {
		t.Error("a message without a recipient was sent")
	}
	if err := (&email.SMTP{From: "x"}).Validate(); err == nil {
		t.Error("no host accepted")
	}
}
