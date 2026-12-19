using System.Text.Json;
using System.Text.Json.Nodes;
using Pottmayer.Tars.Security.Scim.Abstractions;

namespace Pottmayer.Tars.Security.Scim;

/// <summary>
/// Applies a PatchOp (RFC 7644, section 3.5.2) to a resource's JSON as spec/scim.md says: in order, all or nothing,
/// <c>op</c> case-insensitive. Attributes the service provider doesn't keep, and read-only ones, are skipped.
/// </summary>
public static class ScimPatch
{
    /// <summary>The patched copy of <paramref name="resource"/>; <paramref name="resource"/> itself is left as it was.</summary>
    /// <exception cref="ScimException">400 with <c>invalidSyntax</c>, <c>invalidPath</c>, <c>noTarget</c> or <c>mutability</c>.</exception>
    public static JsonObject Apply(JsonObject resource, JsonNode? request, ScimResourceKind kind)
    {
        if (ScimFilters.Get(request as JsonObject, "Operations") is not JsonArray operations)
            throw Syntax("A PatchOp needs an Operations list.");

        var patched = resource.DeepClone().AsObject();
        foreach (var operation in operations)
        {
            if (operation is not JsonObject o || ScimFilters.Get(o, "op") is not JsonValue op || op.GetValueKind() != JsonValueKind.String)
                throw Syntax("Every operation needs an op.");
            var name = op.GetValue<string>().ToLowerInvariant();
            if (name is not ("add" or "replace" or "remove"))
                throw Syntax($"'{op}' is not add, replace or remove.");
            var path = ScimFilters.Get(o, "path") is JsonValue p && p.GetValueKind() == JsonValueKind.String ? p.GetValue<string>() : null;
            Apply(patched, name, path, ScimFilters.Get(o, "value")?.DeepClone(), kind);
        }
        return patched;
    }

    private static void Apply(JsonObject resource, string op, string? path, JsonNode? value, ScimResourceKind kind)
    {
        if (path is null)
        {
            if (op == "remove")
                throw new ScimException(400, ScimErrorTypes.NoTarget, "remove needs a path.");
            if (value is not JsonObject attributes)
                throw Syntax("Without a path, the value is an object of attributes.");
            foreach (var (name, attribute) in attributes.ToList())
            {
                // An extension as a whole ({"urn:…:enterprise:2.0:User": {...}}) is each of its attributes.
                if (ScimAttributes.IsExtension(name) && attribute is JsonObject extension)
                    foreach (var (extensionKey, extensionValue) in extension.ToList())
                        Apply(resource, op, $"{name}:{extensionKey}", extensionValue?.DeepClone(), kind);
                else
                    Apply(resource, op, name, attribute?.DeepClone(), kind);
            }
            return;
        }

        var target = ScimFilterParser.ParsePath(path);
        var attributeDefinition = ScimAttributes.Under(kind, target.Schema) is { } known ? ScimAttributes.Find(known, target.Attribute) : null;
        if (attributeDefinition is null || attributeDefinition.ReadOnly)
            return;
        if (target.Filter is not null)
        {
            try { ScimFilters.Check(target.Filter, kind, attributeDefinition); }
            catch (ScimException e) { throw new ScimException(400, ScimErrorTypes.InvalidPath, e.Message); }
        }
        var subDefinition = target.Sub is null ? null : attributeDefinition.Find(target.Sub);
        if (target.Sub is not null && subDefinition is null)
            return;
        if (op == "remove" && attributeDefinition.Required && target.Filter is null && target.Sub is null)
            throw new ScimException(400, ScimErrorTypes.Mutability, $"{attributeDefinition.Name} is required.");

        var container = ScimAttributes.IsExtension(target.Schema) ? Extension(resource, op != "remove") : resource;
        if (container is null)
            return;
        var key = Key(container, attributeDefinition.Name);

        if (target.Filter is not null)
            Filtered(container, key, op, target.Filter, subDefinition?.Name, value, kind, attributeDefinition);
        else if (subDefinition is not null)
            Sub(container, key, op, subDefinition.Name, value);
        else
            Whole(container, key, op, value, attributeDefinition);

        if (container != resource && container.Count == 0)
            resource.Remove(Key(resource, ScimSchemas.EnterpriseUser));
    }

