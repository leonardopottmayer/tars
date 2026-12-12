using System.Text.Json;
using System.Text.Json.Serialization;
using AwesomeAssertions;
using Pottmayer.Tars.Core.Primitives.Json;

namespace Pottmayer.Tars.Core.Tests.Unit.Json;

public sealed class TarsJsonTests
{
    private static readonly JsonSerializerOptions Options = TarsJson.CreateOptions();

    private enum Status { Active, PendingConfirmation }

    private sealed record Sample(
        decimal Amount, decimal? Optional, long Counter, int Small, Status Status,
        DateTimeOffset At, DateOnly Day, TimeOnly Time, TimeSpan Duration, Guid Id);

    private sealed record Custom([property: JsonConverter(typeof(JsonStringEnumConverter))] Status Status);

    [Fact]
    public void Writes_every_value_as_the_spec_says()
    {
        var sample = new Sample(
            149.90m, null, 9007199254740993, 42, Status.PendingConfirmation,
            new DateTimeOffset(2026, 12, 11, 15, 30, 0, TimeSpan.FromHours(-3)),
            new DateOnly(2026, 12, 11), new TimeOnly(8, 30), TimeSpan.FromMinutes(15),
            Guid.Parse("0193B2A4-7C1E-7A3F-9D2E-5F6A7B8C9D0E"));

        var json = JsonSerializer.Serialize(sample, Options);

        json.Should().Be(
            """{"amount":"149.90","optional":null,"counter":"9007199254740993","small":42,"status":"pending-confirmation","at":"2026-12-11T18:30:00Z","day":"2026-12-11","time":"08:30:00","duration":"PT15M","id":"0193b2a4-7c1e-7a3f-9d2e-5f6a7b8c9d0e"}""");
        JsonSerializer.Deserialize<Sample>(json, Options).Should().Be(sample);
    }

    [Fact]
    public void Reads_numbers_written_before_the_conventions()
    {
        var read = JsonSerializer.Deserialize<Sample>(
            """{"amount":149.9,"counter":7,"status":1,"at":"2026-12-11T18:30:00+00:00","duration":"PT1H"}""", Options)!;

        read.Amount.Should().Be(149.9m);
        read.Counter.Should().Be(7);
        read.Status.Should().Be(Status.PendingConfirmation);
        read.Duration.Should().Be(TimeSpan.FromHours(1));
    }

    [Fact]
    public void Reads_a_duration_written_before_the_conventions()
        => JsonSerializer.Deserialize<TimeSpan>("\"00:00:12.5\"", Options).Should().Be(TimeSpan.FromSeconds(12.5));

    [Fact]
    public void Rejects_a_duration_that_is_neither_format()
    {
        var read = () => JsonSerializer.Deserialize<TimeSpan>("\"soon\"", Options);
        read.Should().Throw<JsonException>();
    }

    [Fact]
    public void Rejects_an_integer_string_that_is_not_one()
    {
        var read = () => JsonSerializer.Deserialize<long>("\"1.5\"", Options);
        read.Should().Throw<JsonException>();
    }

    [Fact]
    public void A_property_converter_overrides_the_convention()
        => JsonSerializer.Serialize(new Custom(Status.PendingConfirmation), Options)
            .Should().Be("""{"status":"PendingConfirmation"}""");
}
