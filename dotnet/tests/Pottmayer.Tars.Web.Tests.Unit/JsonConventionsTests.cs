using AwesomeAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Pottmayer.Tars.Web.Http.AspNetCore.DI;

namespace Pottmayer.Tars.Web.Tests.Unit;

public sealed class JsonConventionsTests
{
    private enum Kind { ApiKey }

    [Fact]
    public async Task Minimal_api_bodies_follow_the_spec()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddTarsJsonConventions();

        await using var app = builder.Build();
        app.MapGet("/value", () => Results.Ok(new { Total = 149.90m, Sequence = 9007199254740993L, Kind = Kind.ApiKey }));
        await app.StartAsync();

        var body = await app.GetTestClient().GetStringAsync("/value");

        body.Should().Be("""{"total":"149.90","sequence":"9007199254740993","kind":"api-key"}""");
    }
}
