using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Http.AspNetCore.Extensions;
using Pottmayer.Tars.Web.Http.AspNetCore.DI;
using Pottmayer.Tars.Web.Http.AspNetCore.Problems;
using Pottmayer.Tars.Web.Http.Options;

namespace Pottmayer.Tars.Web.Tests.Unit;

public class ResultHttpExtensionsTests
{
    private static readonly Pottmayer.Tars.Web.Http.DefaultHttpErrorMapper Mapper = DefaultHttpErrorMapperTests.Create();

    [Fact]
    public void Success_returns_the_value_with_no_envelope()
        => Result<string>.Success("payload").ToActionResult(Mapper)
            .Should().BeOfType<OkObjectResult>().Which.Value.Should().Be("payload");

    [Fact]
    public void Success_with_no_value_returns_204()
        => Result.Success().ToActionResult(Mapper).Should().BeOfType<NoContentResult>();

    [Fact]
    public void Minimal_api_success_returns_the_value()
        => Result<string>.Success("payload").ToHttpResult(Mapper)
            .Should().BeOfType<Ok<string>>().Which.Value.Should().Be("payload");

    [Theory]
    [InlineData(ErrorType.Validation, 400)]
    [InlineData(ErrorType.Unauthorized, 401)]
    [InlineData(ErrorType.Forbidden, 403)]
    [InlineData(ErrorType.NotFound, 404)]
    [InlineData(ErrorType.Conflict, 409)]
    [InlineData(ErrorType.Business, 422)]
    public void Failure_returns_problem_details_with_the_mapped_status(ErrorType type, int expectedStatus)
    {
        var problem = Result<string>.Failure(new Error("Some.Code", "Some message", type)).ToActionResult(Mapper)
            .Should().BeOfType<HttpProblemResult>().Subject.Problem;

        problem.Status.Should().Be(expectedStatus);
        problem.Code.Should().Be("Some.Code");
        problem.Detail.Should().Be("Some message");
    }

    [Fact]
    public async Task Problem_is_written_as_problem_json_with_instance_and_trace_id()
    {
        var context = new DefaultHttpContext
        {
            RequestServices = new ServiceCollection()
                .Configure<WebHttpOptions>(o => o.IncludeTraceId = true)
                .BuildServiceProvider(),
            TraceIdentifier = "trace-1"
        };
        context.Request.Path = "/orders";
        context.Response.Body = new MemoryStream();

        await ((IResult)Result.Failure(Error.Unauthorized("Auth.NotAuthenticated", "no")).ToHttpResult(Mapper)).ExecuteAsync(context);

        context.Response.StatusCode.Should().Be(401);
        context.Response.ContentType.Should().StartWith("application/problem+json");
        context.Response.Body.Position = 0;
        var body = (await JsonDocument.ParseAsync(context.Response.Body)).RootElement;
        body.GetProperty("type").GetString().Should().Be("about:blank");
        body.GetProperty("title").GetString().Should().Be("Unauthorized");
        body.GetProperty("status").GetInt32().Should().Be(401);
        body.GetProperty("code").GetString().Should().Be("Auth.NotAuthenticated");
        body.GetProperty("instance").GetString().Should().Be("/orders");
        body.GetProperty("traceId").GetString().Should().Be("trace-1");
        body.TryGetProperty("errors", out _).Should().BeFalse();
    }
}

public class ValidationProblemResponseTests
{
    [Fact]
    public void Invalid_model_state_becomes_a_400_with_one_pointer_per_message()
    {
        using var sp = new ServiceCollection()
            .AddSingleton<Pottmayer.Tars.Web.Http.Abstractions.IHttpErrorMapper>(DefaultHttpErrorMapperTests.Create())
            .AddTarsValidationProblemResponse()
            .BuildServiceProvider();
        var factory = sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<ApiBehaviorOptions>>().Value.InvalidModelStateResponseFactory;
        var modelState = new Microsoft.AspNetCore.Mvc.ModelBinding.ModelStateDictionary();
        modelState.AddModelError("Items[0].Quantity", "Must be positive.");
        modelState.AddModelError("Items[0].Quantity", "Must be whole.");

        var context = new ActionContext(new DefaultHttpContext { RequestServices = sp }, new Microsoft.AspNetCore.Routing.RouteData(),
            new Microsoft.AspNetCore.Mvc.Abstractions.ActionDescriptor(), modelState);
        var problem = factory(context).Should().BeOfType<HttpProblemResult>().Subject.Problem;

        problem.Status.Should().Be(400);
        problem.Code.Should().Be("Tars.Validation");
        problem.Errors.Should().BeEquivalentTo(new[]
        {
            new Pottmayer.Tars.Web.Http.Abstractions.HttpProblemError("#/items/0/quantity", "Must be positive."),
            new Pottmayer.Tars.Web.Http.Abstractions.HttpProblemError("#/items/0/quantity", "Must be whole."),
        });
    }
}
