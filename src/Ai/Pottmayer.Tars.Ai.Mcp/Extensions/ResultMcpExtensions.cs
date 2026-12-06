using ModelContextProtocol;
using Pottmayer.Tars.Core.Primitives.Outcomes;

namespace Pottmayer.Tars.Ai.Mcp.Extensions;

/// <summary>
/// Turns a <see cref="Result"/> into what an MCP tool returns: the value on success, a tool error on
/// failure. The SDK answers an <see cref="McpException"/> thrown by a tool with <c>isError: true</c> and
/// the exception's message, so the agent reads the error codes and messages.
/// </summary>
public static class ResultMcpExtensions
{
    /// <summary>The value of a successful result.</summary>
    /// <exception cref="McpException">The result failed; the message lists <c>code: message</c> per error.</exception>
    public static T Unwrap<T>(this Result<T> result) where T : notnull
    {
        ThrowIfFailed(result);
        return result.Value!;
    }

    /// <summary>Returns when the result succeeded.</summary>
    /// <exception cref="McpException">The result failed; the message lists <c>code: message</c> per error.</exception>
    public static void Unwrap(this Result result) => ThrowIfFailed(result);

    private static void ThrowIfFailed(Result result)
    {
        if (result.IsFailure)
            throw new McpException(string.Join("; ", result.Errors.Select(e => $"{e.Code}: {e.Message}")));
    }
}
