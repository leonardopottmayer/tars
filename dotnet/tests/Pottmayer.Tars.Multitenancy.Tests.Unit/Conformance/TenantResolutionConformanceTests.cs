using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Core.Localization.DI;
using Pottmayer.Tars.Multitenancy.Abstractions.Context;
using Pottmayer.Tars.Multitenancy.AspNetCore.DI;
using Pottmayer.Tars.Multitenancy.AspNetCore.Middleware;
using Pottmayer.Tars.Multitenancy.AspNetCore.Resolvers;
using Pottmayer.Tars.Multitenancy.DI;
using Pottmayer.Tars.Multitenancy.Resolvers;
using Pottmayer.Tars.Web.Http.DI;

namespace Pottmayer.Tars.Multitenancy.Tests.Unit.Conformance;

/// <summary>spec/conformance/tenant-resolution.json, through the middleware with every source on.</summary>
public class TenantResolutionConformanceTests
{
    public static TheoryData<string> Cases => ConformanceVectors.Cases("tenant-resolution.json");

    [Theory]
    [MemberData(nameof(Cases))]
    public async Task Resolves_as_the_spec_says(string json)
    {
        var item = JsonDocument.Parse(json).RootElement;
        await using var app = await StartAsync(item.TryGetProperty("claim", out var claim) ? claim.GetString() : null);
        using var request = new HttpRequestMessage(HttpMethod.Get, "/tenant");
        if (item.TryGetProperty("header", out var header))
            request.Headers.Add("X-Tenant-Key", header.GetString());
        if (item.TryGetProperty("host", out var host))
            request.Headers.Host = host.GetString();

        using var response = await app.GetTestClient().SendAsync(request, TestContext.Current.CancellationToken);

        var expect = item.GetProperty("expect");
        if (expect.TryGetProperty("error", out var error))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await response.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken))
                .GetProperty("code").GetString().Should().Be(error.GetString());
        }
        else
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            var tenant = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
            tenant.Should().Be(expect.GetProperty("tenant").GetString() ?? "");
        }
    }

    [Fact]
    public async Task An_endpoint_that_requires_a_tenant_answers_400_without_one()
    {
        await using var app = await StartAsync(claim: null);

        using var response = await app.GetTestClient().GetAsync("/required", TestContext.Current.CancellationToken);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken))
            .GetProperty("code").GetString().Should().Be("Tars.TenantRequired");
    }

    private static async Task<WebApplication> StartAsync(string? claim)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddTarsLocalization();
        builder.Services.AddTarsDefaultHttpErrorMapper();
        builder.Services.AddTarsTenantContextAccessor();
        builder.Services.AddTarsTenantContextFactory();
        builder.Services.AddTarsHeaderTenantResolver();
        builder.Services.AddTarsSubdomainTenantResolver(ConformanceVectors.Load("tenant-resolution.json").GetProperty("baseDomain").GetString());
        builder.Services.AddTarsTenantResolution(o => o
            .AddResolver(new ClaimTenantResolver())
            .AddResolver<HeaderTenantResolver>()
            .AddResolver<SubdomainTenantResolver>());

        var app = builder.Build();
        // Stands in for authentication: the token's tenant_key claim.
        app.Use((context, next) =>
        {
            if (claim is not null)
                context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("tenant_key", claim)], "test"));
            return next(context);
        });
        app.UseTarsTenantResolution();
        app.MapGet("/tenant", (ITenantContextAccessor accessor) => accessor.Current?.TenantKey ?? "");
        app.MapGet("/required", () => "ok").RequireTenant();
        await app.StartAsync();
        return app;
    }
}
