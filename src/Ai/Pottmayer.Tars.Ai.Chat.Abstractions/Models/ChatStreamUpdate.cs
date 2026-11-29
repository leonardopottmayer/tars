namespace Pottmayer.Tars.Ai.Chat.Abstractions.Models;

/// <summary>
/// One step of a streamed completion. While the model writes, updates carry a <see cref="TextDelta"/> to
/// append; the last update carries the whole <see cref="Completion"/> (text, tool calls with their
/// signatures, usage), the same one <see cref="IAiChatCompletionClient.CompleteAsync"/> would return.
/// </summary>
public sealed record ChatStreamUpdate(string? TextDelta = null, ChatCompletion? Completion = null);
