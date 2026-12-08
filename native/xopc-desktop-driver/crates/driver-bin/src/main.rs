use std::io::{self, BufRead, Write};
use std::sync::mpsc;
use std::thread;

use xopc_driver_core::{DriverEngine, PlatformBackend};
use xopc_driver_protocol::{RpcRequest, RpcResponse};

#[cfg(target_os = "macos")]
fn create_backend() -> impl PlatformBackend {
    xopc_driver_macos::MacOsBackend::new()
}

#[cfg(target_os = "windows")]
fn create_backend() -> impl PlatformBackend {
    xopc_driver_windows::WindowsBackend::new()
}

#[cfg(target_os = "linux")]
fn create_backend() -> impl PlatformBackend {
    xopc_driver_linux::LinuxBackend::new()
}

fn serve_stdio<B: PlatformBackend>(engine: &DriverEngine<B>) {
    thread::scope(|scope| {
        let (send, receive) = mpsc::channel();
        scope.spawn(move || {
            let mut out = io::stdout().lock();
            for request in receive {
                let response = match request {
                    Ok(request) => engine.handle_rpc(request),
                    Err(response) => response,
                };
                if let Ok(encoded) = serde_json::to_string(&response) {
                    let _ = writeln!(out, "{encoded}");
                    let _ = out.flush();
                }
                if engine.shutdown_requested() {
                    break;
                }
            }
            if !engine.shutdown_requested() {
                engine.stop_all();
            }
        });

        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if line.trim().is_empty() {
                continue;
            }
            let request = serde_json::from_str::<RpcRequest>(&line);
            let shutdown = request.as_ref().is_ok_and(|rpc| rpc.method == "shutdown");
            if shutdown || request.as_ref().is_ok_and(|rpc| rpc.method == "stop_all") {
                engine.request_stop();
            }
            let parsed = request.map_err(|err| RpcResponse::err(
                serde_json::Value::Null,
                -32700,
                format!("Parse error: {err}"),
                Some("COMPUTER_DRIVER_INVALID_REQUEST"),
            ));
            if send.send(parsed).is_err() || shutdown {
                break;
            }
        }
        engine.request_stop();
    });
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut host_bundle_id = "ai.xopc.xopc".to_string();
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--host-bundle-id" && i + 1 < args.len() {
            host_bundle_id = args[i + 1].clone();
            i += 2;
        } else {
            i += 1;
        }
    }

    let backend = create_backend();
    let engine = DriverEngine::new(backend, host_bundle_id);
    serve_stdio(&engine);
}
