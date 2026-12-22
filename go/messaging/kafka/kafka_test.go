package kafka_test

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/internal/messagingtest"
	"github.com/leonardopottmayer/tars/go/messaging/kafka"
)

// Needs KAFKA_BROKERS (localhost:9092); skipped without it.
func TestKafka(t *testing.T) {
	brokers := os.Getenv("KAFKA_BROKERS")
	if brokers == "" {
		t.Skip("KAFKA_BROKERS not set")
	}
	tr, err := kafka.New(kafka.Options{Brokers: strings.Split(brokers, ","), Group: "tars-go-test-" + uuid.NewString()[:8]})
	if err != nil {
		t.Fatal(err)
	}
	if err := tr.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	messagingtest.Run(t, tr, false)
}
