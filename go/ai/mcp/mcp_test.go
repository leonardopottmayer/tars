package mcp_test

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/leonardopottmayer/tars/go/ai/mcp"
	"github.com/leonardopottmayer/tars/go/core"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type args struct {
	Quantity int `json:"quantity"`
}

func TestPermissionsAndToolErrors(t *testing.T) {
	ctx := t.Context()
	server := sdk.NewServer(&sdk.Implementation{Name: "orders"}, nil)
	ok := func(context.Context, *sdk.CallToolRequest, args) (*sdk.CallToolResult, any, error) {
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: "done"}}}, nil, nil
	}
	sdk.AddTool(server, &sdk.Tool{Name: "list_orders"}, ok)
	sdk.AddTool(server, &sdk.Tool{Name: "cancel_order"}, ok)
	sdk.AddTool(server, &sdk.Tool{Name: "place_order"}, mcp.ToolErrors(func(context.Context, *sdk.CallToolRequest, args) (*sdk.CallToolResult, any, error) {
		return nil, nil, core.NewValidation([]core.FieldError{{Pointer: "#/quantity", Detail: "Must be positive."}}, "Orders.Invalid", "The order is not valid.")
	}))
	server.AddReceivingMiddleware(mcp.Permissions(mcp.PermissionOptions{
		Tools: map[string][]string{"cancel_order": {"orders.cancel"}, "place_order": {"orders.place"}},
		Authorize: func(_ context.Context, permissions ...string) error {
			if slices.Contains(permissions, "orders.cancel") {
				return core.NewForbidden(core.CodePermissionDenied, "")
			}
			return nil
		},
	}))
	st, ct := sdk.NewInMemoryTransports()
	if _, err := server.Connect(ctx, st, nil); err != nil {
		t.Fatal(err)
	}
	session, err := sdk.NewClient(&sdk.Implementation{Name: "agent"}, nil).Connect(ctx, ct, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()

	list, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, tool := range list.Tools {
		names = append(names, tool.Name)
	}
	slices.Sort(names)
	if !slices.Equal(names, []string{"list_orders", "place_order"}) {
		t.Fatal(names)
	}
	if _, err := session.CallTool(ctx, &sdk.CallToolParams{Name: "cancel_order", Arguments: map[string]any{"quantity": 1}}); err == nil || !strings.Contains(err.Error(), "unknown tool") {
		t.Fatal(err)
	}
	res, err := session.CallTool(ctx, &sdk.CallToolParams{Name: "place_order", Arguments: map[string]any{"quantity": 0}})
	if err != nil || !res.IsError || res.Content[0].(*sdk.TextContent).Text != "Orders.Invalid: The order is not valid.; #/quantity: Must be positive." {
		t.Fatal(res, err)
	}
}
