using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Problems;

namespace Pottmayer.Tars.Web.Http.AspNetCore.Extensions;

/// <summary>
/// Turns a <see cref="Result"/> into an HTTP response: the value itself on success (200, or 204
/// when there is none), Problem Details on failure. The envelope, when the application turns it on,
/// is added by the response wrapper filters.
/// </summary>
public static class ResultHttpExtensions
{
    public static IActionResult ToActionResult<T>(this Result<T> result, IHttpErrorMapper mapper)
        where T : notnull
        => result.IsSuccess ? new OkObjectResult(result.Value) : ToProblem(result.Errors, mapper);

    public static IActionResult ToActionResult(this Result result, IHttpErrorMapper mapper)
        => result.IsSuccess ? new NoContentResult() : ToProblem(result.Errors, mapper);

    public static IResult ToHttpResult<T>(this Result<T> result, IHttpErrorMapper mapper)
        where T : notnull
        => result.IsSuccess ? Results.Ok(result.Value) : ToProblem(result.Errors, mapper);

    public static IResult ToHttpResult(this Result result, IHttpErrorMapper mapper)
        => result.IsSuccess ? Results.NoContent() : ToProblem(result.Errors, mapper);

    /// <summary>The first error decides the response, as it decides the status.</summary>
    private static HttpProblemResult ToProblem(IReadOnlyList<Error> errors, IHttpErrorMapper mapper)
        => new(errors.Count > 0
            ? mapper.Map(errors[0])
            : mapper.Map(new InvalidOperationException("A failed result carried no error.")));
}
