using System.Text;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Pottmayer.Tars.Web.Http.Abstractions;

/// <summary>
/// The body of every error response: RFC 9457 Problem Details plus the Tars extensions
/// <c>code</c>, <c>errors</c> and <c>traceId</c>. See spec/http-responses.md.
/// </summary>
public sealed partial class HttpProblem
{
    public const string ContentType = "application/problem+json";

    [JsonPropertyName("type")] public string Type { get; init; } = "about:blank";
    [JsonPropertyName("title")] public required string Title { get; init; }
    [JsonPropertyName("status")] public required int Status { get; init; }

    [JsonPropertyName("detail"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Detail { get; init; }

    [JsonPropertyName("instance"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Instance { get; set; }

    /// <summary>Machine-readable code, <c>Area.Name</c>. Clients branch on this, never on text.</summary>
    [JsonPropertyName("code")] public required string Code { get; init; }

    [JsonPropertyName("errors"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<HttpProblemError>? Errors { get; init; }

    [JsonPropertyName("traceId"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TraceId { get; set; }

    /// <summary>Whether <paramref name="code"/> follows the spec's <c>Area.PascalCase</c> format.</summary>
    public static bool IsValidCode(string? code) => code is not null && ValidCode().IsMatch(code);

    [GeneratedRegex(@"^[A-Z][A-Za-z0-9]*(\.[A-Z][A-Za-z0-9]*)+$", RegexOptions.CultureInvariant)]
    private static partial Regex ValidCode();
}

/// <summary>One field error: a JSON Pointer to the field in the request body, as a URI fragment.</summary>
public sealed record HttpProblemError(
    [property: JsonPropertyName("pointer")] string Pointer,
    [property: JsonPropertyName("detail")] string Detail,
    [property: JsonPropertyName("code"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Code = null)
{
    /// <summary>
    /// Turns a .NET field path (<c>Items[0].Name</c>, <c>$.items[0].name</c>) into a pointer
    /// (<c>#/items/0/name</c>), camel-casing each segment as the JSON body names it.
    /// </summary>
    public static string PointerFor(string field)
    {
        var pointer = new StringBuilder("#");
        foreach (var segment in field.TrimStart('$').Split(['.', '[', ']'], StringSplitOptions.RemoveEmptyEntries))
            pointer.Append('/').Append(char.ToLowerInvariant(segment[0])).Append(segment.AsSpan(1).ToString().Replace("~", "~0").Replace("/", "~1"));
        return pointer.ToString();
    }
}
