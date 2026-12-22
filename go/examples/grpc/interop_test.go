package main

import (
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/multitenancy"
	"github.com/leonardopottmayer/tars/go/requestcontext"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func dial(t *testing.T, address string) *Client {
	c, err := Dial(address)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c
}

// failure is the gRPC code and the Tars error of a failed call.
func failure(t *testing.T, err error) (codes.Code, *core.Error) {
	t.Helper()
	e, ok := core.AsError(err)
	st, _ := status.FromError(err)
	if !ok {
		t.Fatalf("not a Tars error: %v", err)
	}
	return st.Code(), e
}

// The caller's context: what the Tars client interceptor sends.
func callerContext() context.Context {
	ctx := requestcontext.With(context.Background(), requestcontext.Context{CorrelationID: "corr-1"})
	return multitenancy.With(ctx, &multitenancy.Tenant{Key: "acme"})
}

// checkServer runs the calls every Orders server answers the same way.
func checkServer(t *testing.T, address, servedBy string) {
	ctx := context.Background()
	c := dial(t, address)
	if r, err := c.Call(ctx, "Get", map[string]string{"id": "42"}); err != nil || r["id"] != "42" || r["served_by"] != servedBy {
		t.Fatal(r, err)
	}
	_, err := c.Call(ctx, "Get", map[string]string{"id": "missing"})
	if code, e := failure(t, err); code != codes.NotFound || e.Type != core.NotFound || e.Code != "Orders.NotFound" {
		t.Fatal(code, e)
	}
	_, err = c.Call(ctx, "Get", map[string]string{"id": ""})
	if code, e := failure(t, err); code != codes.InvalidArgument || e.Code != "Orders.InvalidRequest" || len(e.Errors) != 1 || e.Errors[0].Pointer != "#/id" || e.Errors[0].Detail != "Id is required." {
		t.Fatal(code, e)
	}
	_, err = c.Call(ctx, "Get", map[string]string{"id": "boom"})
	if code, e := failure(t, err); code != codes.Internal || e.Code != "Tars.InternalServerError" || e.Detail == "a secret the client must never see" {
		t.Fatal(code, e)
	}
}

// checkRelay: a relay passes the correlation id and tenant on, and answers the upstream's failure as is.
func checkRelay(t *testing.T, relay, upstreamServedBy string) {
	c := dial(t, relay)
	r, err := c.Call(callerContext(), "RelayWhoami", nil)
	if err != nil || r["correlation_id"] != "corr-1" || r["tenant"] != "acme" || r["served_by"] != upstreamServedBy {
		t.Fatal(r, err)
	}
	_, err = c.Call(context.Background(), "RelayGet", map[string]string{"id": "missing"})
	if code, e := failure(t, err); code != codes.NotFound || e.Code != "Orders.NotFound" {
		t.Fatal(code, e)
	}
}

func TestGoToGo(t *testing.T) {
	upstream, stop, err := start("127.0.0.1:0", "")
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	relay, stopRelay, err := start("127.0.0.1:0", upstream)
	if err != nil {
		t.Fatal(err)
	}
	defer stopRelay()
	checkServer(t, upstream, "go")
	checkRelay(t, relay, "go")
	_, err = dial(t, upstream).Call(context.Background(), "RelayGet", map[string]string{"id": "1"})
	if _, e := failure(t, err); e.Code != "Orders.NoUpstream" || e.Type != core.Business {
		t.Fatal(e)
	}
}

func freePort(t *testing.T) string {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().String()
}

// The .NET example (TARS_DOTNET_GRPC_EXAMPLE, the path to its .dll) with this Go server as its upstream, and a Go
// relay with the .NET server as its upstream. Skipped without the variable.
func TestInteropDotnet(t *testing.T) {
	dll := os.Getenv("TARS_DOTNET_GRPC_EXAMPLE")
	if dll == "" {
		t.Skip("TARS_DOTNET_GRPC_EXAMPLE not set")
	}
	goServer, stop, err := start("127.0.0.1:0", "")
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	dotnetAddress := freePort(t)
	cmd := exec.Command("dotnet", dll)
	cmd.Dir = filepath.Dir(dll)
	cmd.Env = append(os.Environ(), "ASPNETCORE_URLS=http://"+dotnetAddress, "Upstream=http://"+goServer)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	c := dial(t, dotnetAddress)
	for i := 0; ; i++ {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		_, err := c.Call(ctx, "Get", map[string]string{"id": "ready"})
		cancel()
		if err == nil {
			break
		}
		var e *core.Error
		if i > 120 || (errors.As(err, &e) && e.Type != core.Unexpected) {
			t.Fatal("the .NET example did not start:", err)
		}
		time.Sleep(500 * time.Millisecond)
	}
	relay, stopRelay, err := start("127.0.0.1:0", dotnetAddress)
	if err != nil {
		t.Fatal(err)
	}
	defer stopRelay()

	t.Run("Go reads the .NET server's failures", func(t *testing.T) { checkServer(t, dotnetAddress, "dotnet") })
	t.Run(".NET calls Go with the correlation id and tenant", func(t *testing.T) { checkRelay(t, dotnetAddress, "go") })
	t.Run("Go calls .NET with the correlation id and tenant", func(t *testing.T) { checkRelay(t, relay, "dotnet") })
}
