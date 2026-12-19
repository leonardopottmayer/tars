using System.Text.Json.Nodes;
using Pottmayer.Tars.Security.Scim.Abstractions;

namespace Pottmayer.Tars.Security.Scim;

/// <summary>The discovery documents (RFC 7644, section 4): what the service provider supports, its resource types and schemas.</summary>
public static class ScimDiscovery
{
    public static JsonObject ServiceProviderConfig(string baseUrl) => new()
    {
        ["schemas"] = new JsonArray("urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"),
        ["patch"] = new JsonObject { ["supported"] = true },
        ["bulk"] = new JsonObject { ["supported"] = false, ["maxOperations"] = 0, ["maxPayloadSize"] = 0 },
        ["filter"] = new JsonObject { ["supported"] = true, ["maxResults"] = ScimService.MaxResults },
        ["changePassword"] = new JsonObject { ["supported"] = false },
        ["sort"] = new JsonObject { ["supported"] = false },
        ["etag"] = new JsonObject { ["supported"] = false },
        ["authenticationSchemes"] = new JsonArray(new JsonObject
        {
            ["type"] = "oauthbearertoken",
            ["name"] = "OAuth Bearer Token",
            ["description"] = "An access token with the scim scope.",
        }),
        ["meta"] = new JsonObject { ["resourceType"] = "ServiceProviderConfig", ["location"] = $"{baseUrl}/ServiceProviderConfig" },
    };

    public static JsonObject ResourceTypes(string baseUrl) => List(
        ResourceType("User", "/Users", ScimSchemas.User, baseUrl, new JsonArray(new JsonObject { ["schema"] = ScimSchemas.EnterpriseUser, ["required"] = false })),
        ResourceType("Group", "/Groups", ScimSchemas.Group, baseUrl, null));

    public static JsonObject Schemas(string baseUrl) => List(
        Schema(ScimSchemas.User, "User", ScimAttributes.User, baseUrl),
        Schema(ScimSchemas.EnterpriseUser, "EnterpriseUser", ScimAttributes.EnterpriseUser, baseUrl),
        Schema(ScimSchemas.Group, "Group", ScimAttributes.Group, baseUrl));

    private static JsonObject ResourceType(string name, string endpoint, string schema, string baseUrl, JsonArray? extensions)
    {
        var type = new JsonObject
        {
            ["schemas"] = new JsonArray("urn:ietf:params:scim:schemas:core:2.0:ResourceType"),
            ["id"] = name,
            ["name"] = name,
            ["endpoint"] = endpoint,
            ["schema"] = schema,
            ["meta"] = new JsonObject { ["resourceType"] = "ResourceType", ["location"] = $"{baseUrl}/ResourceTypes/{name}" },
        };
        if (extensions is not null)
            type["schemaExtensions"] = extensions;
        return type;
    }

    private static JsonObject Schema(string id, string name, IReadOnlyList<ScimAttribute> attributes, string baseUrl) => new()
    {
        ["schemas"] = new JsonArray("urn:ietf:params:scim:schemas:core:2.0:Schema"),
        ["id"] = id,
        ["name"] = name,
        // meta is common to every resource (RFC 7643, section 3.1), not part of a schema.
        ["attributes"] = new JsonArray(attributes.Where(a => a.Name != "meta").Select(Attribute).ToArray<JsonNode>()),
        ["meta"] = new JsonObject { ["resourceType"] = "Schema", ["location"] = $"{baseUrl}/Schemas/{id}" },
    };

    private static JsonObject Attribute(ScimAttribute a)
    {
        var json = new JsonObject
        {
            ["name"] = a.Name,
            ["type"] = a.Type,
            ["multiValued"] = a.MultiValued,
            ["required"] = a.Required,
            ["caseExact"] = a.CaseExact,
            ["mutability"] = a.ReadOnly ? "readOnly" : "readWrite",
            ["returned"] = "default",
            ["uniqueness"] = a.Name is "id" ? "global" : a.Name is "userName" or "displayName" && a.Required ? "server" : "none",
        };
        if (a.Sub is not null)
            json["subAttributes"] = new JsonArray(a.Sub.Select(Attribute).ToArray<JsonNode>());
        return json;
    }

    private static JsonObject List(params JsonObject[] resources) => new()
    {
        ["schemas"] = new JsonArray(ScimSchemas.ListResponse),
        ["totalResults"] = resources.Length,
        ["startIndex"] = 1,
        ["itemsPerPage"] = resources.Length,
        ["Resources"] = new JsonArray(resources.ToArray<JsonNode>()),
    };
}
