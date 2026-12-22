package core_test

import (
	"errors"
	"fmt"
	"testing"

	"github.com/leonardopottmayer/tars/go/core"
)

func TestProblemFor(t *testing.T) {
	p := core.ProblemFor(fmt.Errorf("wrapped: %w", core.NewNotFound("Orders.NotFound", "Order not found.")), core.ProblemOptions{Instance: "/orders/1"})
	if p.Status != 404 || p.Code != "Orders.NotFound" || p.Detail != "Order not found." || p.Title != "Not Found" || p.Instance != "/orders/1" {
		t.Fatalf("%+v", p)
	}
	p = core.ProblemFor(errors.New("secret"), core.ProblemOptions{})
	if p.Status != 500 || p.Code != core.CodeInternalServerError || p.Detail != core.DefaultDetails[core.Unexpected] {
		t.Fatalf("%+v", p)
	}
	if p := core.ProblemForStatus(422, "", core.ProblemOptions{}); p.Title != "Unprocessable Content" {
		t.Fatalf("%+v", p)
	}
	if p := core.ProblemForStatus(405, "", core.ProblemOptions{}); p.Code != core.CodeHttpError {
		t.Fatalf("%+v", p)
	}
	if got := core.Pointer("items", 0, "a/b~"); got != "#/items/0/a~1b~0" {
		t.Fatal(got)
	}
}
