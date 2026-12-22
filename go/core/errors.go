// Package core holds what every Tars package shares: error types and codes, Problem Details (RFC 9457) and decimal
// strings, as spec/http-responses.md and spec/json.md fix them.
package core

import (
	"errors"
	"regexp"
)

// ErrorType is the kind of failure; it alone decides the HTTP status.
type ErrorType string

// The error types of spec/http-responses.md.
const (
	Validation   ErrorType = "validation"
	Unauthorized ErrorType = "unauthorized"
	Forbidden    ErrorType = "forbidden"
	NotFound     ErrorType = "not-found"
	Conflict     ErrorType = "conflict"
	Business     ErrorType = "business"
	Unexpected   ErrorType = "unexpected"
)

var statuses = map[ErrorType]int{
	Validation: 400, Unauthorized: 401, Forbidden: 403, NotFound: 404, Conflict: 409, Business: 422, Unexpected: 500,
}

// StatusFor is the HTTP status every Tars service answers for an error type; an unknown type is 500.
func StatusFor(t ErrorType) int {
	if s, ok := statuses[t]; ok {
		return s
	}
	return 500
}

// Framework error codes, in the reserved Tars area.
const (
	CodeInternalServerError   = "Tars.InternalServerError"
	CodeValidation            = "Tars.Validation"
	CodeUnauthorized          = "Tars.Unauthorized"
	CodeForbidden             = "Tars.Forbidden"
	CodeNotFound              = "Tars.NotFound"
	CodeConflict              = "Tars.Conflict"
	CodeBusiness              = "Tars.Business"
	CodeHttpError             = "Tars.HttpError"
	CodePermissionDenied      = "Tars.PermissionDenied"
	CodeFeatureDisabled       = "Tars.FeatureDisabled"
	CodeRateLimited           = "Tars.RateLimited"
	CodeTenantRequired        = "Tars.TenantRequired"
	CodeTenantMismatch        = "Tars.TenantMismatch"
	CodeIdempotencyKeyMissing = "Tars.IdempotencyKeyMissing"
	CodeIdempotencyKeyInvalid = "Tars.IdempotencyKeyInvalid"
	CodeIdempotencyKeyReused  = "Tars.IdempotencyKeyReused"
	CodeIdempotencyInProgress = "Tars.IdempotencyInProgress"
)

var errorCode = regexp.MustCompile(`^[A-Z][A-Za-z0-9]*(\.[A-Z][A-Za-z0-9]*)+$`)

// IsErrorCode reports whether code follows Area.PascalCase.
func IsErrorCode(code string) bool { return errorCode.MatchString(code) }

// FieldError is one field that failed validation: a JSON Pointer to it, as a URI fragment (#/items/0/quantity).
type FieldError struct {
	Pointer string `json:"pointer"`
	Detail  string `json:"detail"`
	Code    string `json:"code,omitempty"`
}

// Error is a failure the application raises on purpose. The HTTP, gRPC and realtime adapters answer it with the
// status of its type; any other error is answered as a 500 that reveals nothing.
type Error struct {
	Type   ErrorType
	Code   string // Area.Name; empty means the Tars code of the type
	Detail string // human-readable; empty means the default detail of the type
	Errors []FieldError
	Cause  error
}

func (e *Error) Error() string {
	switch {
	case e.Detail != "":
		return e.Detail
	case e.Code != "":
		return e.Code
	}
	return string(e.Type)
}

func (e *Error) Unwrap() error { return e.Cause }

// Status is the HTTP status of the error's type.
func (e *Error) Status() int { return StatusFor(e.Type) }

// NewNotFound and its siblings build an *Error of one type; code and detail may be empty.
func NewNotFound(code, detail string) *Error {
	return &Error{Type: NotFound, Code: code, Detail: detail}
}
func NewConflict(code, detail string) *Error {
	return &Error{Type: Conflict, Code: code, Detail: detail}
}
func NewBusiness(code, detail string) *Error {
	return &Error{Type: Business, Code: code, Detail: detail}
}
func NewUnauthorized(code, detail string) *Error {
	return &Error{Type: Unauthorized, Code: code, Detail: detail}
}
func NewForbidden(code, detail string) *Error {
	return &Error{Type: Forbidden, Code: code, Detail: detail}
}

// NewValidation is a validation failure with field errors.
func NewValidation(errs []FieldError, code, detail string) *Error {
	return &Error{Type: Validation, Code: code, Detail: detail, Errors: errs}
}

// AsError finds the *Error in err's chain.
func AsError(err error) (*Error, bool) {
	var e *Error
	ok := errors.As(err, &e)
	return e, ok
}
