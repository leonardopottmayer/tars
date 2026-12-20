package mongodb_test

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/data/mongodb"
	"github.com/leonardopottmayer/tars/go/internal/datatest"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
)

// Needs MONGODB_URL of a replica set (transactions); skipped without it.
func TestMongo(t *testing.T) {
	url := os.Getenv("MONGODB_URL")
	if url == "" {
		t.Skip("MONGODB_URL not set")
	}
	ctx := context.Background()
	client, err := mongo.Connect(options.Client().ApplyURI(url))
	if err != nil {
		t.Fatal(err)
	}
	defer client.Disconnect(ctx)
	db := mongodb.DB{Client: client, DB: client.Database("tars_go_test_" + uuid.NewString()[:8])}
	defer db.DB.Drop(ctx)
	if err := db.Check(ctx); err != nil {
		t.Fatal(err)
	}
	outbox := mongodb.Outbox{DB: db}
	if err := outbox.CreateIndexes(ctx); err != nil {
		t.Fatal(err)
	}
	// Collections can't be created inside a transaction on older servers.
	for _, c := range []string{"tars_outbox_message", "tars_inbox_message"} {
		_ = db.DB.CreateCollection(ctx, c)
	}
	datatest.Run(t, db, outbox, mongodb.Inbox{DB: db})
}
