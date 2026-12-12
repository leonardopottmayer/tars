# AI - MCP

Applies Tars rules to the tools of an MCP server built with the official SDK (`ModelContextProtocol`):
an agent sees and calls only the tools its subject may use, and a tool answers with the outcome of the
use case it calls.

## Pieces

| Piece | What it does |
|---|---|
| `AddTarsMcpPermissions()` | Enforces `[RequiresPermission]` on tools, in `tools/list` and `tools/call` |
| `Unwrap()` | Returns a `Result`'s value, or turns its errors into a tool error |
| `TarsMcpJson.SerializerOptions` | JSON settings that keep `null` properties in structured content |

All are in `Pottmayer.Tars.Ai.Mcp`. The package references `ModelContextProtocol`, not its ASP.NET
Core package: the transport (Streamable HTTP, stdio) and authentication are the application's.

## A tool

```csharp
[McpServerToolType]
public sealed class PageTools(ISender sender)
{
    [McpServerTool(Name = "notes_delete_page", Destructive = true), Description("Deletes a page.")]
    [RequiresPermission(NotesPermissions.Pages.Delete)]
    public async Task DeleteAsync(Guid id, CancellationToken ct) =>
        (await sender.Send(new DeletePageCommand(id), ct)).Unwrap();
}
```

## Permissions: `AddTarsMcpPermissions()`

```csharp
builder.Services.AddTarsAuthorizationGate();
builder.Services.AddMcpServer()
    .WithHttpTransport()
    .WithToolsFromAssembly()
    .AddTarsMcpPermissions();
```

Two request filters that run `AuthorizationGate` (feature flags first, then permissions) for the
`[RequiresPermission]` attributes on the tool's method and class:

- `tools/list` leaves out every tool the subject may not use, so the agent spends no context on it and
  never tries a call that would be refused.
- `tools/call` of such a tool answers `Unknown tool: '<name>'`, as for a tool that does not exist.

A tool without `[RequiresPermission]` is always listed. The subject is the `sub` claim of the request's
user (then `ClaimTypes.NameIdentifier`); pass `configure` to read it elsewhere. A request with no user
or no subject sees only the tools without permissions.

The filters are a convenience for the agent, not the only guard: the use cases a tool sends still check
their own permissions through the mediator behavior.

## Results: `Unwrap()`

`Result<T>.Unwrap()` returns the value of a success; `Result.Unwrap()` returns on success. On failure
both throw an `McpException` whose message lists `code: message` for each error
(`Notes.PageNotFound: Page '…' does not exist.`). The SDK answers it with `isError: true` and that
message, so the agent reads why the call failed and can correct it. A refused permission inside the use
case comes back the same way, with `Tars.PermissionDenied`.

## Structured content: `TarsMcpJson.SerializerOptions`

A tool with `UseStructuredContent = true` publishes an output schema built from its return type, and a
record's properties are all *required* there, nullable ones included. The SDK's default JSON settings
drop `null` properties, so a client that validates the result against the schema (Claude Code does)
refuses every result with a null in it. Register the tools with settings that keep them:

```csharp
builder.Services.AddMcpServer()
    .WithTools<PageTools>(TarsMcpJson.SerializerOptions);
```

They are the SDK's `McpJsonUtilities.DefaultOptions` with `DefaultIgnoreCondition = Never`.

## What it does not do

- Map the endpoint, choose the transport or authenticate the request.
- Define tools, names or annotations: that is the application's.
- Hide resources or prompts: only tools are filtered.
