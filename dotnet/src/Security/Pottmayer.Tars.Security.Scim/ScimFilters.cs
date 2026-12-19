using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Pottmayer.Tars.Security.Scim.Abstractions;

namespace Pottmayer.Tars.Security.Scim;

/// <summary>
/// Checks a filter's attributes and evaluates it against a resource, as spec/scim.md says: attribute names and string
/// comparisons are case-insensitive, except the values of <c>id</c>, <c>externalId</c> and <c>meta</c>.
/// </summary>
public static class ScimFilters
{
    /// <summary>Whether <paramref name="user"/> matches. For a store that filters in memory.</summary>
    public static bool Matches(ScimFilter filter, ScimUser user) => Matches(filter, ScimJson.ToJson(user, null), ScimResourceKind.User);

    /// <summary>Whether <paramref name="group"/> matches. For a store that filters in memory.</summary>
    public static bool Matches(ScimFilter filter, ScimGroup group) => Matches(filter, ScimJson.ToJson(group, null), ScimResourceKind.Group);

    /// <summary>Whether the resource's JSON matches.</summary>
    public static bool Matches(ScimFilter filter, JsonObject resource, ScimResourceKind kind) => Evaluate(filter, resource, kind, null);

    /// <summary>Throws when the filter names an attribute the resource doesn't have.</summary>
    /// <exception cref="ScimException">400 <c>invalidFilter</c>.</exception>
    public static void Check(ScimFilter filter, ScimResourceKind kind) => Check(filter, kind, null);

    internal static void Check(ScimFilter filter, ScimResourceKind kind, ScimAttribute? parent)
    {
        switch (filter)
        {
            case ScimLogical l: Check(l.Left, kind, parent); Check(l.Right, kind, parent); break;
            case ScimNot n: Check(n.Filter, kind, parent); break;
            case ScimValuePath v:
                if (parent is not null)
                    throw Unknown(v.Path);
                var (attribute, sub) = Resolve(v.Path, kind, null);
                if (sub is not null || attribute.Sub is null)
                    throw new ScimException(400, ScimErrorTypes.InvalidFilter, $"'{v.Path}' takes no value filter.");
                Check(v.Filter, kind, attribute);
                break;
            case ScimComparison c: Resolve(c.Path, kind, parent); break;
            case ScimPresent p: Resolve(p.Path, kind, parent); break;
        }
    }

    internal static bool Evaluate(ScimFilter filter, JsonObject node, ScimResourceKind kind, ScimAttribute? parent) => filter switch
    {
        ScimLogical { Op: "and" } l => Evaluate(l.Left, node, kind, parent) && Evaluate(l.Right, node, kind, parent),
        ScimLogical l => Evaluate(l.Left, node, kind, parent) || Evaluate(l.Right, node, kind, parent),
        ScimNot n => !Evaluate(n.Filter, node, kind, parent),
        ScimValuePath v => Get(Container(node, v.Path, kind), ScimAttributes.Split(v.Path).Attribute) is JsonArray items
                           && items.OfType<JsonObject>().Any(i => Evaluate(v.Filter, i, kind, Resolve(v.Path, kind, null).Attribute)),
        ScimPresent p => Leaves(node, p.Path, kind, parent).Leaves.Any(l => l is not JsonValue value || value.GetValueKind() != JsonValueKind.String || value.GetValue<string>().Length > 0),
        ScimComparison c => Compare(node, c, kind, parent),
        _ => false,
    };

    private static bool Compare(JsonObject node, ScimComparison c, ScimResourceKind kind, ScimAttribute? parent)
    {
        var (leaves, target) = Leaves(node, c.Path, kind, parent);
        if (c.Value is null)
            return c.Op switch { "eq" => leaves.Count == 0, "ne" => leaves.Count > 0, _ => false };
        if (c.Op == "ne")
            return !leaves.Any(l => Holds(l, "eq", c.Value, target));
        return leaves.Any(l => Holds(l, c.Op, c.Value, target));
    }

