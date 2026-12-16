using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Security.Authorization.Abstractions;
using Pottmayer.Tars.Security.Authorization.AspNetCore.DI;
using Pottmayer.Tars.Security.Authorization.DI;
using System.Security.Claims;

namespace Pottmayer.Tars.Security.Tests.Unit;

public class ApiKeyPermissionBoundTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static (IPermissionChecker Checker, IHttpContextAccessor Http) Build()
    {
        var services = new ServiceCollection();
        services.AddTarsPermissionDefinitions(p => p.Module("notes").Resource("pages").Crud());
        services.AddTarsPermissionCatalog();
        services.AddTarsPermissionChecker();
        services.AddSingleton(TestCache.Create());
        services.AddTarsApiKeyPermissionBound();
        services.AddSingleton<IAuthorizationStore>(new Store());
        var sp = services.BuildServiceProvider();
        var http = sp.GetRequiredService<IHttpContextAccessor>();
        http.HttpContext = new DefaultHttpContext();
        return (sp.GetRequiredService<IPermissionChecker>(), http);
    }

    private static ClaimsPrincipal Key(string subject, string access, params string[] permissions) => new(new ClaimsIdentity(
        [new("sub", subject), new(ApiKeyClaims.KeyId, "k1"), new(ApiKeyClaims.Access, access),
         .. permissions.Select(p => new Claim(ApiKeyClaims.Permission, p))], "ApiKey"));

    [Fact]
    public async Task A_listed_key_does_only_what_its_owner_holds_and_it_lists()
    {
        var (checker, http) = Build();
        http.HttpContext!.User = Key("u1", ApiKeyClaims.ListedAccess, "notes.pages.read", "notes.pages.delete");

        (await checker.HasAsync("u1", "notes.pages.read", Ct)).Should().BeTrue();
        (await checker.HasAsync("u1", "notes.pages.create", Ct)).Should().BeFalse();   // owner yes, key no
        (await checker.HasAsync("u1", "notes.pages.delete", Ct)).Should().BeFalse();   // key yes, owner no
        (await checker.GetEffectiveAsync("u1", Ct)).Should().BeEquivalentTo(["notes.pages.read"]);
    }

    [Fact]
    public async Task Sessions_full_keys_and_other_subjects_pass_through()
    {
        var (checker, http) = Build();

        http.HttpContext!.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", "u1")], "Bearer"));
        (await checker.HasAsync("u1", "notes.pages.create", Ct)).Should().BeTrue();

        http.HttpContext.User = Key("u1", ApiKeyClaims.FullAccess);
        (await checker.HasAsync("u1", "notes.pages.create", Ct)).Should().BeTrue();

        http.HttpContext.User = Key("u2", ApiKeyClaims.ListedAccess);
        (await checker.HasAsync("u1", "notes.pages.create", Ct)).Should().BeTrue();

        http.HttpContext = null;
        (await checker.HasAsync("u1", "notes.pages.create", Ct)).Should().BeTrue();
    }

    [Fact]
    public void Without_a_checker_registration_fails()
    {
        var act = () => new ServiceCollection().AddTarsApiKeyPermissionBound();
        act.Should().Throw<InvalidOperationException>();
    }

    private sealed class Store : IAuthorizationStore
    {
        public Task<AuthorizationGrants> GetGrantsAsync(string subjectId, CancellationToken cancellationToken = default)
            => Task.FromResult(subjectId == "u1"
                ? new AuthorizationGrants(["notes.pages.read", "notes.pages.create"], [], [])
                : AuthorizationGrants.None);
    }
}
