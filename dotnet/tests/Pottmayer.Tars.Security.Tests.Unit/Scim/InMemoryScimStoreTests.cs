using AwesomeAssertions;
using Pottmayer.Tars.Security.Scim.Abstractions;
using Pottmayer.Tars.Security.Scim.Stores;

namespace Pottmayer.Tars.Security.Tests.Unit.Scim;

public sealed class InMemoryScimStoreTests
{
    [Fact]
    public async Task Of_racing_writes_with_one_userName_only_one_is_stored()
    {
        var store = new InMemoryScimUserStore();
        var writes = Enumerable.Range(0, 10).Select(i => Task.Run(() => store.CreateAsync(new ScimUser { Id = $"u{i}", UserName = i % 2 == 0 ? "ALICE" : "alice" })));
        var results = await Task.WhenAll(writes.Select(async w => { try { await w; return true; } catch (ScimException e) when (e.ScimType == ScimErrorTypes.Uniqueness) { return false; } }));

        results.Count(r => r).Should().Be(1);
        (await store.ListAsync(null, 1, 10, TestContext.Current.CancellationToken)).TotalResults.Should().Be(1);
    }

    [Fact]
    public async Task A_group_keeps_its_own_displayName_and_cannot_take_another()
    {
        var ct = TestContext.Current.CancellationToken;
        var store = new InMemoryScimGroupStore();
        await store.CreateAsync(new ScimGroup { Id = "g1", DisplayName = "Admins" }, ct);
        await store.CreateAsync(new ScimGroup { Id = "g2", DisplayName = "Users" }, ct);

        await store.ReplaceAsync(new ScimGroup { Id = "g1", DisplayName = "Admins" }, ct);
        var taking = () => store.ReplaceAsync(new ScimGroup { Id = "g2", DisplayName = "admins" }, ct);
        (await taking.Should().ThrowAsync<ScimException>()).Which.Status.Should().Be(409);
    }
}
