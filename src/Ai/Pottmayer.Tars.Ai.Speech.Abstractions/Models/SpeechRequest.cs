using System.Text;

namespace Pottmayer.Tars.Ai.Speech.Abstractions.Models;

/// <summary>
/// One text-to-speech request. <see cref="Voice"/> is one of the provider's
/// <see cref="ISpeechClient.Voices"/>; <see cref="Style"/> is an optional instruction in plain language on
/// how to say it ("dry and sarcastic, quick pace"), for providers whose models take one.
/// </summary>
public sealed record SpeechRequest(
    string Model,
    string Text,
    string Voice,
    string? Style = null,
    string? ApiKey = null)
{
    /// <summary>
    /// The provider credential for this one call; overrides the configured key when set (each end user
    /// bringing their own key). Leave <c>null</c> to use the configured default.
    /// </summary>
    public string? ApiKey { get; init; } = ApiKey;

    // Keep the secret out of ToString/logs: records print every member by default.
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Model = ").Append(Model);
        builder.Append(", Voice = ").Append(Voice);
        builder.Append(", Style = ").Append(Style);
        builder.Append(", Text = ").Append(Text.Length).Append(" chars");
        builder.Append(", ApiKey = ").Append(ApiKey is null ? "null" : "***");
        return true;
    }
}
