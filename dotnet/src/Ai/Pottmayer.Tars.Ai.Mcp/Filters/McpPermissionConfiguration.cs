using System.Security.Claims;

namespace Pottmayer.Tars.Ai.Mcp.Filters;

/// <summary>
/// How the MCP permission filters find the subject in the request's principal.
/// </summary>
public sealed class McpPermissionConfiguration
{
    /// <summary>
    /// Reads the subject id from the principal. Default: the <c>sub</c> claim, then
    /// <see cref="ClaimTypes.NameIdentifier"/> (where the JWT handler maps <c>sub</c> by default).
    /// </summary>
    public Func<ClaimsPrincipal, string?> SubjectSelector { get; set; } = principal =>
        principal.FindFirst("sub")?.Value ?? principal.FindFirst(ClaimTypes.NameIdentifier)?.Value;
}
