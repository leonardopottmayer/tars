// An HTTP service with the Tars conventions: correlation id, Problem Details errors, validation, pagination.
//
//	go run ./examples/http
//	curl -i localhost:8080/orders/missing
package main

import (
	"log"
	"net/http"
	"time"

	"github.com/leonardopottmayer/tars/go/caching"
	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/requestcontext"
	"github.com/leonardopottmayer/tars/go/web"
)

type order struct {
	ID       string `json:"id"`
	Quantity int    `json:"quantity"`
	Total    string `json:"total"` // a decimal string
}

func (o order) Validate() []core.FieldError {
	var errs []core.FieldError
	if o.Quantity <= 0 {
		errs = append(errs, core.FieldError{Pointer: "#/quantity", Detail: "Quantity must be greater than zero.", Code: "Orders.QuantityNotPositive"})
	}
	if !core.IsDecimalString(o.Total) {
		errs = append(errs, core.FieldError{Pointer: "#/total", Detail: "Total must be a decimal string."})
	}
	return errs
}

func main() {
	cache := caching.NewMemory(caching.Options{DefaultTTL: time.Hour})
	o := web.Options{IncludeTraceID: true}
	mux := http.NewServeMux()
	mux.Handle("POST /orders", o.Handle(func(w http.ResponseWriter, r *http.Request) error {
		var in order
		if err := web.Decode(r, &in); err != nil {
			return err
		}
		if err := cache.Set(r.Context(), "orders:"+in.ID, in, 0); err != nil {
			return err
		}
		w.Header().Set("Location", "/orders/"+in.ID)
		return web.JSON(w, http.StatusCreated, in)
	}))
	mux.Handle("GET /orders/{id}", o.Handle(func(w http.ResponseWriter, r *http.Request) error {
		var found order
		ok, err := cache.Get(r.Context(), "orders:"+r.PathValue("id"), &found)
		if err != nil {
			return err
		}
		if !ok {
			return core.NewNotFound("Orders.NotFound", "Order not found.")
		}
		return web.JSON(w, http.StatusOK, found)
	}))
	log.Fatal(http.ListenAndServe(":8080", requestcontext.Middleware(o.Recover(o.Mux(mux)))))
}
