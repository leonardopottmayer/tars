using System.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.Options;
using System.Text.Json.Serialization;

namespace Pottmayer.Tars.Web.Http.AspNetCore.Problems;

/// <summary>
/// Writes an <see cref="HttpProblem"/> as <c>application/problem+json</c>, filling <c>instance</c>
/// with the request path and <c>traceId</c> when <see cref="WebHttpOptions.IncludeTraceId"/> is on, or
/// as the Tars error envelope when <see cref="WebHttpOptions.ErrorFormat"/> asks for it.
/// Works as an MVC action result and as a minimal API result.
/// </summary>
public sealed class HttpProblemResult(HttpProblem problem) : IActionResult, IResult, IStatusCodeHttpResult, IValueHttpResult
{
    public HttpProblem Problem { get; } = problem;

    int? IStatusCodeHttpResult.StatusCode => Problem.Status;
    object? IValueHttpResult.Value => Problem;

    public Task ExecuteResultAsync(ActionContext context) => ExecuteAsync(context.HttpContext);

    public Task ExecuteAsync(HttpContext httpContext)
    {
        Problem.Instance ??= httpContext.Request.Path.HasValue ? httpContext.Request.Path.Value : null;

        var options = httpContext.RequestServices?.GetService<IOptionsMonitor<WebHttpOptions>>()?.CurrentValue;
        if (Problem.TraceId is null && options?.IncludeTraceId == true)
            Problem.TraceId = TraceIdOf(httpContext);

        httpContext.Response.StatusCode = Problem.Status;

        if (options?.ErrorFormat == HttpErrorFormat.Envelope)
            return httpContext.Response.WriteAsJsonAsync(ToEnvelope(Problem), (System.Text.Json.JsonSerializerOptions?)null, "application/json");

        return httpContext.Response.WriteAsJsonAsync(Problem, (System.Text.Json.JsonSerializerOptions?)null, HttpProblem.ContentType);
    }

    /// <summary>The same error in the Tars envelope; a field error's pointer (<c>#/items/0/name</c>) becomes <c>items.0.name</c>.</summary>
    internal static ErrorEnvelope ToEnvelope(HttpProblem problem) => new(
        problem.Code,
        problem.Detail ?? problem.Title,
        problem.Errors?.Select(e => new ErrorEnvelopeField(e.Pointer.TrimStart('#', '/').Replace('/', '.'), e.Detail)).ToList(),
        problem.TraceId);

    internal sealed record ErrorEnvelope(
        [property: JsonPropertyName("errorCode")] string ErrorCode,
        [property: JsonPropertyName("errorMessage")] string ErrorMessage,
        [property: JsonPropertyName("fieldErrors")] IReadOnlyList<ErrorEnvelopeField>? FieldErrors,
        [property: JsonPropertyName("traceId")] string? TraceId)
    {
        [JsonPropertyName("success")] public bool Success => false;
    }

    internal sealed record ErrorEnvelopeField(
        [property: JsonPropertyName("code")] string Code,
        [property: JsonPropertyName("message")] string Message);

    internal static string TraceIdOf(HttpContext httpContext)
        => Activity.Current?.TraceId.ToHexString() is { Length: > 0 } id && id != "00000000000000000000000000000000"
            ? id
            : httpContext.TraceIdentifier;
}
