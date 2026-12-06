using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Ai.Mcp.Filters;

namespace Pottmayer.Tars.Ai.Mcp.DI;

/// <summary>MCP server registrations that apply Tars rules to the tools.</summary>
public static class McpServerBuilderDI
{
    /// <summary>
    /// Enforces <c>[RequiresPermission]</c> on tools: <c>tools/list</c> shows only the tools whose
    /// permissions (and their feature flags) the subject holds, and <c>tools/call</c> of any other
    /// answers as an unknown tool. The use cases a tool calls still check their own permissions. Needs
    /// the <see cref="Security.Authorization.AuthorizationGate"/> (<c>AddTarsAuthorizationGate()</c>).
    /// </summary>
    /// <param name="builder">The MCP server builder.</param>
    /// <param name="configure">Changes how the subject is read from the principal.</param>
    /// <returns>The same builder.</returns>
    public static IMcpServerBuilder AddTarsMcpPermissions(
        this IMcpServerBuilder builder,
        Action<McpPermissionConfiguration>? configure = null)
    {
        var configuration = new McpPermissionConfiguration();
        configure?.Invoke(configuration);

        var filters = new McpPermissionFilters(configuration);
        return builder.WithRequestFilters(f => f
            .AddListToolsFilter(filters.List)
            .AddCallToolFilter(filters.Call));
    }
}
