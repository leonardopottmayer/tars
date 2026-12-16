using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Web.Http.Health.AspNetCore;
using Pottmayer.Tars.Web.Http.Health.AspNetCore.DI;
using Pottmayer.Tars.Web.Tests.Unit.Conformance;

namespace Pottmayer.Tars.Web.Tests.Unit;

/// <summary>Health checks against spec/conformance/health.json, and over HTTP.</summary>
public sealed class HealthTests
{
    private const string File = "health.json";
    public static TheoryData<string> Outcomes => ConformanceVectors.Cases(File, "outcomes");
    public static TheoryData<string> Bodies => ConformanceVectors.Cases(File, "bodies");

    private static HealthStatus Parse(string? status) => status switch
    {
        "pass" => HealthStatus.Healthy,
        "warn" => HealthStatus.Degraded,
        _ => HealthStatus.Unhealthy,
    };

    [Theory, MemberData(nameof(Outcomes))]
    public async Task Readiness_answers_follow_the_spec(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var checks = c.GetProperty("checks").EnumerateArray().Select((s, i) => ($"c{i}", Parse(s.GetString()))).ToArray();
        await using var app = await StartAsync(checks);

        var response = await app.GetTestClient().GetAsync("/health/ready", TestContext.Current.CancellationToken);

        ((int)response.StatusCode).Should().Be(c.GetProperty("httpStatus").GetInt32(), json);
        response.Content.Headers.ContentType!.MediaType.Should().Be("application/health+json");
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        var body = JsonNode.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken))!;
        body["status"]!.GetValue<string>().Should().Be(c.GetProperty("status").GetString());
        body["checks"]!.AsObject().Select(p => p.Key).Should().BeEquivalentTo(checks.Select(x => x.Item1));
    }

    [Theory, MemberData(nameof(Bodies))]
    public void Bodies_follow_the_spec(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var results = c.GetProperty("results").EnumerateArray()
            .Select(r => (r.GetProperty("name").GetString()!, Parse(r.GetProperty("status").GetString()), r.GetProperty("durationMs").GetDouble()))
            .ToArray();
        var expected = c.GetProperty("body");
        var status = Parse(expected.GetProperty("status").GetString());

        var body = JsonNode.Parse(Encoding.UTF8.GetString(HealthResponse.Body(status, results)));

        JsonNode.DeepEquals(body, JsonNode.Parse(expected.GetRawText())).Should().BeTrue(json);
    }

    [Fact]
    public async Task Liveness_runs_no_check()
    {
        await using var app = await StartAsync([("db", HealthStatus.Unhealthy)]);

        var response = await app.GetTestClient().GetAsync("/health/live", TestContext.Current.CancellationToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken)).Should().Be("""{"status":"pass","checks":{}}""");
    }

    [Fact]
    public async Task A_throwing_check_fails_without_its_error_in_the_body()
    {
        await using var app = await StartAsync([], b => b.AddCheck("db", () => throw new InvalidOperationException("Host=secret-db")));

        var response = await app.GetTestClient().GetAsync("/health/ready", TestContext.Current.CancellationToken);
        var text = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        text.Should().Contain("\"fail\"").And.NotContain("secret-db");
    }

    [Fact]
    public async Task Checks_without_a_timeout_get_five_seconds()
    {
        await using var app = await StartAsync([], b => b.AddCheck("own", () => HealthCheckResult.Healthy()).AddCheck("set", () => HealthCheckResult.Healthy(), timeout: TimeSpan.FromSeconds(1)));

        var registrations = app.Services.GetRequiredService<IOptions<HealthCheckServiceOptions>>().Value.Registrations.ToDictionary(r => r.Name);

        registrations["own"].Timeout.Should().Be(TimeSpan.FromSeconds(5));
        registrations["set"].Timeout.Should().Be(TimeSpan.FromSeconds(1));
    }

    [Fact]
    public async Task The_body_and_paths_can_be_replaced()
    {
        await using var app = await StartAsync(
            [("db", HealthStatus.Unhealthy)],
            map: e => e.MapTarsHealthChecks("/live", "/ready", (ctx, report) => ctx.Response.WriteAsync(report.Status.ToString())));
        var client = app.GetTestClient();

        var ready = await client.GetAsync("/ready", TestContext.Current.CancellationToken);

        ready.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await ready.Content.ReadAsStringAsync(TestContext.Current.CancellationToken)).Should().Be("Unhealthy");
        (await client.GetAsync("/live", TestContext.Current.CancellationToken)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private static async Task<WebApplication> StartAsync(
        (string Name, HealthStatus Status)[] checks,
        Action<IHealthChecksBuilder>? configure = null,
        Action<WebApplication>? map = null)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        var health = builder.Services.AddTarsHealthChecks();
        foreach (var (name, status) in checks)
            health.AddCheck(name, () => new HealthCheckResult(status));
        configure?.Invoke(health);

        var app = builder.Build();
        if (map is null)
            app.MapTarsHealthChecks();
        else
            map(app);
        await app.StartAsync();
        return app;
    }
}
