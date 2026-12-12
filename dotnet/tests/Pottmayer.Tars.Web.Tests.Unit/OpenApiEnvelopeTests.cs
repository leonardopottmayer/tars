using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Moq;
using Pottmayer.Tars.Core.Localization.Abstractions;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Http;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Attributes;
using Pottmayer.Tars.Web.Http.OpenApi.DI;

namespace Pottmayer.Tars.Web.Tests.Unit;

/// <summary>The envelope as an OpenAPI document built by Microsoft.AspNetCore.OpenApi describes it.</summary>
public class OpenApiEnvelopeTests
{
    private static readonly string[] DefaultErrorCodes = ["400", "401", "403", "404", "409", "422", "500"];

    [Fact]
    public void ProducesEnvelope_declares_the_success_envelope_of_its_type()
    {
        var attribute = new ProducesEnvelopeAttribute<OrderDto>();

        attribute.Type.Should().Be<HttpResponse<OrderDto>>();
        attribute.StatusCode.Should().Be(200);
        new ProducesEnvelopeAttribute<OrderDto>(201).StatusCode.Should().Be(201);
    }

    [Fact]
    public async Task The_success_response_is_the_envelope_of_the_declared_type()
    {
        using var doc = await DocumentAsync(new DefaultHttpErrorMapper(Mock.Of<IMessageProvider>()));

        var ok = Operation(doc, "/orders/{id}").GetProperty("responses").GetProperty("200");
        var envelope = Resolve(doc, ok.GetProperty("content").GetProperty("application/json").GetProperty("schema"));
        envelope.GetProperty("properties").EnumerateObject().Select(p => p.Name)
            .Should().BeEquivalentTo("success", "data", "traceId");
        // `data` is nullable, so OpenAPI 3.1 writes it as a union that points at OrderDto.
        envelope.GetProperty("properties").GetProperty("data").GetRawText().Should().Contain("#/components/schemas/OrderDto");
    }

    [Fact]
    public async Task Every_operation_lists_the_mapper_codes_with_problem_details()
    {
        using var doc = await DocumentAsync(new DefaultHttpErrorMapper(Mock.Of<IMessageProvider>()));

        var responses = Operation(doc, "/orders/{id}").GetProperty("responses");
        responses.EnumerateObject().Select(r => r.Name).Should().BeEquivalentTo(["200", .. DefaultErrorCodes]);
        foreach (var code in DefaultErrorCodes)
            responses.GetProperty(code).GetProperty("content").GetProperty("application/problem+json")
                .GetProperty("schema").GetProperty("$ref").GetString().Should().Be("#/components/schemas/HttpProblem");

        doc.RootElement.GetProperty("components").GetProperty("schemas").GetProperty("HttpProblem")
            .GetProperty("properties").EnumerateObject().Select(p => p.Name)
            .Should().Contain(["type", "title", "status", "detail", "instance", "code", "errors", "traceId"]);
    }

    [Fact]
    public async Task A_custom_mapper_changes_the_codes()
    {
        var mapper = new Mock<IHttpErrorMapper>();
        mapper.Setup(m => m.MapToStatusCode(It.IsAny<ErrorType>())).Returns(418);
        using var doc = await DocumentAsync(mapper.Object);

        Operation(doc, "/orders/{id}").GetProperty("responses").EnumerateObject().Select(r => r.Name)
            .Should().BeEquivalentTo("200", "418");
    }

    [Fact]
    public async Task A_response_the_action_declares_is_kept()
    {
        using var doc = await DocumentAsync(new DefaultHttpErrorMapper(Mock.Of<IMessageProvider>()));

        var notFound = Operation(doc, "/orders/legacy").GetProperty("responses").GetProperty("404");
        notFound.GetProperty("content").GetProperty("application/json").GetProperty("schema")
            .GetProperty("type").GetString().Should().Be("string");
    }

    [Fact]
    public async Task Json_schemas_describe_decimals_and_longs_as_strings()
    {
        using var doc = await DocumentAsync(new DefaultHttpErrorMapper(Mock.Of<IMessageProvider>()), jsonSchemas: true);

        var order = doc.RootElement.GetProperty("components").GetProperty("schemas").GetProperty("OrderDto").GetProperty("properties");
        order.GetProperty("total").GetProperty("type").GetString().Should().Be("string");
        order.GetProperty("total").GetProperty("pattern").GetString().Should().Be(@"^-?(0|[1-9][0-9]*)(\.[0-9]+)?$");
        order.GetProperty("sequence").GetProperty("type").GetString().Should().Be("string");
        order.GetProperty("sequence").GetProperty("format").GetString().Should().Be("int64");
    }

    private static async Task<JsonDocument> DocumentAsync(IHttpErrorMapper mapper, bool jsonSchemas = false)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddSingleton(mapper);
        builder.Services.AddControllers().AddApplicationPart(typeof(OrdersController).Assembly);
        builder.Services.AddOpenApi(o =>
        {
            o.AddTarsEnvelopeErrors();
            if (jsonSchemas)
                o.AddTarsJsonSchemas();
        });

        await using var app = builder.Build();
        app.MapControllers();
        app.MapOpenApi();
        await app.StartAsync();

        var json = await app.GetTestClient().GetStringAsync("/openapi/v1.json");
        await app.StopAsync();
        return JsonDocument.Parse(json);
    }

    private static JsonElement Operation(JsonDocument doc, string path)
    {
        var paths = doc.RootElement.GetProperty("paths");
        paths.TryGetProperty(path, out var item).Should().BeTrue(doc.RootElement.GetRawText());
        return item.GetProperty("get");
    }

    private static JsonElement Resolve(JsonDocument doc, JsonElement schema) =>
        schema.TryGetProperty("$ref", out var reference)
            ? doc.RootElement.GetProperty("components").GetProperty("schemas").GetProperty(reference.GetString()!.Split('/')[^1])
            : schema;
}

public sealed record OrderDto(Guid Id, string Number, decimal Total, long Sequence);

[ApiController]
[Route("orders")]
public sealed class OrdersController : ControllerBase
{
    [HttpGet("{id:guid}")]
    [ProducesEnvelope<OrderDto>]
    public IActionResult Get(Guid id) => Ok();

    [HttpGet("legacy")]
    [ProducesEnvelope<OrderDto>]
    [ProducesResponseType<string>(404)]
    public IActionResult Legacy() => Ok();
}
