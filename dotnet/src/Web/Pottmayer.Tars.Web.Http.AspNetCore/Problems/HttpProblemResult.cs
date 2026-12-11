using System.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.Options;

namespace Pottmayer.Tars.Web.Http.AspNetCore.Problems;

/// <summary>
/// Writes an <see cref="HttpProblem"/> as <c>application/problem+json</c>, filling <c>instance</c>
/// with the request path and <c>traceId</c> when <see cref="WebHttpOptions.IncludeTraceId"/> is on.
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

        if (Problem.TraceId is null
            && httpContext.RequestServices?.GetService<IOptionsMonitor<WebHttpOptions>>()?.CurrentValue.IncludeTraceId == true)
            Problem.TraceId = TraceIdOf(httpContext);

        httpContext.Response.StatusCode = Problem.Status;
        return httpContext.Response.WriteAsJsonAsync(Problem, (System.Text.Json.JsonSerializerOptions?)null, HttpProblem.ContentType);
    }

    internal static string TraceIdOf(HttpContext httpContext)
        => Activity.Current?.TraceId.ToHexString() is { Length: > 0 } id && id != "00000000000000000000000000000000"
            ? id
            : httpContext.TraceIdentifier;
}
