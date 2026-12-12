using System.Text.Json;
using System.Text.Json.Serialization;

namespace Pottmayer.Tars.Core.Primitives.Json;

/// <summary>
/// The JSON conventions of the Tars spec (<c>spec/json.md</c>): camelCase names, decimals and
/// <see cref="long"/> as strings, enums as kebab-case strings, <see cref="DateTimeOffset"/> in UTC
/// with <c>Z</c>, and <see cref="TimeSpan"/> as an ISO 8601 duration.
/// </summary>
/// <remarks>
/// Every piece stays replaceable: remove a converter from <see cref="JsonSerializerOptions.Converters"/>
/// to change it globally, or put <c>[JsonConverter]</c> on a property to change one field. Readers are
/// lenient on purpose: decimals, longs and enums written as numbers are still accepted, so payloads
/// written before the conventions keep deserializing.
/// </remarks>
public static class TarsJson
{
    /// <summary>Creates options with web defaults plus the Tars conventions.</summary>
    public static JsonSerializerOptions CreateOptions() => Apply(new JsonSerializerOptions(JsonSerializerDefaults.Web));

    /// <summary>Applies the Tars conventions to existing options and returns them.</summary>
    public static JsonSerializerOptions Apply(JsonSerializerOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);

        options.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
        options.Converters.Add(new DecimalStringJsonConverter());
        options.Converters.Add(new Int64StringJsonConverter());
        options.Converters.Add(new UtcDateTimeOffsetJsonConverter());
        options.Converters.Add(new Iso8601DurationJsonConverter());
        options.Converters.Add(new JsonStringEnumConverter(JsonNamingPolicy.KebabCaseLower));
        return options;
    }
}
