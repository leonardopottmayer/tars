package core_test

import (
	"testing"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/internal/conformance"
)

func TestErrorCodes(t *testing.T) {
	var v struct {
		Cases []struct {
			Code  string
			Valid bool
		}
	}
	conformance.Load(t, "error-codes", &v)
	for _, c := range v.Cases {
		if core.IsErrorCode(c.Code) != c.Valid {
			t.Errorf("%q: want valid=%v", c.Code, c.Valid)
		}
	}
}

func TestErrorStatus(t *testing.T) {
	var v struct {
		Cases []struct {
			Type   core.ErrorType
			Status int
		}
	}
	conformance.Load(t, "http-error-status", &v)
	for _, c := range v.Cases {
		if got := core.StatusFor(c.Type); got != c.Status {
			t.Errorf("%s: got %d want %d", c.Type, got, c.Status)
		}
		p := core.ProblemFor(&core.Error{Type: c.Type}, core.ProblemOptions{})
		if p.Status != c.Status || !core.IsErrorCode(p.Code) {
			t.Errorf("%s: problem %+v", c.Type, p)
		}
	}
}

func TestDecimals(t *testing.T) {
	var v struct {
		Parse []struct {
			Value string
			Valid bool
		}
		Equal []struct {
			A, B  string
			Equal bool
		}
	}
	conformance.Load(t, "json-decimals", &v)
	for _, c := range v.Parse {
		if core.IsDecimalString(c.Value) != c.Valid {
			t.Errorf("%q: want valid=%v", c.Value, c.Valid)
		}
	}
	for _, c := range v.Equal {
		eq, err := core.DecimalEquals(c.A, c.B)
		if err != nil || eq != c.Equal {
			t.Errorf("%q = %q: got %v %v", c.A, c.B, eq, err)
		}
	}
}
