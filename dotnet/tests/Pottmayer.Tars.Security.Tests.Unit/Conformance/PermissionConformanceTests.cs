using System.Text.Json;
using AwesomeAssertions;
using Pottmayer.Tars.Security.Authorization;

namespace Pottmayer.Tars.Security.Tests.Unit.Conformance;

/// <summary>spec/conformance/permission-keys.json and permission-grants.json.</summary>
public class PermissionConformanceTests
{
    public static TheoryData<string> Keys => ConformanceVectors.Cases("permission-keys.json");
    public static TheoryData<string> Matches => ConformanceVectors.Cases("permission-grants.json", "matches");
    public static TheoryData<string> Grants => ConformanceVectors.Cases("permission-grants.json", "grants");

    [Theory]
    [MemberData(nameof(Keys))]
    public void Permission_keys_are_validated_as_the_spec_says(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;

        PermissionPatterns.IsValidKey(c.GetProperty("key").GetString())
            .Should().Be(c.GetProperty("valid").GetBoolean(), json);
    }

    [Theory]
    [MemberData(nameof(Matches))]
    public void Patterns_cover_keys_as_the_spec_says(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;

        PermissionPatterns.Matches(c.GetProperty("pattern").GetString()!, c.GetProperty("key").GetString()!)
            .Should().Be(c.GetProperty("covers").GetBoolean(), json);
    }

    [Theory]
    [MemberData(nameof(Grants))]
    public void Grants_combine_as_the_spec_says(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        string[] Strings(string name) => c.GetProperty(name).EnumerateArray().Select(e => e.GetString()!).ToArray();
        var allowed = Strings("roles").Concat(Strings("allow")).ToArray();
        var denied = Strings("deny");

        foreach (var expected in c.GetProperty("expect").EnumerateObject())
        {
            PermissionPatterns.IsGranted(expected.Name, allowed, denied)
                .Should().Be(expected.Value.GetBoolean(), $"{expected.Name} in {json}");
        }
    }
}
