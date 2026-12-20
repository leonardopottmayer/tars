// Package tarsgrpc is spec/grpc.md on grpc-go: Tars errors as gRPC statuses with google.rpc.ErrorInfo and BadRequest
// details, and interceptors that carry the correlation id, the tenant and the user as an HTTP request does.
package tarsgrpc

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/multitenancy"
	"github.com/leonardopottmayer/tars/go/requestcontext"
	"github.com/leonardopottmayer/tars/go/usercontext"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

// Domain is the ErrorInfo domain of Tars error codes.
const Domain = "tars"

var codeForStatus = map[int]codes.Code{
	400: codes.InvalidArgument, 401: codes.Unauthenticated, 403: codes.PermissionDenied, 404: codes.NotFound,
	409: codes.AlreadyExists, 422: codes.FailedPrecondition, 429: codes.ResourceExhausted, 503: codes.Unavailable,
}

// CodeFor is the gRPC code of an HTTP status.
func CodeFor(httpStatus int) codes.Code {
	if c, ok := codeForStatus[httpStatus]; ok {
		return c
	}
	if httpStatus >= 500 {
		return codes.Internal
	}
	return codes.Unknown
}

// StatusOf is the status a problem is answered with: its code, its detail (or title) and the ErrorInfo and
// BadRequest details.
func StatusOf(p core.Problem) *status.Status {
	message := p.Detail
	if message == "" {
		message = p.Title
	}
	st := status.New(CodeFor(p.Status), message)
	info := &errdetails.ErrorInfo{Reason: p.Code, Domain: Domain}
	var err error
	if len(p.Errors) == 0 {
		st, err = st.WithDetails(info)
	} else {
		br := &errdetails.BadRequest{}
		for _, e := range p.Errors {
			br.FieldViolations = append(br.FieldViolations, &errdetails.BadRequest_FieldViolation{Field: e.Pointer, Description: e.Detail, Reason: e.Code})
		}
		st, err = st.WithDetails(info, br)
	}
	if err != nil {
		panic(err) // only for a code of OK
	}
	return st
}

// ToStatus answers err: a *core.Error keeps its code and detail; anything else is INTERNAL and reveals nothing.
func ToStatus(err error) *status.Status { return StatusOf(core.ProblemFor(err, core.ProblemOptions{})) }

var typeForCode = map[codes.Code]core.ErrorType{
	codes.InvalidArgument: core.Validation, codes.OutOfRange: core.Validation, codes.Unauthenticated: core.Unauthorized,
	codes.PermissionDenied: core.Forbidden, codes.NotFound: core.NotFound, codes.AlreadyExists: core.Conflict,
	codes.Aborted: core.Conflict, codes.FailedPrecondition: core.Business,
}

// FromStatus reads the Tars error a status carries.
func FromStatus(st *status.Status) *core.Error {
	t, ok := typeForCode[st.Code()]
	if !ok {
		t = core.Unexpected
	}
	e := &core.Error{Type: t, Detail: st.Message()}
	for _, d := range st.Details() {
		switch d := d.(type) {
		case *errdetails.ErrorInfo:
			if e.Code == "" && d.Domain == Domain {
				e.Code = d.Reason
			}
		case *errdetails.BadRequest:
			for _, v := range d.FieldViolations {
				e.Errors = append(e.Errors, core.FieldError{Pointer: v.Field, Detail: v.Description, Code: v.Reason})
			}
		}
	}
	if e.Code == "" {
		e.Code = core.FallbackCode(t)
	}
	return e
}

// ServerOptions configure the server interceptors.
type ServerOptions struct {
	// Authenticate reads the user from the call's metadata (authorization, x-api-key) as from HTTP headers:
	// usercontext.Verifier.Bearer(""), say. Nil: no user.
	Authenticate usercontext.Authenticator
	// Tenants resolves the tenant; its sources see the metadata as headers (multitenancy.HeaderSource) and the user
	// (multitenancy.ClaimSource). Nil: no tenant.
	Tenants *multitenancy.Resolution
	// Permissions a method requires, by full method name (/tars.examples.Orders/Get), checked with Authorize.
	Permissions map[string][]string
	Authorize   func(ctx context.Context, permissions ...string) error
	Logger      *slog.Logger
}

