//! Listens on TARS_LISTEN (default 127.0.0.1:5005); UPSTREAM (`http://host:port`) is where the Relay methods call.

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let address = std::env::var("TARS_LISTEN").unwrap_or_else(|_| "127.0.0.1:5005".into());
    let listener = tokio::net::TcpListener::bind(&address).await?;
    println!("Orders on {address}");
    tars_example_grpc::serve(listener, std::env::var("UPSTREAM").ok().as_deref()).await
}
