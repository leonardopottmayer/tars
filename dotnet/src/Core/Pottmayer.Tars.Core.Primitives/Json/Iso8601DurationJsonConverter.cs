using System.Text.Json;
using System.Text.Json.Serialization;
using System.Xml;

namespace Pottmayer.Tars.Core.Primitives.Json;

/// <summary>Writes and reads a <see cref="TimeSpan"/> as an ISO 8601 duration (<c>"PT15M"</c>).</summary>
public sealed class Iso8601DurationJsonConverter : JsonConverter<TimeSpan>
{
    /// <inheritdoc/>
    public override TimeSpan Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        var text = reader.GetString();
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
