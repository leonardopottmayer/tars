using Pottmayer.Tars.Web.Http;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Problems;

namespace Pottmayer.Tars.Security.Identity.AspNetCore.ProblemDetails;

/// <summary>The Problem Details the Identity endpoints answer with (spec/http-responses.md).</summary>
public static class IdentityProblemDetails
{
    /// <summary>400, <c>Tars.Validation</c>: the request is malformed.</summary>
    public static HttpProblemResult Validation(string detail) => Create(400, TarsErrorCodes.Validation, detail);

    /// <summary>401, <c>Tars.Unauthorized</c>: the credentials or token were not accepted.</summary>
    public static HttpProblemResult Unauthorized(string detail = "Authentication failed.")
        => Create(401, TarsErrorCodes.Unauthorized, detail);

    private static HttpProblemResult Create(int status, string code, string detail)
        => new(new HttpProblem { Title = DefaultHttpErrorMapper.TitleFor(status), Status = status, Code = code, Detail = detail });
}
