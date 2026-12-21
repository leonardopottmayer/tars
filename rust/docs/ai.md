# AI

`tars-ai` holds the provider-neutral clients; each provider is an adapter crate.

```rust
let chat = GeminiChat::new(GeminiOptions { api_key: Some(key), ..Default::default() })?;
let providers = AiProviders(HashMap::from([(GEMINI.to_string(), Arc::new(chat) as Arc<dyn ChatClient>)]));

let completion = providers.get(&profile.provider)?.complete(ChatRequest {
    model: "gemini-3-flash".into(),
    messages: vec![ChatMessage::system("Be brief."), ChatMessage::user("Remind me of the dentist")],
    tools: vec![ToolDefinition { name: "create_reminder".into(), description: "...".into(), parameters: schema }],
    api_key: profile.api_key.clone(),       // the user's own key, over the provider's
    ..Default::default()
}).await?;
for call in completion.tool_calls() { /* validate call.arguments, run, answer with ChatMessage::tool(json) */ }
```

- `ChatClient::complete` and `stream` (text deltas, then the whole completion); `SpeechClient::synthesize` (WAV) and
  `stream` (16-bit PCM pieces). Stateless: the conversation and the prompts are the caller's. Cancel by dropping.
- `AiError::permanent` is what callers act on: a missing key, a bad request or an unknown model fails the same way
  on a retry; an unreachable or overloaded provider may not.
- Send an assistant message back as it came: it carries Gemini's thought signatures.

## Gemini (`tars-ai-gemini`)

`GeminiChat` and `GeminiSpeech` over reqwest. Transient failures (408, 429, 5xx, network) are retried with
exponential backoff and jitter, honouring `Retry-After`; `request_timeout` covers the wait for the response to start,
not a stream being read. `GEMINI_VOICES` are the 30 prebuilt voices.

## MCP (`tars-ai-mcp`)

For an MCP server on rmcp, behind `UserContextLayer`:

```rust
let permissions = McpPermissions::new(authorizer, HashMap::from([
    ("notes_delete_page".into(), vec!["notes.pages.delete".into()]),
]), &["notes_list_pages", "notes_delete_page"])?;

// In your ServerHandler:
//   list_tools: permissions.filter(tools).await?
//   call_tool:  permissions.check(&request.name).await?; then tool_result(run(request).await)
```

A tool the user may not use is left out of `tools/list` and answers `Unknown tool` on `tools/call`; a `TarsError`
from a tool comes back as `isError: true` with `code: detail` and each field error.

## Composition

| Build | Needs |
|---|---|
| `GeminiChat::new(options)` / `GeminiSpeech::new(options)` | an API key here or on each request |
| `AiProviders(map)` | the clients by provider name |
| `McpPermissions::new(authorizer, permissions, tool_names)` | an `Authorizer`; the user from `UserContextLayer` |
