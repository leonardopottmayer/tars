using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Pottmayer.Tars.Core.Primitives.Json;

/// <summary>
/// Writes a <see cref="long"/> as a string, since JavaScript loses precision past 2⁵³. A JSON number is
/// also read, for payloads written before the convention. Use <see cref="int"/> for values that fit 2⁵³.
/// </summary>
public sealed partial class Int64StringJsonConverter : JsonConverter<long>
{
    /// <inheritdoc/>
    public override long Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        if (reader.TokenType == JsonTokenType.Number)
            return reader.GetInt64();

        var text = reader.GetString();
        if (text is null || !Pattern().IsMatch(text) || !long.TryParse(text, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var value))
            throw new JsonException($"'{text}' is not an integer string.");

        return value;
    }

    /// <inheritdoc/>
    public override void Write(Utf8JsonWriter writer, long value, JsonSerializerOptions options)
        => writer.WriteStringValue(value.ToString(CultureInfo.InvariantCulture));

    [GeneratedRegex(@"^-?(0|[1-9][0-9]*)$")]
    private static partial Regex Pattern();
}
