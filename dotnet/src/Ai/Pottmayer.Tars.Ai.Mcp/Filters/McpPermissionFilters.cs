using Microsoft.Extensions.DependencyInjection;
using ModelContextProtocol;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;
using Pottmayer.Tars.Security.Authorization;
using Pottmayer.Tars.Security.Authorization.Abstractions;

namespace Pottmayer.Tars.Ai.Mcp.Filters;

/// <summary>
/// Runs <see cref="AuthorizationGate"/> for the <see cref="RequiresPermissionAttribute"/>s on a tool's
/// method and class: <c>tools/list</c> leaves out the tools the subject may not use, and
/// <c>tools/call</c> of one answers as if it did not exist.
/// </summary>
internal sealed class McpPermissionFilters(McpPermissionConfiguration configuration)
{
    public McpRequestHandler<ListToolsRequestParams, ListToolsResult> List(
        McpRequestHandler<ListToolsRequestParams, ListToolsResult> next) => async (context, ct) =>
    {
        var result = await next(context, ct);
        var tools = context.Server.ServerOptions.ToolCollection;
        if (tools is null)
            return result;

        var allowed = new List<Tool>(result.Tools.Count);
        foreach (var tool in result.Tools)
        {
            if (!tools.TryGetPrimitive(tool.Name, out var primitive) || await AllowedAsync(context, primitive, ct))
                allowed.Add(tool);
        }
        result.Tools = allowed;
        return result;
    };

    public McpRequestHandler<CallToolRequestParams, CallToolResult> Call(
        McpRequestHandler<CallToolRequestParams, CallToolResult> next) => async (context, ct) =>
    {
        if (context.MatchedPrimitive is McpServerTool tool && !await AllowedAsync(context, tool, ct))
            throw new McpProtocolException($"Unknown tool: '{context.Params?.Name}'", McpErrorCode.InvalidParams);
        return await next(context, ct);
    };

    private async ValueTask<bool> AllowedAsync(MessageContext context, IMcpServerPrimitive primitive, CancellationToken ct)
    {
        var permissions = primitive.Metadata
            .OfType<RequiresPermissionAttribute>()
            .Select(a => a.Permission)
            .Distinct(StringComparer.Ordinal)
            .ToArray();
        if (permissions.Length == 0)
            return true;

        var subject = context.User is { } user ? configuration.SubjectSelector(user) : null;
        var gate = context.Services!.GetRequiredService<AuthorizationGate>();
        return await gate.CheckAsync(subject, permissions, ct) is null;
    }
}
