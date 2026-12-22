package web_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/web"
	"github.com/leonardopottmayer/tars/go/web/openapi"
)

type order struct {
	Quantity int    `json:"quantity"`
	Total    string `json:"total"`
}

func (o order) Validate() []core.FieldError {
	if o.Quantity <= 0 {
		return []core.FieldError{{Pointer: "#/quantity", Detail: "Quantity must be greater than zero.", Code: "Orders.QuantityNotPositive"}}
	}
	return nil
}

func serve(h http.Handler, method, path, body string) (*httptest.ResponseRecorder, core.Problem) {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
	var p core.Problem
	if rec.Header().Get("Content-Type") == core.ProblemContentType {
		_ = json.Unmarshal(rec.Body.Bytes(), &p)
	}
	return rec, p
}

func app() http.Handler {
	o := web.Options{}
	mux := http.NewServeMux()
	mux.Handle("GET /orders/{id}", o.Handle(func(w http.ResponseWriter, r *http.Request) error {
		switch r.PathValue("id") {
		case "missing":
			return core.NewNotFound("Orders.NotFound", "Order not found.")
		case "boom":
			return errors.New("connection string leaked")
		case "panic":
			panic("oops")
		}
		web.SetPagination(w.Header(), 2, 10, 25)
		return web.JSON(w, 200, []string{r.PathValue("id")})
	}))
	mux.Handle("POST /orders", o.Handle(func(w http.ResponseWriter, r *http.Request) error {
		var in order
		if err := web.Decode(r, &in); err != nil {
			return err
		}
		return web.JSON(w, 201, in)
	}))
	return o.Recover(o.Mux(mux))
}

func TestErrors(t *testing.T) {
	h := app()
	if _, p := serve(h, "GET", "/orders/missing", ""); p.Status != 404 || p.Code != "Orders.NotFound" || p.Instance != "/orders/missing" {
		t.Fatalf("%+v", p)
	}
	if _, p := serve(h, "GET", "/orders/boom", ""); p.Status != 500 || p.Detail != "An unexpected error occurred." {
		t.Fatalf("%+v", p)
	}
	if _, p := serve(h, "GET", "/orders/panic", ""); p.Status != 500 {
		t.Fatalf("%+v", p)
	}
	if _, p := serve(h, "GET", "/nowhere", ""); p.Status != 404 || p.Code != core.CodeNotFound {
		t.Fatalf("%+v", p)
	}
	if rec, p := serve(h, "DELETE", "/orders", ""); p.Status != 405 || p.Code != core.CodeHttpError || rec.Header().Get("Allow") == "" {
		t.Fatalf("%+v %v", p, rec.Header())
	}
	if _, p := serve(h, "POST", "/orders", `{"quantity":0}`); p.Status != 400 || len(p.Errors) != 1 || p.Errors[0].Pointer != "#/quantity" {
		t.Fatalf("%+v", p)
	}
	if _, p := serve(h, "POST", "/orders", `{"quantity":"x"}`); p.Status != 400 || p.Errors[0].Pointer != "#/quantity" {
		t.Fatalf("%+v", p)
	}
	if _, p := serve(h, "POST", "/orders", `{`); p.Status != 400 || p.Code != core.CodeValidation {
		t.Fatalf("%+v", p)
	}
	if rec, _ := serve(h, "POST", "/orders", `{"quantity":1,"total":"149.90"}`); rec.Code != 201 {
		t.Fatal(rec.Code, rec.Body)
	}
	if rec, _ := serve(h, "GET", "/orders/1", ""); rec.Header().Get("X-Pagination-TotalPages") != "3" {
		t.Fatal(rec.Header())
	}
}

func TestOpenAPI(t *testing.T) {
	doc := map[string]any{"paths": map[string]any{"/orders": map[string]any{"get": map[string]any{
		"responses": map[string]any{"404": map[string]any{"description": "mine"}},
	}}}}
	openapi.WithTarsErrors(doc)
	r := doc["paths"].(map[string]any)["/orders"].(map[string]any)["get"].(map[string]any)["responses"].(map[string]any)
	if r["404"].(map[string]any)["description"] != "mine" || r["422"].(map[string]any)["description"] != "Unprocessable Content" || len(r) != 7 {
		t.Fatal(r)
	}
}
