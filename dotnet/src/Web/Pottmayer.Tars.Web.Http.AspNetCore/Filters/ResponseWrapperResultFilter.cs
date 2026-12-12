using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Attributes;
using Pottmayer.Tars.Web.Http.AspNetCore.Options;
using Pottmayer.Tars.Web.Http.Options;

namespace Pottmayer.Tars.Web.Http.AspNetCore.Filters;

/// <summary>
/// Wraps eligible MVC action results in Tars HTTP response envelopes.
/// </summary>
public sealed class ResponseWrapperResultFilter : IAsyncResultFilter
{
    private readonly IOptionsMonitor<WebHttpOptions> _optionsMonitor;
    private readonly IOptionsMonitor<WebHttpAspNetCoreOptions> _aspNetCoreOptionsMonitor;
    private readonly IWrapDecisionService _decisionService;

    public ResponseWrapperResultFilter(
        IOptionsMonitor<WebHttpOptions> optionsMonitor,
        IOptionsMonitor<WebHttpAspNetCoreOptions> aspNetCoreOptionsMonitor,
        IWrapDecisionService decisionService)
    {
        _optionsMonitor = optionsMonitor;
        _aspNetCoreOptionsMonitor = aspNetCoreOptionsMonitor;
        _decisionService = decisionService;
    }

    /// <inheritdoc/>
    public async Task OnResultExecutionAsync(ResultExecutingContext context, ResultExecutionDelegate next)
    {
        var options = _optionsMonitor.CurrentValue;

        if (!options.UseEnvelope)
        {
            await next();
            return;
        }

        var result = context.Result;

        if (IsSkippedResultType(result))
        {
            await next();
            return;
        }

        if (result is not ObjectResult objectResult)
        {
            if (result is EmptyResult or NoContentResult)
            {
                if (ShouldWrapForController(context, isAlreadyWrapped: false))
                {
                    var traceId = options.IncludeTraceId ? ResolveTraceId(context.HttpContext) : null;
                    // A 204 cannot carry a body (RFC 9110), so the envelope answers 200 with no data.
                    context.Result = new ObjectResult(
                        new HttpResponse<object?> { Success = true, Data = null, TraceId = traceId })
                    {
                        StatusCode = 200
                    };
                }
            }

            await next();
            return;
        }

        var value = objectResult.Value;

        if (value is IHttpResponse || !ShouldWrapForController(context, isAlreadyWrapped: value is IHttpResponse))
        {
            await next();
            return;
        }

        // Errors are never wrapped: every error goes out as Problem Details.
        if ((objectResult.StatusCode ?? 200) >= 400)
        {
            await next();
            return;
        }

        var responseTraceId = options.IncludeTraceId ? ResolveTraceId(context.HttpContext) : null;
        objectResult.Value = new HttpResponse<object?> { Success = true, Data = value, TraceId = responseTraceId };

        await next();
    }

    private bool ShouldWrapForController(ResultExecutingContext context, bool isAlreadyWrapped)
    {
        var options = _optionsMonitor.CurrentValue;
        var aspNetCoreOptions = _aspNetCoreOptionsMonitor.CurrentValue;

        var isDisabled = context.ActionDescriptor.FilterDescriptors
            .Any(f => f.Filter is DisableResponseWrapperAttribute);
        var isEnabled = context.ActionDescriptor.FilterDescriptors
            .Any(f => f.Filter is EnableResponseWrapperAttribute);

        return _decisionService.ShouldWrap(new WrapDecisionContext
        {
            WrappingEnabled       = options.UseEnvelope,
            IsAlreadyWrapped      = isAlreadyWrapped,
            IsFileOrStream        = false,
            IsExplicitDisabled    = isDisabled,
            IsExplicitEnabled     = isEnabled,
            ControllersDefaultMode = aspNetCoreOptions.ControllersDefaultMode,
            MinimalApiOptIn       = false
        });
    }

    internal static string ResolveTraceId(HttpContext httpContext)
        => Problems.HttpProblemResult.TraceIdOf(httpContext);

    private static bool IsSkippedResultType(IActionResult result)
        => result is FileResult
            or RedirectResult
            or LocalRedirectResult
            or RedirectToActionResult
            or RedirectToRouteResult
            or RedirectToPageResult
            or ChallengeResult
            or SignInResult
            or SignOutResult
            or ForbidResult
            or UnauthorizedResult
            or UnauthorizedObjectResult;
}
