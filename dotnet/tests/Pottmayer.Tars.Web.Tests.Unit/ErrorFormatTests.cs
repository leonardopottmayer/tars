using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http.AspNetCore.Problems;
using Pottmayer.Tars.Web.Http.Options;

namespace Pottmayer.Tars.Web.Tests.Unit;

public class ErrorFormatTests
{
    private static readonly HttpProblem Problem = new()
    {
        Title = "Bad Request",
        Status = 400,
        Detail = "Name is required.",
        Code = "Admin.RoleNameRequired",
        Errors = [new HttpProblemError("#/items/0/name", "Name is required.")],
    };

    private static async Task<(DefaultHttpContext Http, JsonElement Body)> Write(HttpErrorFormat format)
    {
        var http = new DefaultHttpContext
        {
            RequestServices = new ServiceCollection().Configure<WebHttpOptions>(o => o.ErrorFormat = format).BuildServiceProvider(),
        };
        http.Response.Body = new MemoryStream();
        await new HttpProblemResult(Problem).ExecuteAsync(http);
        http.Response.Body.Position = 0;
        return (http, JsonDocument.Parse(http.Response.Body).RootElement.Clone());
    }

    [Fact]
    public async Task Problem_details_is_the_default()
    {
        var (http, body) = await Write(new WebHttpOptions().ErrorFormat);

        http.Response.ContentType.Should().StartWith("application/problem+json");
        body.GetProperty("code").GetString().Should().Be("Admin.RoleNameRequired");
        body.GetProperty("errors")[0].GetProperty("pointer").GetString().Should().Be("#/items/0/name");
    }

    [Fact]
    public async Task The_envelope_carries_the_same_error()
    {
        var (http, body) = await Write(HttpErrorFormat.Envelope);

        http.Response.StatusCode.Should().Be(400);
        http.Response.ContentType.Should().StartWith("application/json");
        body.GetProperty("success").GetBoolean().Should().BeFalse();
        body.GetProperty("errorCode").GetString().Should().Be("Admin.RoleNameRequired");
        body.GetProperty("errorMessage").GetString().Should().Be("Name is required.");
        var field = body.GetProperty("fieldErrors")[0];
        field.GetProperty("code").GetString().Should().Be("items.0.name");
        field.GetProperty("message").GetString().Should().Be("Name is required.");
    }
}
