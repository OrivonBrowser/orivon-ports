#[cfg(target_env = "p2")]
mod wasi_udp;

use std::process::ExitCode;

use nymvpnd::{door, engine::Timings, real};
use tokio::net::TcpListener;

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let Some(address) = door::address() else {
        eprintln!("NYMVPND_LISTEN is not an address");
        return ExitCode::FAILURE;
    };
    let listener = match TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("cannot listen: {error}");
            return ExitCode::FAILURE;
        }
    };
    if let Ok(address) = listener.local_addr() {
        println!("listening {address}");
    }
    door::run(listener, Timings::default(), real::backend).await;
    ExitCode::SUCCESS
}
