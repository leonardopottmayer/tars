namespace Pottmayer.Tars.Ai.Chat.Abstractions.Models;

/// <summary>
/// How much the model may reason before answering, for models that think. Less reasoning answers faster
/// and spends fewer (output-billed) tokens; a provider maps it onto its own knob (Gemini's thinking level,
/// OpenAI's reasoning effort). Leave it unset on <see cref="ChatRequest"/> to use the model's default.
/// </summary>
public enum ReasoningEffort
{
    Minimal,
    Low,
    Medium,
    High,
}
