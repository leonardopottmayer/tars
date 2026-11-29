namespace Pottmayer.Tars.Ai.Chat.Abstractions.Models;

/// <summary>
/// Token accounting for one completion, for cost and quality tracking. Zero when the provider did not report it.
/// <see cref="CachedPromptTokens"/> is the part of <see cref="PromptTokens"/> served from the provider's cache
/// (billed cheaper); <see cref="ThinkingTokens"/> is reasoning the model did before answering, billed as output
/// on top of <see cref="CompletionTokens"/>.
/// </summary>
public sealed record TokenUsage(int PromptTokens, int CompletionTokens, int CachedPromptTokens = 0, int ThinkingTokens = 0);
