// The .NET example owns orders.proto; protox compiles it in Rust, so no protoc is needed.
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = "../../../dotnet/examples/Pottmayer.Tars.Examples.Grpc/Protos";
    let proto = format!("{dir}/orders.proto");
    println!("cargo:rerun-if-changed={proto}");
    let descriptors = protox::compile([&proto], [dir])?;
    tonic_prost_build::configure().compile_fds(descriptors)?;
    Ok(())
}
