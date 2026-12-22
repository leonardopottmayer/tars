package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
)

func post(t *testing.T, base, path string, body any) *http.Response {
	t.Helper()
	var b []byte
	if body != nil {
		b, _ = json.Marshal(body)
	}
	res, err := http.Post(base+path, "application/json", bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func register(t *testing.T, from, to string) {
	for _, e := range []map[string]string{
		{"url": to + "/hooks/standard", "scheme": "StandardWebhooks", "secret": standardSecret},
		{"url": to + "/hooks/rfc", "scheme": "HttpSignatures", "secret": rfcSecret, "keyId": rfcKeyID, "algorithm": "hmac-sha256"},
	} {
		if res := post(t, from, "/endpoints", e); res.StatusCode != 200 {
			t.Fatalf("register on %s: %s", from, res.Status)
		}
	}
}

// sendOrder pays order id on from, dispatches, and checks to received it on both sources.
func sendOrder(t *testing.T, from, to, id string) {
	if res := post(t, from, "/orders/"+id+"/paid", nil); res.StatusCode != 202 {
		t.Fatal(res.Status)
	}
	var sent struct{ Sent int }
	_ = json.NewDecoder(post(t, from, "/dispatch", nil).Body).Decode(&sent)
	if sent.Sent != 2 {
		t.Fatalf("sent %d", sent.Sent)
	}
	res, err := http.Get(to + "/received")
	if err != nil {
		t.Fatal(err)
	}
	var got []received
	_ = json.NewDecoder(res.Body).Decode(&got)
	var sources []string
	for _, r := range got {
		var body struct {
			Type    string
			Version int
			Data    struct{ OrderID string }
		}
		_ = json.Unmarshal([]byte(r.Body), &body)
		if body.Data.OrderID == id {
			if body.Type != "orders.order-paid" || body.Version != 1 {
				t.Errorf("body %s", r.Body)
			}
			sources = append(sources, r.Source)
		}
	}
	slices.Sort(sources)
	if !slices.Equal(sources, []string{"rfc", "standard"}) {
		t.Fatalf("received from %v", sources)
	}
}

func goApp(t *testing.T) string {
	app, closeDB, err := newApp(filepath.Join(t.TempDir(), "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(app)
	t.Cleanup(func() { srv.Close(); _ = closeDB() })
	return srv.URL
}

func TestGoToGo(t *testing.T) {
	a, b := goApp(t), goApp(t)
	register(t, a, b)
	sendOrder(t, a, b, "1")
	if res := post(t, b, "/hooks/standard", map[string]int{}); res.StatusCode != 401 {
		t.Fatal("unsigned webhook:", res.Status)
	}
}

// Tars for .NET and Tars for Go sending to each other, both schemes each way: the .NET example
// (dotnet/examples/Pottmayer.Tars.Examples.Webhooks) runs from its build, named by TARS_DOTNET_WEBHOOKS_EXAMPLE (the
// path to its .dll).
func TestInteropDotnet(t *testing.T) {
	dll := os.Getenv("TARS_DOTNET_WEBHOOKS_EXAMPLE")
	if dll == "" {
		t.Skip("TARS_DOTNET_WEBHOOKS_EXAMPLE not set")
	}
	l, _ := net.Listen("tcp", "127.0.0.1:0")
	port := l.Addr().(*net.TCPAddr).Port
	l.Close()
	dotnet := fmt.Sprintf("http://127.0.0.1:%d", port)
	cmd := exec.Command("dotnet", dll)
	cmd.Dir, cmd.Stdout, cmd.Stderr = filepath.Dir(dll), os.Stdout, os.Stderr
	cmd.Env = append(os.Environ(),
		"ASPNETCORE_URLS="+dotnet,
		"Tars__Data__Connections__default__ConnectionString=Data Source="+filepath.Join(t.TempDir(), "dotnet-"+uuid.NewString()+".db"),
		"Tars__Web__Http__Webhooks__PollingInterval=01:00:00", // the test dispatches by hand
	)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	for i := 0; ; i++ {
		if res, err := http.Get(dotnet + "/received"); err == nil && res.StatusCode == 200 {
			break
		}
		if i > 120 {
			t.Fatal("the .NET example did not start")
		}
		time.Sleep(500 * time.Millisecond)
	}
	goBase := goApp(t)
	t.Run(".NET sends to Go", func(t *testing.T) {
		register(t, dotnet, goBase)
		sendOrder(t, dotnet, goBase, "7")
	})
	t.Run("Go sends to .NET", func(t *testing.T) {
		register(t, goBase, dotnet)
		sendOrder(t, goBase, dotnet, "8")
	})
}
