using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Pottmayer.Tars.Core.Primitives.Json;

/// <summary>
/// Writes a <see cref="decimal"/> as a string (<c>"149.90"</c>, scale kept) and reads the spec's
/// decimal strings. A JSON number is also read, for payloads written before the convention.
/// </summary>
public sealed partial class DecimalStringJsonConverter : JsonConverter<decimal>
{
    /// <summary>Whether <paramref name="value"/> is a decimal string as the spec defines it.</summary>
    public static bool IsValid(string? value) => value is not null && Pattern().IsMatch(value);

    /// <inheritdoc/>
    public override decimal Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        if (reader.TokenType == JsonTokenType.Number)
            return reader.GetDecimal();

        var text = reader.GetString();
        if (!IsValid(text))
            throw new JsonException($"'{text}' is not a decimal string.");

        return decimal.Parse(text!, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture);
    }

    /// <inheritdoc/>
    public override void Write(Utf8JsonWriter writer, decimal value, JsonSerializerOptions options)
        => writer.WriteStringValue(value.ToString(CultureInfo.InvariantCulture));

    [GeneratedRegex(@"^-?(0|[1-9][0-9]*)(\.[0-9]+)?$")]
    private static partial Regex Pattern();
}
