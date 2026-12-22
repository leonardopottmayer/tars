//! Against a real Redis: skipped without REDIS_URL.

use std::time::Duration;
use tars_caching::CacheOptions;
use tars_caching_redis::RedisBackend;

#[tokio::test]
async fn redis_cache_behaves() {
    let Ok(url) = std::env::var("REDIS_URL") else {
        return;
    };
    let backend = RedisBackend::connect(&url).await.unwrap();
    backend.ping().await.unwrap();
    let prefix = format!("tars-rust-test-{}", std::process::id());
    let cache = backend.cache(CacheOptions {
        key_prefix: prefix,
        ..Default::default()
    });
    cache
        .set("a", &vec![1u8, 2], Some(Duration::from_secs(5)))
        .await
        .unwrap();
    assert_eq!(cache.get::<Vec<u8>>("a").await.unwrap(), Some(vec![1, 2]));
    assert!(!cache.set_if_absent("a", "x", None).await.unwrap());
    assert!(
        cache
            .set_if_absent("b", "x", Some(Duration::from_millis(50)))
            .await
            .unwrap()
    );
    assert_eq!(
        cache
            .increment("n", Some(Duration::from_secs(5)))
            .await
            .unwrap(),
        1
    );
    assert_eq!(cache.increment("n", None).await.unwrap(), 2);
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert!(!cache.has("b").await.unwrap());
    for key in ["a", "n"] {
        cache.delete(key).await.unwrap();
    }
}
