package redis_test

import (
	"context"
	"os"
	"testing"

	"github.com/leonardopottmayer/tars/go/caching"
	tredis "github.com/leonardopottmayer/tars/go/caching/redis"
	"github.com/leonardopottmayer/tars/go/internal/cachingtest"
	goredis "github.com/redis/go-redis/v9"
)

// Needs REDIS_URL (redis://localhost:6379); skipped without it.
func TestRedis(t *testing.T) {
	url := os.Getenv("REDIS_URL")
	if url == "" {
		t.Skip("REDIS_URL not set")
	}
	opts, err := goredis.ParseURL(url)
	if err != nil {
		t.Fatal(err)
	}
	client := goredis.NewClient(opts)
	defer client.Close()
	if err := tredis.Check(client)(context.Background()); err != nil {
		t.Fatal(err)
	}
	cachingtest.Run(t, tredis.NewCache(client, caching.Options{KeyPrefix: "tars-go-test"}))
}
