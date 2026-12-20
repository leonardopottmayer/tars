package caching_test

import (
	"testing"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/internal/cachingtest"
)

func TestMemory(t *testing.T) { cachingtest.Run(t, caching.NewMemory(caching.Options{})) }
