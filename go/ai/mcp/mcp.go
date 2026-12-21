// Package mcp applies Tars to servers of the official MCP Go SDK: per-user tool permissions and Tars errors as tool
// errors the agent can read.
package mcp

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/leonardopottmayer/tars/go/core"
	"github.com/leonardopottmayer/tars/go/usercontext"
	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// PermissionOptions say which permissions each tool needs.
type PermissionOptions struct {
	// Tools are the permissions by tool name; a tool not here is always listed.
	Tools map[string][]string
	// Authorize checks the current user's permissions (and feature flags): authorization.Authorizer.Authorize.
	Authorize func(ctx context.Context, permissions ...string) error
	// Authenticate reads the user from the HTTP headers of the request when the context carries none (the SDK runs
	// handlers on the session's context): usercontext.Verifier.Bearer, say. Nil: the context's user only.
	Authenticate usercontext.Authenticator
}

// Permissions is middleware for mcp.Server.AddReceivingMiddleware: tools/list leaves out every tool the current
// user may not use, so the agent spends no context on it, and tools/call of one answers "unknown tool", as for a
// tool that does not exist. It is a convenience for the agent, not the only guard: what a tool calls still checks its
// own permissions.
func Permissions(o PermissionOptions) mcp.Middleware {
	allowed := func(ctx context.Context, req mcp.Request, name string) (bool, error) {
		required := o.Tools[name]
		if len(required) == 0 {
			return true, nil
		}
		if usercontext.From(ctx) == nil && o.Authenticate != nil {
			if extra := req.GetExtra(); extra != nil && extra.Header != nil {
				r, _ := http.NewRequestWithContext(ctx, http.MethodPost, "/", nil)
				r.Header = extra.Header
				if u, err := o.Authenticate(r); err == nil && u != nil {
					ctx = usercontext.With(ctx, u)
				}
			}
		}
		err := o.Authorize(ctx, required...)
		if e, ok := core.AsError(err); ok && (e.Type == core.Unauthorized || e.Type == core.Forbidden || e.Type == core.NotFound) {
			return false, nil
		}
		return err == nil, err
	}
	return func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			switch method {
			case "tools/call":
				if call, ok := req.(*mcp.CallToolRequest); ok {
					ok, err := allowed(ctx, req, call.Params.Name)
					if err != nil {
						return nil, err
					}
					if !ok {
						return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidParams, Message: fmt.Sprintf("unknown tool %q", call.Params.Name)}
					}
				}
			case "tools/list":
				result, err := next(ctx, method, req)
				list, isList := result.(*mcp.ListToolsResult)
				if err != nil || !isList {
					return result, err
				}
				kept := []*mcp.Tool{}
				for _, t := range list.Tools {
					ok, err := allowed(ctx, req, t.Name)
					if err != nil {
						return nil, err
					}
					if ok {
						kept = append(kept, t)
					}
				}
				filtered := *list
				filtered.Tools = kept
				return &filtered, nil
			}
			return next(ctx, method, req)
		}
	}
}

// ToolErrors wraps a tool handler so a *core.Error it returns comes back as a tool error the agent can read and act
// on: IsError and "code: detail" (plus each field error). Anything else is returned on, for the SDK to answer.
func ToolErrors[In, Out any](h mcp.ToolHandlerFor[In, Out]) mcp.ToolHandlerFor[In, Out] {
	return func(ctx context.Context, req *mcp.CallToolRequest, in In) (*mcp.CallToolResult, Out, error) {
		result, out, err := h(ctx, req, in)
		if _, ok := core.AsError(err); !ok {
			return result, out, err
		}
		p := core.ProblemFor(err, core.ProblemOptions{})
		parts := []string{p.Code + ": " + p.Detail}
		for _, f := range p.Errors {
			parts = append(parts, f.Pointer+": "+f.Detail)
		}
		var zero Out
		return &mcp.CallToolResult{IsError: true, Content: []mcp.Content{&mcp.TextContent{Text: strings.Join(parts, "; ")}}}, zero, nil
	}
}