    private static void Whole(JsonObject container, string key, string op, JsonNode? value, ScimAttribute attribute)
    {
        var existing = container[key];
        if (op == "remove")
        {
            // With a value list, only the values with those "value"s go: how Entra and Okta remove group members.
            if (value is JsonArray removed && existing is JsonArray items)
            {
                var values = removed.Select(r => ValueOf(r)).ToHashSet();
                foreach (var item in items.Where(i => values.Contains(ValueOf(i))).ToList())
                    items.Remove(item);
                if (items.Count == 0)
                    container.Remove(key);
            }
            else
                container.Remove(key);
            return;
        }

        if (attribute.MultiValued)
        {
            var values = value as JsonArray ?? [value];
            if (op == "replace" || existing is not JsonArray items)
            {
                container[key] = new JsonArray(values.Select(v => v?.DeepClone()).ToArray());
                return;
            }
            foreach (var v in values)
                if (v is not null && !items.Any(i => ValueOf(i) is { } present && present == ValueOf(v)))
                    items.Add(v.DeepClone());
            return;
        }

        if (attribute.Sub is not null && existing is JsonObject current && value is JsonObject changes)
            foreach (var (name, change) in changes.ToList())
                current[Key(current, attribute.Find(name)?.Name ?? name)] = change?.DeepClone();
        else
            container[key] = value;
    }

    private static void Sub(JsonObject container, string key, string op, string sub, JsonNode? value)
    {
        var existing = container[key];
        IEnumerable<JsonObject> targets = existing switch
        {
            JsonArray items => items.OfType<JsonObject>(),
            JsonObject complex => [complex],
            _ when op == "remove" => [],
            _ => [(JsonObject)(container[key] = new JsonObject())],
        };
        foreach (var t in targets.ToList())
        {
            if (op == "remove")
                t.Remove(Key(t, sub));
            else
                t[Key(t, sub)] = value?.DeepClone();
        }
        if (container[key] is JsonObject { Count: 0 })
            container.Remove(key);
    }

    private static void Filtered(JsonObject container, string key, string op, ScimFilter filter, string? sub, JsonNode? value, ScimResourceKind kind, ScimAttribute attribute)
    {
        var items = container[key] as JsonArray;
        var matches = items?.OfType<JsonObject>().Where(i => ScimFilters.Evaluate(filter, i, kind, attribute)).ToList() ?? [];
        if (matches.Count == 0)
        {
            if (op == "remove")
                return;
            throw new ScimException(400, ScimErrorTypes.NoTarget, "The value filter matches no value.");
        }

        foreach (var match in matches)
        {
            if (sub is not null)
            {
                if (op == "remove") match.Remove(Key(match, sub));
                else match[Key(match, sub)] = value?.DeepClone();
            }
            else if (op == "remove")
                items!.Remove(match);
            else if (value is JsonObject changes)
            {
                if (op == "replace")
                    match.Clear();
                foreach (var (name, change) in changes.ToList())
                    match[Key(match, name)] = change?.DeepClone();
            }
            else
                throw Syntax("A value filter without a sub-attribute takes an object value.");
        }
        if (items!.Count == 0)
            container.Remove(key);
    }

    private static JsonObject? Extension(JsonObject resource, bool create)
    {
        if (ScimFilters.Get(resource, ScimSchemas.EnterpriseUser) is JsonObject extension)
            return extension;
        if (!create)
            return null;
        var created = new JsonObject();
        resource[ScimSchemas.EnterpriseUser] = created;
        return created;
    }

    // The key as the object spells it, or the attribute's own name when it isn't there.
    private static string Key(JsonObject json, string name)
        => json.FirstOrDefault(p => p.Key.Equals(name, StringComparison.OrdinalIgnoreCase)).Key ?? name;

    private static string? ValueOf(JsonNode? node)
        => (node as JsonObject is { } o ? ScimFilters.Get(o, "value") : node) is JsonValue v && v.GetValueKind() == JsonValueKind.String ? v.GetValue<string>() : null;

    private static ScimException Syntax(string detail) => new(400, ScimErrorTypes.InvalidSyntax, detail);
}
