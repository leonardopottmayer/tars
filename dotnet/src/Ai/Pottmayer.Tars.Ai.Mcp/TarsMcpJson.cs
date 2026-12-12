using System.Text.Json;
using System.Text.Json.Serialization;
using ModelContextProtocol;

namespace Pottmayer.Tars.Ai.Mcp;

/// <summary>JSON settings for MCP tools that answer with structured content.</summary>
public static class TarsMcpJson
{
    /// <summary>
    /// The SDK's <see cref="McpJsonUtilities.DefaultOptions"/>, except that <c>null</c> properties are written.
    /// The SDK's defaults drop them, while the output schema it builds from a record lists every property as
    /// required, so a client that validates the result (Claude Code does) refuses any result with a null.
    /// Pass it to <c>WithTools&lt;T&gt;(TarsMcpJson.SerializerOptions)</c>.
    /// </summary>
    public static JsonSerializerOptions SerializerOptions { get; } = Create();

    private static JsonSerializerOptions Create()
    {
        var options = new JsonSerializerOptions(McpJsonUtilities.DefaultOptions)
        {
            DefaultIgnoreCondition = JsonIgnoreCondition.Never,
        };
        options.MakeReadOnly();
        return options;
    }
}