// begin runs a call with the context of its metadata, or fails with the status to answer.
func (o ServerOptions) begin(ctx context.Context, method string) (context.Context, error) {
	md, _ := metadata.FromIncomingContext(ctx)
	header := http.Header{}
	for k, vs := range md {
		for _, v := range vs {
			header.Add(k, v)
		}
	}
	ctx = requestcontext.With(ctx, requestcontext.FromHeaders(ctx, header.Get))
	r := (&http.Request{Method: http.MethodPost, Header: header}).WithContext(ctx)
	if o.Authenticate != nil {
		u, err := o.Authenticate(r)
		if err != nil {
			return nil, err
		}
		if u != nil {
			ctx = usercontext.With(ctx, u)
			r = r.WithContext(ctx)
		}
	}
	if o.Tenants != nil {
		t, err := o.Tenants.Resolve(r)
		if err != nil {
			return nil, err
		}
		ctx = multitenancy.With(ctx, t)
	}
	if required := o.Permissions[method]; len(required) > 0 {
		if usercontext.From(ctx) == nil {
			return nil, core.NewUnauthorized(core.CodeUnauthorized, "Authentication is required.")
		}
		if err := o.Authorize(ctx, required...); err != nil {
			return nil, err
		}
	}
	return ctx, nil
}

func (o ServerOptions) fail(ctx context.Context, method string, err error) error {
	if _, ok := core.AsError(err); !ok {
		if _, isStatus := status.FromError(err); !isStatus {
			logger := o.Logger
			if logger == nil {
				logger = slog.Default()
			}
			logger.ErrorContext(ctx, "unhandled gRPC error", "method", method, "error", err,
				"tars.correlation_id", requestcontext.CorrelationID(ctx))
		}
	}
	if st, ok := status.FromError(err); ok && st.Code() != codes.Unknown {
		return err // already a status: passed on as is
	}
	return ToStatus(err).Err()
}

// UnaryServer is the unary interceptor.
func (o ServerOptions) UnaryServer() grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		callCtx, err := o.begin(ctx, info.FullMethod)
		if err != nil {
			return nil, o.fail(ctx, info.FullMethod, err)
		}
		resp, err := handler(callCtx, req)
		if err != nil {
			return nil, o.fail(callCtx, info.FullMethod, err)
		}
		return resp, nil
	}
}

type serverStream struct {
	grpc.ServerStream
	ctx context.Context
}

func (s serverStream) Context() context.Context { return s.ctx }

// StreamServer is the streaming interceptor.
func (o ServerOptions) StreamServer() grpc.StreamServerInterceptor {
	return func(srv any, ss grpc.ServerStream, info *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
		ctx, err := o.begin(ss.Context(), info.FullMethod)
		if err != nil {
			return o.fail(ss.Context(), info.FullMethod, err)
		}
		if err := handler(srv, serverStream{ss, ctx}); err != nil {
			return o.fail(ctx, info.FullMethod, err)
		}
		return nil
	}
}

// outgoing adds the current correlation id and tenant to a call.
func outgoing(ctx context.Context) context.Context {
	if id := requestcontext.CorrelationID(ctx); id != "" {
		ctx = metadata.AppendToOutgoingContext(ctx, "x-correlation-id", id)
	}
	if key := multitenancy.KeyOf(ctx); key != "" {
		ctx = metadata.AppendToOutgoingContext(ctx, "x-tenant-key", key)
	}
	return ctx
}

// UnaryClient sends the correlation id and tenant, and turns a failed status into the *core.Error it carries.
func UnaryClient() grpc.UnaryClientInterceptor {
	return func(ctx context.Context, method string, req, reply any, cc *grpc.ClientConn, invoker grpc.UnaryInvoker, opts ...grpc.CallOption) error {
		if err := invoker(outgoing(ctx), method, req, reply, cc, opts...); err != nil {
			if st, ok := status.FromError(err); ok {
				return &statusError{FromStatus(st), st}
			}
			return err
		}
		return nil
	}
}

// StreamClient sends the correlation id and tenant on a stream.
func StreamClient() grpc.StreamClientInterceptor {
	return func(ctx context.Context, desc *grpc.StreamDesc, cc *grpc.ClientConn, method string, streamer grpc.Streamer, opts ...grpc.CallOption) (grpc.ClientStream, error) {
		return streamer(outgoing(ctx), desc, cc, method, opts...)
	}
}

// statusError is a *core.Error that still answers status.FromError with the status it came in, so a server that
// passes it on answers the same status.
type statusError struct {
	err *core.Error
	st  *status.Status
}

func (e *statusError) Error() string              { return e.err.Error() }
func (e *statusError) GRPCStatus() *status.Status { return e.st }
func (e *statusError) Unwrap() error              { return e.err }
