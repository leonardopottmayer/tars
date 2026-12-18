using AwesomeAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Pottmayer.Tars.Web.Http.Webhooks.DI;
using Pottmayer.Tars.Web.Realtime.DI;

namespace Pottmayer.Tars.Web.Tests.Unit;

/// <summary>
/// The pieces register by type and only themselves, so the container can check what they need: with ValidateOnBuild, a
/// missing TimeProvider stops the app when it is built (docs/reference/conventions.md, "Fail fast at startup").
/// </summary>
public sealed class ValidateOnBuildTests
{
    private static WebApplicationBuilder Builder(bool withClock)
    {
        var builder = WebApplication.CreateSlimBuilder(new WebApplicationOptions { EnvironmentName = Environments.Production });
        builder.Host.UseDefaultServiceProvider(o => o.ValidateOnBuild = true);
        if (withClock) builder.Services.AddSingleton(TimeProvider.System);
        builder.Services.AddTarsMemoryRealtimeReplayStore().AddTarsWebhookRetryPolicy();
        return builder;
    }

    [Fact]
    public void Without_a_time_provider_the_app_is_not_built_and_the_error_names_who_needs_it()
    {
        var build = () => Builder(withClock: false).Build();
        build.Should().Throw<AggregateException>()
            .WithMessage("*Unable to resolve service for type 'System.TimeProvider' while attempting to activate 'Pottmayer.Tars.Web.Realtime.MemoryRealtimeReplayStore'*");
    }

    [Fact]
    public async Task With_a_time_provider_it_is()
    {
        await using var app = Builder(withClock: true).Build();
        app.Services.GetRequiredService<Pottmayer.Tars.Web.Realtime.Abstractions.IRealtimeReplayStore>().Should().NotBeNull();
    }
}
