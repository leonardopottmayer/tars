package core

import (
	"fmt"
	"net/http"
	"strings"
)

// ProblemContentType is the content type of a Problem Details body (RFC 9457).
const ProblemContentType = "application/problem+json"

// Problem is an error body: the RFC 9457 members plus the Tars extensions code, errors and traceId.
type Problem struct {
	Type     string       `json:"type"`
	Title    string       `json:"title"`
	Status   int          `json:"status"`
	Detail   string       `json:"detail,omitempty"`
	Instance string       `json:"instance,omitempty"`
	Code     string       `json:"code"`
	Errors   []FieldError `json:"errors,omitempty"`
	TraceID  string       `json:"traceId,omitempty"`
}

var fallbackCodes = map[ErrorType]string{
	Validation: CodeValidation, Unauthorized: CodeUnauthorized, Forbidden: CodeForbidden, NotFound: CodeNotFound,
	Conflict: CodeConflict, Business: CodeBusiness, Unexpected: CodeInternalServerError,
}

// DefaultDetails is the detail of an error that brings none; the same English messages as .NET and Node.
var DefaultDetails = map[ErrorType]string{
	Validation:   "One or more validation errors occurred.",
	Unauthorized: "Authentication required.",
	Forbidden:    "Access denied.",
	NotFound:     "Resource not found.",
	Conflict:     "A conflict occurred.",
	Business:     "Invalid request.",
	Unexpected:   "An unexpected error occurred.",
}

// FallbackCode is the Tars code of an error type (Tars.NotFound, ...).
func FallbackCode(t ErrorType) string {
	if c, ok := fallbackCodes[t]; ok {
		return c
	}
	return CodeInternalServerError
}

// Title is the reason phrase of a status, as RFC 9110 names it.
func Title(status int) string {
	if status == 422 {
		return "Unprocessable Content" // Go still has the RFC 7231 phrase
	}
	if t := http.StatusText(status); t != "" {
		return t
	}
	return "Error"
}

// ProblemOptions are what the transport adds to an error body.
type ProblemOptions struct {
	Instance string               // the request path
	TraceID  string               // included only when set
	Details  map[ErrorType]string // replaces the default detail per type
}

// ProblemFor is the Problem Details of any error: an *Error keeps its type, code, detail and field errors; anything
// else is a 500 with a generic detail, never the error's message.
func ProblemFor(err error, o ProblemOptions) Problem {
	t := Unexpected
	e, ok := AsError(err)
	if ok {
		t = e.Type
	} else {
		e = &Error{}
	}
	code := e.Code
	if code == "" {
		code = FallbackCode(t)
	}
	detail := e.Detail
	if detail == "" {
		detail = o.Details[t]
	}
	if detail == "" {
		detail = DefaultDetails[t]
	}
	status := StatusFor(t)
	return Problem{Type: "about:blank", Title: Title(status), Status: status, Detail: detail, Instance: o.Instance,
		Code: code, Errors: e.Errors, TraceID: o.TraceID}
}

var statusTypes = map[int]ErrorType{400: Validation, 401: Unauthorized, 403: Forbidden, 404: NotFound, 409: Conflict, 422: Business}

// TypeForStatus is the error type of an HTTP status, and whether it has one (5xx is unexpected).
func TypeForStatus(status int) (ErrorType, bool) {
	if t, ok := statusTypes[status]; ok {
		return t, true
	}
	if status >= 500 {
		return Unexpected, true
	}
	return "", false
}

// ProblemForStatus is the body of a status the framework answers by itself (no route, a method not allowed): the
// type's code and detail when the status has a type, Tars.RateLimited for 429, else Tars.HttpError.
func ProblemForStatus(status int, detail string, o ProblemOptions) Problem {
	t, ok := TypeForStatus(status)
	code := CodeHttpError
	switch {
	case ok:
		code = FallbackCode(t)
		if detail == "" {
			detail = o.Details[t]
		}
		if detail == "" {
			detail = DefaultDetails[t]
		}
	case status == 429:
		code = CodeRateLimited
	}
	return Problem{Type: "about:blank", Title: Title(status), Status: status, Detail: detail, Instance: o.Instance,
		Code: code, TraceID: o.TraceID}
}

// Pointer is a JSON Pointer (RFC 6901) as a URI fragment for a path in a request body: ("items", 0, "qty") gives
// #/items/0/qty.
func Pointer(path ...any) string {
	var b strings.Builder
	b.WriteString("#")
	for _, s := range path {
		b.WriteString("/" + strings.ReplaceAll(strings.ReplaceAll(fmt.Sprint(s), "~", "~0"), "/", "~1"))
	}
	return b.String()
}
