using Microsoft.Extensions.Caching.Memory;
using Pottmayer.Tars.Caching.Abstractions;

namespace Pottmayer.Tars.Caching.Memory
{
    /// <summary>
    /// In-memory <see cref="ICacheStore"/> backed by <see cref="IMemoryCache"/>. Suited to single-process
    /// caching; values are stored as live object references (no serialization) under keys produced by
    /// <see cref="ICacheKeyBuilder"/>.
    /// </summary>
    public sealed class MemoryCacheStore : ICacheStore
    {
        private readonly IMemoryCache _cache;
        private readonly ICacheKeyBuilder _keys;
        // ponytail: one lock for every SetIfAbsent of this store; per-key locks if claims ever contend.
        private readonly Lock _claim = new();

        /// <summary>
        /// Creates the store over the given memory cache and key builder.
        /// </summary>
        /// <param name="cache">The underlying <see cref="IMemoryCache"/>.</param>
        /// <param name="keys">Builder that namespaces logical keys into storage keys.</param>
        public MemoryCacheStore(IMemoryCache cache, ICacheKeyBuilder keys)
        {
            _cache = cache ?? throw new ArgumentNullException(nameof(cache));
            _keys = keys ?? throw new ArgumentNullException(nameof(keys));
        }

        /// <inheritdoc/>
        public ValueTask SetAsync<T>(string key, T value, CacheEntryOptions? options = null, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();

            _cache.Set(_keys.Build(key), value, EntryOptions(options));
            return ValueTask.CompletedTask;
        }

        private static object? Unwrap(object? value) => value is Counter counter ? Interlocked.Read(ref counter.Value) : value;

        private sealed class Counter
        {
            public long Value;
        }

        private static MemoryCacheEntryOptions EntryOptions(CacheEntryOptions? options)
        {
            var entryOptions = new MemoryCacheEntryOptions();

            if (options?.AbsoluteExpirationRelativeToNow is not null)
                entryOptions.AbsoluteExpirationRelativeToNow = options.AbsoluteExpirationRelativeToNow;

            if (options?.SlidingExpiration is not null)
                entryOptions.SlidingExpiration = options.SlidingExpiration;

            return entryOptions;
        }

        /// <inheritdoc/>
        public ValueTask<bool> SetIfAbsentAsync<T>(string key, T value, CacheEntryOptions? options = null, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();

            var k = _keys.Build(key);
            lock (_claim)
            {
                if (_cache.TryGetValue(k, out _))
                    return new ValueTask<bool>(false);
                _cache.Set(k, value, EntryOptions(options));
            }
            return new ValueTask<bool>(true);
        }

        /// <inheritdoc/>
        public ValueTask<long> IncrementAsync(string key, CacheEntryOptions? options = null, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();

            var k = _keys.Build(key);
            lock (_claim)
            {
                if (_cache.TryGetValue(k, out var current))
                {
                    if (current is not Counter counter)
                        throw new InvalidOperationException($"Cache key '{key}' does not hold a counter.");
                    return new ValueTask<long>(Interlocked.Increment(ref counter.Value));
                }

                // The entry is a mutable box, so incrementing keeps the expiry it was created with.
                _cache.Set(k, new Counter { Value = 1 }, EntryOptions(options));
                return new ValueTask<long>(1);
            }
        }

        /// <inheritdoc/>
        public ValueTask<T?> GetAsync<T>(string key, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();

            var k = _keys.Build(key);

            return new ValueTask<T?>(_cache.TryGetValue(k, out var obj) ? (T?)Unwrap(obj) : default);
        }

        /// <inheritdoc/>
        public ValueTask<CacheGetResult<T>> TryGetAsync<T>(string key, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();

            var k = _keys.Build(key);

            if (_cache.TryGetValue(k, out var obj) && Unwrap(obj) is T typed)
                return new ValueTask<CacheGetResult<T>>(new CacheGetResult<T>(true, typed));

            return new ValueTask<CacheGetResult<T>>(new CacheGetResult<T>(false, default));
        }

        /// <inheritdoc/>
        public ValueTask RemoveAsync(string key, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();

            var k = _keys.Build(key);
            _cache.Remove(k);

            return ValueTask.CompletedTask;
        }

        /// <inheritdoc/>
        public ValueTask<bool> ExistsAsync(string key, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();

            var k = _keys.Build(key);
            return new ValueTask<bool>(_cache.TryGetValue(k, out _));
        }

        /// <inheritdoc/>
        public async ValueTask<T> GetOrSetAsync<T>(
            string key,
            Func<CancellationToken, Task<T>> factory,
            CacheEntryOptions? options = null,
            CancellationToken ct = default)
        {
            var result = await TryGetAsync<T>(key, ct).ConfigureAwait(false);
            if (result.Found)
                return result.Value!;

            var value = await factory(ct).ConfigureAwait(false);
            await SetAsync(key, value, options, ct).ConfigureAwait(false);
            return value;
        }
    }
}
