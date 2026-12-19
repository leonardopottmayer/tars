using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Pottmayer.Tars.Security.Scim;
using Pottmayer.Tars.Security.Scim.Abstractions;

namespace Pottmayer.Tars.Security.Tests.Unit.Conformance;

/// <summary>spec/conformance/scim.json: filters, the filters that don't parse, and PATCH.</summary>
public class ScimConformanceTests
{
    private const string File = "scim.json";
    private static readonly DateTimeOffset Now = new(2026, 12, 19, 12, 0, 0, TimeSpan.Zero);

    public static TheoryData<string> FilterCases => ConformanceVectors.Cases(File, "filters");
    public static TheoryData<string> InvalidFilterCases => ConformanceVectors.Cases(File, "invalidFilters");
    public static TheoryData<string> PatchCases => ConformanceVectors.Cases(File, "patches");

    [Theory]
    [MemberData(nameof(FilterCases))]
    public void Parses_filters_into_the_tree(string json)
    {
        var c = JsonNode.Parse(json)!;
        var tree = Tree(ScimFilterParser.Parse(c["filter"]!.GetValue<string>()));
        JsonNode.DeepEquals(tree, c["tree"]).Should().BeTrue($"{c["filter"]} gave {tree.ToJsonString()}");
    }

    [Theory]
    [MemberData(nameof(InvalidFilterCases))]
    public void Refuses_filters_that_do_not_parse(string json)
    {
        var c = JsonNode.Parse(json)!;
        var parse = () => ScimFilterParser.Parse(c["filter"]!.GetValue<string>());
        parse.Should().Throw<ScimException>(c["reason"]!.GetValue<string>()).Which.Should().BeEquivalentTo(new { Status = 400, ScimType = ScimErrorTypes.InvalidFilter });
    }

    [Theory]
    [MemberData(nameof(PatchCases))]
    public void Applies_patches(string json)
    {
        var c = JsonNode.Parse(json)!;
        var vectors = JsonNode.Parse(System.IO.File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Conformance", File)))!;
        var isUser = c["resource"]!.GetValue<string>() == "user";
        var resource = vectors[isUser ? "user" : "group"]!.AsObject();
        var request = new JsonObject { ["schemas"] = new JsonArray(ScimSchemas.PatchOp), ["Operations"] = c["operations"]!.DeepClone() };

        // As the service does it: the stored resource's JSON, patched, read back into a resource.
        Func<JsonObject> patch = isUser
            ? () => ScimJson.ToJson(ScimJson.ToUser(ScimPatch.Apply(ScimJson.ToJson(ScimJson.ToUser(resource, "u1", Now, Now), null), request, ScimResourceKind.User), "u1", Now, Now), null)
            : () => ScimJson.ToJson(ScimJson.ToGroup(ScimPatch.Apply(ScimJson.ToJson(ScimJson.ToGroup(resource, "g1", Now, Now), null), request, ScimResourceKind.Group), "g1", Now, Now), null);

        if (c["status"] is { } status)
        {
            patch.Should().Throw<ScimException>(c["reason"]!.GetValue<string>())
                .Which.Should().BeEquivalentTo(new { Status = int.Parse(status.GetValue<string>()), ScimType = c["scimType"]?.GetValue<string>() });
            return;
        }
        var result = patch();
        result.Remove("meta");
        JsonNode.DeepEquals(result, c["result"]).Should().BeTrue($"{c["reason"]}: got {result.ToJsonString()}");
    }

    private static JsonNode Tree(ScimFilter filter) => filter switch
    {
        ScimComparison x => new JsonObject { ["op"] = x.Op, ["path"] = x.Path, ["value"] = x.Value is null ? null : JsonSerializer.SerializeToNode(x.Value) },
        ScimPresent x => new JsonObject { ["op"] = "pr", ["path"] = x.Path },
        ScimLogical x => new JsonObject { ["op"] = x.Op, ["left"] = Tree(x.Left), ["right"] = Tree(x.Right) },
        ScimNot x => new JsonObject { ["op"] = "not", ["filter"] = Tree(x.Filter) },
        ScimValuePath x => new JsonObject { ["op"] = "valuePath", ["path"] = x.Path, ["filter"] = Tree(x.Filter) },
        _ => throw new ArgumentOutOfRangeException(nameof(filter)),
    };
}
