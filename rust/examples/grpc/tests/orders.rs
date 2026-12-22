use tars_example_grpc::proto::{GetOrderRequest, WhoamiRequest};
use tars_example_grpc::{client, serve};
use tars_grpc_tonic::tars_error_of;
use tonic::Code;

async fn start(upstream: Option<String>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { serve(listener, upstream.as_deref()).await.unwrap() });
    address
}

fn get(id: &str) -> GetOrderRequest {
    GetOrderRequest { id: id.into() }
}

#[tokio::test]
async fn answers_and_fails_as_the_spec_says() {
    let address = start(None).await;
    let mut orders = client(&address).unwrap();
    assert_eq!(
        orders.get(get("42")).await.unwrap().into_inner().served_by,
        "rust"
    );

    let missing = orders.get(get("missing")).await.unwrap_err();
    assert_eq!(
        (missing.code(), tars_error_of(&missing).code().to_owned()),
        (Code::NotFound, "Orders.NotFound".into())
    );
    let invalid = tars_error_of(&orders.get(get("")).await.unwrap_err());
    assert_eq!(
        (invalid.code(), invalid.errors[0].pointer.as_str()),
        ("Orders.InvalidRequest", "#/id")
    );
    let boom = orders.get(get("boom")).await.unwrap_err();
    assert_eq!(boom.code(), Code::Internal);
    assert!(!boom.message().contains("secret"));
}

#[tokio::test]
async fn relays_with_the_correlation_id_and_tenant() {
    let upstream = start(None).await;
    let relay = start(Some(upstream)).await;
    let mut orders = client(&relay).unwrap();

    let mut request = tonic::Request::new(WhoamiRequest {});
    request
        .metadata_mut()
        .insert("x-correlation-id", "corr-1".parse().unwrap());
    request
        .metadata_mut()
        .insert("x-tenant-key", "acme".parse().unwrap());
    let caller = orders.relay_whoami(request).await.unwrap().into_inner();
    assert_eq!(
        (caller.correlation_id.as_str(), caller.tenant.as_str()),
        ("corr-1", "acme")
    );

    let missing = tars_error_of(&orders.relay_get(get("missing")).await.unwrap_err());
    assert_eq!(missing.code(), "Orders.NotFound");
}
