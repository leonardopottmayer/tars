package rabbitmq_test

import (
	"context"
	"os"
	"testing"

	"github.com/leonardopottmayer/tars/go/internal/messagingtest"
	"github.com/leonardopottmayer/tars/go/messaging/rabbitmq"
)

// Needs RABBITMQ_URL (amqp://guest:guest@localhost:5672); skipped without it.
func TestRabbitMQ(t *testing.T) {
	url := os.Getenv("RABBITMQ_URL")
	if url == "" {
		t.Skip("RABBITMQ_URL not set")
	}
	tr, err := rabbitmq.New(rabbitmq.Options{URL: url, Queue: "tars-go-test"})
	if err != nil {
		t.Fatal(err)
	}
	if err := tr.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	messagingtest.Run(t, tr, true)
}
