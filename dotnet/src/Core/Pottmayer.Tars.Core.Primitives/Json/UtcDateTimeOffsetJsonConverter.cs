using System.Text.Json;
using System.Text.Json.Serialization;

namespace Pottmayer.Tars.Core.Primitives.Json;

/// <summary>
/// Writes a <see cref="DateTimeOffset"/> as an RFC 3339 instant in UTC with <c>Z</c>
/// (<c>"2026-12-11T18:30:00Z"</c>); reads any RFC 3339 offset.
/// </summary>
public sealed class UtcDateTimeOffsetJsonConverter : JsonConverter<DateTimeOffset>
{
    /// <inheritdoc/>
    public override DateTimeOffset Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        => reader.GetDateTimeOffset();

    /// <inheritdoc/>
    public override void Write(Utf8JsonWriter writer, DateTimeOffset value, JsonSerializerOptions options)
        => writer.WriteStringValue(value.UtcDateTime);
}
