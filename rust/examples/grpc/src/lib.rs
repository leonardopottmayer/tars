//! The Orders service both the .NET and the Node examples serve (the .NET example owns orders.proto), on tonic: Tars
//! errors as gRPC statuses, the correlation id and the tenant from the metadata. With an upstream, the Relay methods
//! call the Orders service there and answer what it answered, its failures included.

use tars_core::{FieldError, TarsError};
use tars_grpc_tonic::{TarsClientInterceptor, TarsGrpcLayer, status_of, tars_error_of, unexpected};
use tars_multitenancy::TenantOptions;
use tonic::service::interceptor::InterceptedService;
use tonic::transport::{Channel, Server};
use tonic::{Request, Response, Status};

pub mod proto {
    tonic::include_proto!("tars.examples");
}

use proto::orders_client::OrdersClient;
use proto::orders_server::{Orders, OrdersServer};
use proto::{Caller, GetOrderRequest, Order, WhoamiRequest};

pub type Client = OrdersClient<InterceptedService<Channel, TarsClientInterceptor>>;

/// A client of the Orders service at `address` (`http://host:port`) that sends the current correlation id and tenant.
pub fn client(address: &str) -> Result<Client, tonic::transport::Error> {
    let channel = Channel::from_shared(address.to_owned())
        .expect("valid address")
        .connect_lazy();
    Ok(OrdersClient::with_interceptor(
        channel,
        TarsClientInterceptor::default(),
    ))
}

pub struct Service {
    upstream: Option<Client>,
}

impl Service {
    fn upstream(&self) -> Result<Client, Status> {
        self.upstream.clone().ok_or_else(|| {
            status_of(&TarsError::business(
                "Orders.NoUpstream",
                "No upstream is configured: set UPSTREAM.",
            ))
        })
    }
}

/// A failed upstream call comes back as the Tars error it carries, answered with the same status.
fn relayed(status: Status) -> Status {
    status_of(&tars_error_of(&status))
}

#[tonic::async_trait]
impl Orders for Service {
    async fn get(&self, request: Request<GetOrderRequest>) -> Result<Response<Order>, Status> {
        let id = request.into_inner().id;
        match id.as_str() {
            "" => Err(status_of(
                &TarsError::validation(vec![FieldError::new("#/id", "Id is required.")])
                    .with_code("Orders.InvalidRequest")
                    .with_detail("The request is not valid."),
            )),
            "missing" => Err(status_of(&TarsError::not_found(
                "Orders.NotFound",
                "Order missing was not found.",
            ))),
            "boom" => Err(unexpected("a secret the client must never see")),
            _ => Ok(Response::new(Order {
                id,
                served_by: "rust".into(),
            })),
        }
    }

    async fn whoami(&self, _: Request<WhoamiRequest>) -> Result<Response<Caller>, Status> {
        Ok(Response::new(Caller {
            correlation_id: tars_context::correlation_id().unwrap_or_default(),
            tenant: tars_multitenancy::current_tenant().unwrap_or_default(),
            served_by: "rust".into(),
        }))
    }

    async fn relay_get(
        &self,
        request: Request<GetOrderRequest>,
    ) -> Result<Response<Order>, Status> {
        self.upstream()?
            .get(request.into_inner())
            .await
            .map_err(relayed)
    }

    async fn relay_whoami(
        &self,
        request: Request<WhoamiRequest>,
    ) -> Result<Response<Caller>, Status> {
        self.upstream()?
            .whoami(request.into_inner())
            .await
            .map_err(relayed)
    }
}

/// Serves Orders on `listener` until the process ends.
pub async fn serve(
    listener: tokio::net::TcpListener,
    upstream: Option<&str>,
) -> Result<(), Box<dyn std::error::Error>> {
    let service = Service {
        upstream: upstream.map(client).transpose()?,
    };
    let tenants = TenantOptions {
        from_claim: false,
        ..TenantOptions::default()
    };
    Server::builder()
        .layer(TarsGrpcLayer::new().tenants(tenants))
        .add_service(OrdersServer::new(service))
        .serve_with_incoming(tonic::transport::server::TcpIncoming::from(listener))
        .await?;
    Ok(())
}