    private static bool Holds(JsonNode leaf, string op, object value, (bool CaseExact, string Type) target)
    {
        if (leaf is not JsonValue json)
            return false;
        switch (value)
        {
            case string s when json.GetValueKind() == JsonValueKind.String:
                var text = json.GetValue<string>();
                int order;
                if (target.Type == "dateTime" && DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, out var a) && DateTimeOffset.TryParse(s, CultureInfo.InvariantCulture, out var b))
                    order = a.CompareTo(b);
                else
                {
                    var comparison = target.CaseExact ? StringComparison.Ordinal : StringComparison.OrdinalIgnoreCase;
                    switch (op)
                    {
                        case "co": return text.Contains(s, comparison);
                        case "sw": return text.StartsWith(s, comparison);
                        case "ew": return text.EndsWith(s, comparison);
                    }
                    order = string.Compare(text, s, comparison);
                }
                return Order(op, order);
            case decimal d when json.GetValueKind() == JsonValueKind.Number:
                return Order(op, decimal.Parse(json.ToJsonString(), NumberStyles.Float, CultureInfo.InvariantCulture).CompareTo(d));
            case bool flag when json.GetValueKind() is JsonValueKind.True or JsonValueKind.False:
                return op == "eq" && json.GetValue<bool>() == flag;
            default:
                return false;
        }
    }

    private static bool Order(string op, int order) => op switch
    {
        "eq" => order == 0,
        "gt" => order > 0,
        "ge" => order >= 0,
        "lt" => order < 0,
        "le" => order <= 0,
        _ => false,
    };

    // The values a path reaches: a multi-valued complex attribute without a sub-attribute compares its "value"s.
    private static (List<JsonNode> Leaves, (bool CaseExact, string Type) Target) Leaves(JsonObject node, string path, ScimResourceKind kind, ScimAttribute? parent)
    {
        var (attribute, sub) = Resolve(path, kind, parent);
        var subName = parent is null ? ScimAttributes.Split(path).Sub : null;
        var value = Get(parent is null ? Container(node, path, kind) : node, parent is null ? ScimAttributes.Split(path).Attribute : path);
        var target = sub ?? (attribute.MultiValued && attribute.Sub is not null ? attribute.Find("value") : null) ?? attribute;
        var caseExact = target.CaseExact || attribute.Name == "meta";

        IEnumerable<JsonNode?> leaves = value switch
        {
            JsonArray items when subName is not null => items.Select(i => Get(i as JsonObject, subName)),
            JsonArray items when attribute.Sub is not null => items.Select(i => Get(i as JsonObject, "value")),
            JsonArray items => items,
            JsonObject complex when subName is not null => [Get(complex, subName)],
            _ => [value],
        };
        return (leaves.OfType<JsonNode>().ToList(), (caseExact, target.Type));
    }

    private static (ScimAttribute Attribute, ScimAttribute? Sub) Resolve(string path, ScimResourceKind kind, ScimAttribute? parent)
    {
        if (parent is not null)
            return (parent.Find(path) ?? throw Unknown(path), null);
        var (schema, name, subName) = ScimAttributes.Split(path);
        var attribute = ScimAttributes.Under(kind, schema) is { } attributes ? ScimAttributes.Find(attributes, name) : null;
        if (attribute is null)
            throw Unknown(path);
        if (subName is null)
            return (attribute, null);
        return (attribute, attribute.Find(subName) ?? throw Unknown(path));
    }

    private static JsonObject? Container(JsonObject resource, string path, ScimResourceKind kind)
        => ScimAttributes.IsExtension(ScimAttributes.Split(path).Schema) ? Get(resource, ScimSchemas.EnterpriseUser) as JsonObject : resource;

    internal static JsonNode? Get(JsonObject? node, string name)
        => node?.FirstOrDefault(p => p.Key.Equals(name, StringComparison.OrdinalIgnoreCase)).Value;

    private static ScimException Unknown(string path) => new(400, ScimErrorTypes.InvalidFilter, $"'{path}' is not an attribute of this resource.");
}
