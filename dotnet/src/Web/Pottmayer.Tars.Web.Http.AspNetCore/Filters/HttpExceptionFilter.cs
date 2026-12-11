using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.Logging;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Problems;

namespace Pottmayer.Tars.Web.Http.AspNetCore.Filters;

/// <summary>
/// Answers an exception thrown by an action with Problem Details: an <see cref="IExpectedException"/>
/// by its first error, anything else as a 500 that never leaks the exception.
/// </summary>
public sealed class HttpExceptionFilter : IExceptionFilter
{
    private readonly IHttpErrorMapper _errorMapper;
    private readonly ILogger<HttpExceptionFilter> _logger;

    public HttpExceptionFilter(IHttpErrorMapper errorMapper, ILogger<HttpExceptionFilter> logger)
    {
        _errorMapper = errorMapper;
        _logger = logger;
    }

    public void OnException(ExceptionContext context)
    {
        var first = (context.Exception as IExpectedException)?.Errors.FirstOrDefault();

        if (first is null)
            _logger.LogError(context.Exception, "Unhandled exception caught by HttpExceptionFilter");

        context.Result = new HttpProblemResult(first is not null ? _errorMapper.Map(first) : _errorMapper.Map(context.Exception));
        context.ExceptionHandled = true;
    }
}
