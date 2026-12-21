# AI

Three packages, as in .NET and Node:

| Package | What |
|---|---|
| `ai` | The ports: `ChatClient` (chat with tool calling, streaming), `SpeechClient` (text to speech, streaming PCM), `*ai.Error` (`Permanent`, `Status`, `Model`), `ai.Providers` to pick a client per call |
| `ai/gemini` | The Gemini adapter on the REST API with `net/http`: `gemini.NewChat`, `gemini.NewSpeech`, retries with backoff and `Retry-After`, errors classified permanent or transient |
| `ai/mcp` | Tars on the official MCP Go SDK: tool permissions per user, Tars errors as tool errors |

```go
chat, err := gemini.NewChat(gemini.Options{APIKey: cfg.GeminiKey}) // fails fast on bad options
providers := ai.Providers[ai.ChatClient]{gemini.Provider: chat}

client, err := providers.Get(user.Provider)
completion, err := client.Complete(ctx, ai.ChatRequest{
    Model:    "gemini-3-flash",
    Messages: []ai.Message{ai.SystemMessage("Answer briefly."), ai.UserMessage(text)},
    Tools:    tools,
    APIKey:   user.OwnKey, // optional: overrides the provider's
})
for update, err := range client.Stream(ctx, request) { ... } // TextDelta, then the Completion
```

Tool calls come back in `completion.ToolCalls`; send the assistant message back as it came (it keeps Gemini's thought
signatures), then one `ai.ToolMessage` per call, in order. Another provider is another adapter of the same ports.

## MCP

```go
server := mcp.NewServer(&mcp.Implementation{Name: "orders"}, nil)
mcp.AddTool(server, &mcp.Tool{Name: "place_order"}, tarsmcp.ToolErrors(placeOrder)) // *core.Error → isError result
server.AddReceivingMiddleware(tarsmcp.Permissions(tarsmcp.PermissionOptions{
    Tools:        map[string][]string{"cancel_order": {"orders.orders.cancel"}},
    Authorize:    authorizer.Authorize,
    Authenticate: verifier.Bearer(""), // the user from the request's headers
}))
```

`tools/list` leaves out the tools the user may not use and `tools/call` of one answers "unknown tool". It is a
convenience for the agent, not the only guard: what a tool calls still checks its own permissions.
