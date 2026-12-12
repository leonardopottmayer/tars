using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Options;
using Moq;
using Pottmayer.Tars.Web.Http;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Filters;
using Pottmayer.Tars.Web.Http.AspNetCore.Options;
using Pottmayer.Tars.Web.Http.Options;

namespace Pottmayer.Tars.Web.Tests.Unit;

public class ResponseWrapperResultFilterTests
{
    private static IOptionsMonitor<T> Monitor<T>(T value)
    {
        var monitor = new Mock<IOptionsMonitor<T>>();
        monitor.SetupGet(m => m.CurrentValue).Returns(value);
        return monitor.Object;
    }

    [Fact]
    public async Task An_empty_success_is_wrapped_as_200_because_a_204_has_no_body()
    {
        var filter = new ResponseWrapperResultFilter(
            Monitor(new WebHttpOptions { UseEnvelope = true }),
            Monitor(new WebHttpAspNetCoreOptions()),
            new WrapDecisionService());
        var action = new ActionContext(new DefaultHttpContext(), new RouteData(), new ActionDescriptor { FilterDescriptors = [] });
        var context = new ResultExecutingContext(action, [], new NoContentResult(), controller: new object());

        await filter.OnResultExecutionAsync(context, () => Task.FromResult<ResultExecutedContext>(null!));

        var result = context.Result.Should().BeOfType<ObjectResult>().Subject;
        result.StatusCode.Should().Be(200);
        result.Value.Should().BeOfType<HttpResponse<object?>>().Which.Success.Should().BeTrue();
    }
}
