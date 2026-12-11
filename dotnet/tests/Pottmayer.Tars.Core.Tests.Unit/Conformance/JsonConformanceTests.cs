using System.Text.Json;
using AwesomeAssertions;
using Pottmayer.Tars.Core.Primitives.Json;

namespace Pottmayer.Tars.Core.Tests.Unit.Conformance;

/// <summary>Checks the JSON conventions against spec/conformance/json-decimals.json.</summary>
public sealed class JsonConformanceTests
{
    private static readonly JsonSerializerOptions Options = TarsJson.CreateOptions();

    public static TheoryData<string> ParseCases => ConformanceVectors.Cases("json-decimals.json", "parse");
    public static TheoryData<string> EqualCases => ConformanceVectors.Cases("json-decimals.json", "equal");

    [Theory]
    [MemberData(nameof(ParseCases))]
    public void Decimal_strings_are_accepted_only_when_the_spec_says_so(string raw)
    {
        var @case = JsonDocument.Parse(raw).RootElement;
        var value = @case.GetProperty("value").GetString()!;
        var json = JsonSerializer.Serialize(value);

        var read = () => JsonSerializer.Deserialize<decimal>(json, Options);

        if (@case.GetProperty("valid").GetBoolean())
            read.Should().NotThrow();
        else
            read.Should().Throw<JsonException>();
    }

    [Theory]
    [MemberData(nameof(EqualCases))]
    public void Decimal_strings_compare_by_value(string raw)
    {
        var @case = JsonDocument.Parse(raw).RootElement;
        var a = JsonSerializer.Deserialize<decimal>(JsonSerializer.Serialize(@case.GetProperty("a").GetString()), Options);
        var b = JsonSerializer.Deserialize<decimal>(JsonSerializer.Serialize(@case.GetProperty("b").GetString()), Options);

        (a == b).Should().Be(@case.GetProperty("equal").GetBoolean());
    }
}
