// Package redis is the realtime backplane over Redis pub/sub, on the channel tars:realtime shared with .NET and Node.
package redis

import (
	"context"
	"encoding/json"
	"log/slog"

	"github.com/leonardopottmayer/tars/go/realtime"
	goredis "github.com/redis/go-redis/v9"
)

// DefaultChannel is the channel every instance publishes and listens on.
const DefaultChannel = "tars:realtime"

// Backplane publishes each message once; every instance, this one included, receives it.
type Backplane struct {
	Client  goredis.UniversalClient
	Channel string // default tars:realtime
	Logger  *slog.Logger
}

func (b *Backplane) channel() string {
	if b.Channel == "" {
		return DefaultChannel
	}
	return b.Channel
}

func (b *Backplane) Publish(ctx context.Context, e realtime.Envelope) error {
	return b.Client.Publish(ctx, b.channel(), realtime.BackplaneJSON(e)).Err()
}

// Subscribe waits for the subscription, then delivers in the background until ctx ends.
func (b *Backplane) Subscribe(ctx context.Context, deliver func(realtime.Envelope)) error {
	sub := b.Client.Subscribe(ctx, b.channel())
	if _, err := sub.Receive(ctx); err != nil {
		sub.Close()
		return err
	}
	logger := b.Logger
	if logger == nil {
		logger = slog.Default()
	}
	go func() {
		defer sub.Close()
		ch := sub.Channel()
		for {
			select {
			case <-ctx.Done():
				return
			case m, ok := <-ch:
				if !ok {
					return
				}
				var e realtime.Envelope
				if err := json.Unmarshal([]byte(m.Payload), &e); err != nil {
					logger.ErrorContext(ctx, "a realtime backplane message does not parse", "error", err)
					continue
				}
				deliver(e)
			}
		}
	}()
	return nil
}
