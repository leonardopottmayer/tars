using System.Text;
using System.Text.RegularExpressions;
using Pottmayer.Tars.Web.Http.Signatures.Abstractions;

namespace Pottmayer.Tars.Web.Http.Signatures;

/// <summary>
/// The RFC 9421 signature base (section 2.5) and the values of its components (sections 2.1 and 2.2), as
/// spec/webhooks.md fixes them. A component that can't be read throws <see cref="HttpSignatureException"/>.
/// </summary>
public static partial class HttpSignatureBase
{
    /// <summary>One line per covered component, then the <c>@signature-params</c> line, with no newline after it.</summary>
    public static string Build(HttpSignatureMessage message, HttpSignatureInput input)
    {
        var sb = new StringBuilder();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var component in input.Components)
        {
            if (!seen.Add(component))
                throw new HttpSignatureException($"The component {component} is covered twice.");
            sb.Append(component).Append(": ").Append(ComponentValue(message, component)).Append('\n');
        }
        sb.Append("\"@signature-params\": ").Append(input.Serialize());
        var signatureBase = sb.ToString();
        if (!Ascii.IsValid(signatureBase))
            throw new HttpSignatureException("The signature base is not ASCII.");
        return signatureBase;
    }

    /// <summary>The value of one component, written as in <c>signature-input</c>: <c>"@path"</c>, <c>"content-type"</c>.</summary>
    public static string ComponentValue(HttpSignatureMessage message, string component)
    {
        var match = ComponentPattern().Match(component);
        if (!match.Success)
            throw new HttpSignatureException($"The component {component} uses a parameter Tars does not support (sf, key, bs, req, tr).");
        var name = match.Groups[1].Value;
        var parameter = match.Groups[2].Success ? match.Groups[2].Value : null;
        if (parameter is not null && name != "@query-param")
            throw new HttpSignatureException($"Only @query-param takes a name parameter.");

        return name switch
        {
            "@method" => message.Method ?? throw Missing(name),
            "@target-uri" => Target(message).Uri,
            "@authority" => Target(message).Authority,
            "@scheme" => Target(message).Scheme,
            "@request-target" => Target(message).RequestTarget,
            "@path" => Target(message).Path,
            "@query" => Target(message).Query,
            "@query-param" => QueryParam(Target(message).Query, parameter ?? throw new HttpSignatureException("@query-param needs a name.")),
            "@status" => message.Status?.ToString(System.Globalization.CultureInfo.InvariantCulture) ?? throw Missing(name),
            _ when name.StartsWith('@') => throw new HttpSignatureException($"Unknown derived component {name}."),
            _ => Field(message, name),
        };
    }

    private static string Field(HttpSignatureMessage message, string name)
    {
        var values = message.Headers
            .Where(h => string.Equals(h.Key, name, StringComparison.OrdinalIgnoreCase))
            .Select(h => h.Value.Trim(' ', '\t'))
            .ToList();
        return values.Count == 0 ? throw Missing(name) : string.Join(", ", values);
    }

    private static string QueryParam(string query, string name)
    {
        var matches = query[1..]
            .Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Select(pair =>
            {
                var i = pair.IndexOf('=');
                return i < 0 ? (Name: FormDecode(pair), Value: "") : (Name: FormDecode(pair[..i]), Value: FormDecode(pair[(i + 1)..]));
            })
            .Where(p => FormEncode(p.Name) == name)
            .ToList();
        return matches.Count == 1
            ? FormEncode(matches[0].Value)
            : throw new HttpSignatureException($"The query parameter {name} appears {matches.Count} times; it must appear once.");
    }

    private static string FormDecode(string s) => Uri.UnescapeDataString(s.Replace('+', ' '));

    /// <summary>The application/x-www-form-urlencoded percent-encode set: every UTF-8 byte but <c>A-Z a-z 0-9 * - . _</c>.</summary>
    private static string FormEncode(string s)
    {
        var sb = new StringBuilder();
        foreach (var b in Encoding.UTF8.GetBytes(s))
        {
            if (char.IsAsciiLetterOrDigit((char)b) || b is (byte)'*' or (byte)'-' or (byte)'.' or (byte)'_')
                sb.Append((char)b);
            else
                sb.Append('%').Append(b.ToString("X2", System.Globalization.CultureInfo.InvariantCulture));
        }
        return sb.ToString();
    }

    private sealed record TargetParts(string Uri, string Scheme, string Authority, string Path, string Query, string RequestTarget);

    private static TargetParts Target(HttpSignatureMessage message)
    {
        var uri = message.TargetUri ?? throw Missing("the target URI");
        if (!System.Uri.TryCreate(uri, UriKind.Absolute, out var parsed))
            throw new HttpSignatureException($"The target URI {uri} is not absolute.");
        // Path and query come from the URI as sent, not from System.Uri, which may normalize their encoding.
        var afterAuthority = uri.IndexOfAny(['/', '?', '#'], uri.IndexOf("://", StringComparison.Ordinal) + 3);
        var rest = afterAuthority < 0 ? "" : uri[afterAuthority..];
        var hash = rest.IndexOf('#');
        if (hash >= 0)
            rest = rest[..hash];
        var q = rest.IndexOf('?');
        var path = q < 0 ? rest : rest[..q];
        if (path.Length == 0)
            path = "/";
        var query = q < 0 ? "?" : rest[q..];
        return new TargetParts(uri, parsed.Scheme.ToLowerInvariant(), parsed.Authority.ToLowerInvariant(), path, query,
            path + (q < 0 ? "" : rest[q..]));
    }

    private static HttpSignatureException Missing(string what) => new($"The message has no {what}.");

    [GeneratedRegex("^\"([^\"]+)\"(?:;name=\"([^\"]*)\")?$")]
    private static partial Regex ComponentPattern();
}

/// <summary>A signature base can't be built: a component is missing, repeated or not supported.</summary>
public sealed class HttpSignatureException(string message) : Exception(message);
