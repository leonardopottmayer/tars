// Package cachingtest runs the behaviour every caching.Backend must have.
package cachingtest

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/caching"
)

// Run checks c, a cache over the backend under test.
func Run(t *testing.T, c *caching.Cache) {
	ctx := context.Background()
	k := func() string { return "test:" + uuid.NewString() }

	key := k()
	var got map[string]string
	if found, err := c.Get(ctx, key, &got); found || err != nil {
		t.Fatal("empty get", found, err)
	}
	if err := c.Set(ctx, key, map[string]string{"a": "b"}, 0); err != nil {
		t.Fatal(err)
	}
	if found, err := c.Get(ctx, key, &got); !found || err != nil || got["a"] != "b" {
		t.Fatal("get", found, err, got)
	}
	if has, _ := c.Has(ctx, key); !has {
		t.Fatal("has")
	}
	_ = c.Delete(ctx, key)
	if has, _ := c.Has(ctx, key); has {
		t.Fatal("deleted")
	}

	key = k()
	var wins atomic.Int32
	var wg sync.WaitGroup
	for range 10 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if ok, err := c.SetIfAbsent(ctx, key, 1, time.Minute); ok && err == nil {
				wins.Add(1)
			}
		}()
	}
	wg.Wait()
	if wins.Load() != 1 {
		t.Fatal("SetIfAbsent winners", wins.Load())
	}

	key = k()
	for i := int64(1); i <= 3; i++ {
		if n, err := c.Increment(ctx, key, time.Minute); n != i || err != nil {
			t.Fatal("increment", n, err)
		}
	}
	var n int64
	if found, _ := c.Get(ctx, key, &n); !found || n != 3 {
		t.Fatal("counter read", n)
	}

	key = k()
	_ = c.Set(ctx, key, "x", 50*time.Millisecond)
	time.Sleep(120 * time.Millisecond)
	if has, _ := c.Has(ctx, key); has {
		t.Fatal("expired entry still there")
	}

	calls := 0
	f := func(context.Context) (string, error) { calls++; return "v", nil }
	key = k()
	for range 2 {
		if v, err := caching.GetOrSet(ctx, c, key, time.Minute, f); v != "v" || err != nil {
			t.Fatal(v, err)
		}
	}
	if calls != 1 {
		t.Fatal("factory calls", calls)
	}
	if err := c.Set(ctx, " ", 1, 0); err != caching.ErrEmptyKey {
		t.Fatal("empty key", err)
	}
}
