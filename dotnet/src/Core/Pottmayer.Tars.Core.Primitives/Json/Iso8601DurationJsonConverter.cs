using System.Text.Json;
using System.Text.Json.Serialization;
using System.Xml;

namespace Pottmayer.Tars.Core.Primitives.Json;

/// <summary>
/// Writes a <see cref="TimeSpan"/> as an ISO 8601 duration (<c>"PT15M"</c>). Reads that too, and also
/// .NET's own <c>"00:15:00"</c>, so data written before the convention still reads.
/// </summary>
public sealed class Iso8601DurationJsonConverter : JsonConverter<TimeSpan>
{
    /// <inheritdoc/>
    public override TimeSpan Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        var text = reader.GetString();
        if (text is not null && !text.StartsWith('P') && !text.StartsWith("-P", StringComparison.Ordinal)
            && TimeSpan.TryParse(text, System.Globalization.CultureInfo.InvariantCulture, out var legacy))
            return legacy;

        try
        {
            return XmlConvert.ToTimeSpan(text!);
        }
        catch (Exception ex) when (ex is FormatException or ArgumentNullException or OverflowException)
        {
            throw new JsonException($"'{text}' is not an ISO 8601 duration.", ex);
        }
    }

    /// <inheritdoc/>
    public override void Write(Utf8JsonWriter writer, TimeSpan value, JsonSerializerOptions options)
        => writer.WriteStringValue(XmlConvert.ToString(value));
}
