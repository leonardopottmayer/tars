using Microsoft.Extensions.Caching.Memory;
using Pottmayer.Tars.Caching;
using Pottmayer.Tars.Caching.Abstractions;
using Pottmayer.Tars.Caching.Memory;

namespace Pottmayer.Tars.Security.Tests.Unit;

/// <summary>A fresh in-memory <see cref="ICacheStore"/> for the permission checker.</summary>
internal static class TestCache
{
    public static ICacheStore Create() => new MemoryCacheStore(new MemoryCache(new MemoryCacheOptions()), new DefaultCacheKeyBuilder(new Options()));

    private sealed class Options : Pottmayer.Tars.Caching.Options.CachingOptions;
}
