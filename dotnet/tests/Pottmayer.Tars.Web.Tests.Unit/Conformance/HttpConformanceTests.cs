using System.Text.Json;
using AwesomeAssertions;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Http.Abstractions;

namespace Pottmayer.Tars.Web.Tests.Unit.Conformance;

/// <summary>spec/conformance/http-error-status.json and error-codes.json.</summary>
public class HttpConformanceTests
{
    public static TheoryData<string> Statuses => ConformanceVectors.Cases("http-error-status.json");
    public static TheoryData<string> Codes => ConformanceVectors.Cases("error-codes.json");

    [Theory]
    [MemberData(nameof(Statuses))]
    public void Error_types_map_to_the_spec_status(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var type = Enum.Parse<ErrorType>(c.GetProperty("type").GetString()!.Replace("-", ""), ignoreCase: true);

        DefaultHttpErrorMapperTests.Create().MapToStatusCode(type).Should().Be(c.GetProperty("status").GetInt32(), json);
    }

    [Theory]
    [MemberData(nameof(Codes))]
    public void Error_codes_are_validated_as_the_spec_says(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;

        HttpProblem.IsValidCode(c.GetProperty("code").GetString()).Should().Be(c.GetProperty("valid").GetBoolean(), json);
    }

    [Fact]
    public void The_framework_codes_follow_the_spec()
        => typeof(TarsErrorCodes).GetFields().Select(f => (string)f.GetValue(null)!)
            .Should().OnlyContain(code => HttpProblem.IsValidCode(code) && code.StartsWith("Tars."));
}
