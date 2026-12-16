using System.ComponentModel;
using System.IO.Pipelines;
using System.Security.Claims;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using ModelContextProtocol;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;
using OpenFeature;
using OpenFeature.Hosting;
using Pottmayer.Tars.Ai.Mcp.DI;
using Pottmayer.Tars.Ai.Mcp.Extensions;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Result = Pottmayer.Tars.Core.Primitives.Outcomes.Result;
using Pottmayer.Tars.FeatureFlags;
using Pottmayer.Tars.FeatureFlags.DI;
using Pottmayer.Tars.Security.Authorization.Abstractions;
using Pottmayer.Tars.Security.Authorization.DI;

namespace Pottmayer.Tars.Ai.Mcp.Tests.Unit;

/// <summary>A real MCP server and client over in-memory pipes, with the Tars filters on.</summary>
// OpenFeature keeps its provider in a process-wide singleton: tests that set it run one at a time.
[Collection("OpenFeature")]
public sealed class McpPermissionTests : IAsyncDisposable
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly FakeStore _store = new();
    private ServiceProvider? _services;
    private McpClient? _client;

    [Fact]
    public async Task The_list_shows_only_the_tools_the_subject_may_use()
    {
        _store["ana"] = new AuthorizationGrants([], ["notes.pages.read"], []);
        var client = await ConnectAsync("ana");

        var tools = await client.ListToolsAsync(cancellationToken: Ct);

        tools.Select(t => t.Name).Should().BeEquivalentTo("notes_list_pages", "notes_get_page", "ping");
    }

    [Fact]
    public async Task A_disabled_feature_hides_its_tools()
    {
        _store["ana"] = new AuthorizationGrants(["*"], [], []);
        var client = await ConnectAsync("ana", features => features.Set("notes", false));

        var tools = await client.ListToolsAsync(cancellationToken: Ct);

        tools.Select(t => t.Name).Should().BeEquivalentTo("ping");
    }

    [Fact]
    public async Task Calling_a_tool_the_subject_may_not_use_answers_as_an_unknown_tool()
    {
        _store["ana"] = new AuthorizationGrants([], ["notes.pages.read"], []);
        var client = await ConnectAsync("ana");

        var call = () => client.CallToolAsync("notes_delete_page", new Dictionary<string, object?> { ["id"] = "p1" }, cancellationToken: Ct).AsTask();

        (await call.Should().ThrowAsync<McpProtocolException>()).Which.Message.Should().Contain("Unknown tool: 'notes_delete_page'");
    }

    [Fact]
    public async Task Without_a_subject_only_tools_without_permissions_are_listed()
    {
        var client = await ConnectAsync(subject: null);

        var tools = await client.ListToolsAsync(cancellationToken: Ct);

        tools.Select(t => t.Name).Should().BeEquivalentTo("ping");
    }

    [Fact]
    public async Task A_successful_result_returns_its_value()
    {
        _store["ana"] = new AuthorizationGrants([], ["notes.pages.read"], []);
        var client = await ConnectAsync("ana");

        var result = await client.CallToolAsync("notes_list_pages", cancellationToken: Ct);

        result.IsError.Should().NotBe(true);
        result.Content.OfType<TextContentBlock>().Single().Text.Should().Contain("Groceries");
    }

    [Fact]
    public async Task Structured_content_keeps_null_properties_the_output_schema_requires()
    {
        _store["ana"] = new AuthorizationGrants([], ["notes.pages.read"], []);
        var client = await ConnectAsync("ana");

        var result = await client.CallToolAsync("notes_get_page", cancellationToken: Ct);

        result.StructuredContent!.Value.GetProperty("icon").ValueKind.Should().Be(System.Text.Json.JsonValueKind.Null);
    }

    [Fact]
    public async Task A_failed_result_becomes_a_tool_error_with_its_codes()
    {
        _store["ana"] = new AuthorizationGrants([], ["notes.pages.delete"], []);
        var client = await ConnectAsync("ana");

        var result = await client.CallToolAsync("notes_delete_page", new Dictionary<string, object?> { ["id"] = "missing" }, cancellationToken: Ct);

        result.IsError.Should().BeTrue();
        result.Content.OfType<TextContentBlock>().Single().Text.Should().Contain("Notes.PageNotFound: Page 'missing' does not exist.");
    }

    private async Task<McpClient> ConnectAsync(string? subject, Action<InMemoryFeatureFlagStore>? features = null)
    {
        var toServer = new Pipe();
        var toClient = new Pipe();

        var services = new ServiceCollection();
        services.AddTarsFeatureFlagDefinitions(f => f.Add("notes"));
        services.AddTarsFeatureFlagCatalog();
        services.AddTarsFeatureFlagService();
        services.AddTarsInMemoryFeatureFlagStore();
        services.AddLogging();
        services.AddOpenFeature(o => o.AddTarsFeatureFlagProvider());
        services.AddTarsPermissionDefinitions(p => p.Module("notes", feature: "notes").Resource("pages").Crud());
        services.AddTarsPermissionCatalog();
        services.AddTarsPermissionChecker();
        services.AddTarsAuthorizationGate();
        services.AddSingleton<Pottmayer.Tars.Caching.Abstractions.ICacheStore>(new Pottmayer.Tars.Caching.Memory.MemoryCacheStore(
            new Microsoft.Extensions.Caching.Memory.MemoryCache(new Microsoft.Extensions.Caching.Memory.MemoryCacheOptions()),
            new Pottmayer.Tars.Caching.DefaultCacheKeyBuilder(new McpTestCachingOptions())));
        services.AddSingleton<IAuthorizationStore>(_store);
        services.AddMcpServer()
            .WithStreamServerTransport(toServer.Reader.AsStream(), toClient.Writer.AsStream())
            .WithTools<NotesTools>(TarsMcpJson.SerializerOptions)
            // The transport carries no user: stand in for the HTTP authentication.
            .WithMessageFilters(f => f.AddIncomingFilter(next => (context, ct) =>
            {
                if (subject is not null)
                    context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", subject)], "test"));
                return next(context, ct);
            }))
            .AddTarsMcpPermissions();
        _services = services.BuildServiceProvider();
        await _services.GetRequiredService<IFeatureLifecycleManager>().EnsureInitializedAsync(Ct);

        features?.Invoke(_services.GetRequiredService<InMemoryFeatureFlagStore>());
        _ = _services.GetRequiredService<McpServer>().RunAsync(Ct);

        _client = await McpClient.CreateAsync(
            new StreamClientTransport(toServer.Writer.AsStream(), toClient.Reader.AsStream()), cancellationToken: Ct);
        return _client;
    }

    public async ValueTask DisposeAsync()
    {
        if (_client is not null)
            await _client.DisposeAsync();
        if (_services is not null)
            await _services.DisposeAsync();
    }

    [McpServerToolType]
    private sealed class NotesTools
    {
        [McpServerTool(Name = "ping"), Description("Answers pong.")]
        public static string Ping() => "pong";

        [McpServerTool(Name = "notes_list_pages"), Description("Lists the pages.")]
        [RequiresPermission("notes.pages.read")]
        public static IReadOnlyList<string> List() => Result<IReadOnlyList<string>>.Success(["Groceries"]).Unwrap();

        [McpServerTool(Name = "notes_get_page", UseStructuredContent = true), Description("Reads a page.")]
        [RequiresPermission("notes.pages.read")]
        public static Page Get() => new("Groceries", null);

        [McpServerTool(Name = "notes_delete_page"), Description("Deletes a page.")]
        [RequiresPermission("notes.pages.delete")]
        public static void Delete(string id) =>
            Result.Failure(Error.NotFound("Notes.PageNotFound", $"Page '{id}' does not exist.")).Unwrap();
    }

    public sealed record Page(string Title, string? Icon);

    private sealed class FakeStore : Dictionary<string, AuthorizationGrants>, IAuthorizationStore
    {
        public Task<AuthorizationGrants> GetGrantsAsync(string subjectId, CancellationToken cancellationToken = default)
            => Task.FromResult(TryGetValue(subjectId, out var grants) ? grants : AuthorizationGrants.None);
    }
}

internal sealed class McpTestCachingOptions : Pottmayer.Tars.Caching.Options.CachingOptions;
