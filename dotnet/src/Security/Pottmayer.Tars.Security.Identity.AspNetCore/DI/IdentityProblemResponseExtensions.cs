using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Http;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Problems;

namespace Pottmayer.Tars.Security.Identity.AspNetCore.DI;

/// <summary>
/// Wires JwtBearer's challenge (401) and forbidden (403) events so that, instead of an empty
/// body, they emit the same <see cref="HttpErrorResponse"/> envelope produced by the registered
/// <see cref="IHttpErrorMapper"/> — keeping middleware-level auth responses consistent with the
/// rest of the API.
/// </summary>
public static class IdentityProblemResponseExtensions
{
    public static JwtBearerOptions ConfigureTarsIdentityProblemResponses(
        this JwtBearerOptions options,
        Error? unauthorizedError = null,
        Error? forbiddenError = null)
    {
        var unauthorized = unauthorizedError ?? Error.Unauthorized(TarsErrorCodes.Unauthorized, string.Empty);
        var forbidden    = forbiddenError    ?? Error.Forbidden(TarsErrorCodes.Forbidden, string.Empty);

        options.Events ??= new JwtBearerEvents();

        options.Events.OnChallenge = async context =>
        {
            context.HandleResponse();
            // RFC 6750: the 401 still says how to authenticate, and why a sent token was refused.
            context.Response.Headers.WWWAuthenticate = context.AuthenticateFailure is null
                ? context.Options.Challenge
                : $"{context.Options.Challenge}{(context.Options.Challenge.Contains(' ') ? "," : "")} error=\"invalid_token\"";
            await WriteProblemAsync(context.HttpContext, StatusCodes.Status401Unauthorized, unauthorized);
        };

        options.Events.OnForbidden = context
            => WriteProblemAsync(context.HttpContext, StatusCodes.Status403Forbidden, forbidden);

        return options;
    }

    private static async Task WriteProblemAsync(HttpContext httpContext, int statusCode, Error error)
    {
        if (httpContext.Response.HasStarted)
            return;

        var problem = httpContext.RequestServices.GetRequiredService<IHttpErrorMapper>().Map(error);
        await new HttpProblemResult(new HttpProblem
        {
            Type   = problem.Type,
            Title  = DefaultHttpErrorMapper.TitleFor(statusCode),
            Status = statusCode,
            Detail = problem.Detail,
            Code   = problem.Code,
            Errors = problem.Errors
        }).ExecuteAsync(httpContext);
    }
}
