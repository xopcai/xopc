use std::io::{self, BufRead, Write};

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
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();
    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let response = match serde_json::from_str::<RpcRequest>(trimmed) {
            Ok(req) => engine.handle_rpc(req),
            Err(err) => RpcResponse::err(
                serde_json::Value::Null,
                -32700,
                format!("Parse error: {err}"),
                Some("COMPUTER_DRIVER_INVALID_REQUEST"),
            ),
        };
        if let Ok(encoded) = serde_json::to_string(&response) {
            let _ = writeln!(out, "{encoded}");
            let _ = out.flush();
        }
        if engine.shutdown_requested() {
            break;
        }
    }
    engine.stop_all();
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
