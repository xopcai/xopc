use std::{net::SocketAddr, path::PathBuf, time::Duration};

use anyhow::{Context, Result};
use clap::Parser;
use iroh::{EndpointId, RelayUrl};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tracing::{info, warn};
use url::Url;
use xopc_link_core::{
    ALPN_HTTP1, LinkEndpointConfig, PeerPathSnapshot, XopcLinkServer, load_or_create_secret_key,
};

const NETWORK_CHANGE_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Parser, Debug)]
#[command(
    name = "xopc-link-daemon",
    version,
    about = "xopc desktop P2P sidecar daemon (Iroh QUIC)"
)]
struct Args {
    /// Local xopc Gateway loopback address (e.g. 127.0.0.1:18790).
    #[arg(long, default_value = "127.0.0.1:18790")]
    gateway_target: SocketAddr,

    /// Path to persist the 32-byte Ed25519 Iroh transport key (0600).
    #[arg(long)]
    key_path: PathBuf,

    /// Custom relay URL(s), repeatable. Defaults to https://relay.xopc.ai/.
    #[arg(long = "relay-url", default_value = "https://relay.xopc.ai/")]
    relay_urls: Vec<String>,

    /// Optional Pkarr discovery URL (e.g. https://discovery.xopc.ai/pkarr).
    #[arg(long, default_value = "https://discovery.xopc.ai/pkarr")]
    discovery_url: Option<String>,

    /// Disable all relays and public Pkarr discovery (LAN/localhost only).
    #[arg(long, default_value_t = false)]
    disable_relays: bool,

    /// Initial allowed peer EndpointId(s), repeatable.
    #[arg(long = "allow-peer")]
    allow_peers: Vec<String>,

    /// Open pairing window for N seconds on startup (for testing).
    #[arg(long)]
    pairing_ttl_secs: Option<u64>,

    /// Keep running after stdin reaches EOF (for standalone/detached execution).
    #[arg(long, default_value_t = false)]
    detached: bool,
}

#[derive(Debug, Deserialize)]
struct AdminEnvelope {
    #[serde(default)]
    id: Option<serde_json::Value>,
    #[serde(flatten)]
    command: AdminCommand,
}

/// JSON-lines commands accepted on stdin from Node.js Gateway (`P2pLinkService`).
#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum AdminCommand {
    AllowPeer { endpoint_id: String },
    RevokePeer { endpoint_id: String },
    ReplaceAllowedPeers { endpoint_ids: Vec<String> },
    OpenPairingWindow { ttl_secs: u64 },
    ClosePairingWindow,
    NetworkChanged,
    Status,
    Shutdown,
}

#[derive(Debug, Serialize)]
#[serde(tag = "event", rename_all = "snake_case")]
enum DaemonEvent {
    Ready {
        endpoint_id: String,
        endpoint_addr: serde_json::Value,
    },
    Status {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<serde_json::Value>,
        endpoint_id: String,
        allowed_peers: usize,
        active_peers: Vec<PeerPathSnapshot>,
    },
    Ok {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<serde_json::Value>,
        cmd: String,
        detail: Option<String>,
    },
    Error {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<serde_json::Value>,
        message: String,
    },
}

fn resolve_pkarr_url(disable_relays: bool, discovery_url: Option<&str>) -> Result<Option<Url>> {
    if disable_relays {
        return Ok(None);
    }
    match discovery_url.map(str::trim) {
        Some(raw) if !raw.is_empty() => {
            Ok(Some(Url::parse(raw).with_context(|| {
                format!("invalid discovery URL: {raw}")
            })?))
        }
        _ => Ok(None),
    }
}

async fn emit(stdout: &mut tokio::io::Stdout, event: &DaemonEvent) -> Result<()> {
    let mut line = serde_json::to_string(event)?;
    line.push('\n');
    stdout.write_all(line.as_bytes()).await?;
    stdout.flush().await?;
    Ok(())
}

async fn wait_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        match signal(SignalKind::terminate()) {
            Ok(mut sigterm) => {
                tokio::select! {
                    _ = tokio::signal::ctrl_c() => {
                        info!("received SIGINT, shutting down");
                    }
                    _ = sigterm.recv() => {
                        info!("received SIGTERM, shutting down");
                    }
                }
                return;
            }
            Err(err) => {
                warn!(%err, "failed to register SIGTERM handler, falling back to ctrl-c");
            }
        }
    }
    let _ = tokio::signal::ctrl_c().await;
    info!("received ctrl-c, shutting down");
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,xopc_link_core=info".into()),
        )
        .init();

    let args = Args::parse();
    let secret_key = load_or_create_secret_key(&args.key_path)?;

    // Parse initial allowlist BEFORE starting the QUIC router so paired peers are never
    // briefly rejected during startup.
    let initial_allowed_peers: Vec<EndpointId> = args
        .allow_peers
        .iter()
        .map(|peer_str| {
            peer_str
                .parse::<EndpointId>()
                .with_context(|| format!("invalid --allow-peer EndpointId: {peer_str}"))
        })
        .collect::<Result<Vec<_>>>()?;

    let relay_urls: Vec<RelayUrl> = if args.disable_relays {
        Vec::new()
    } else {
        args.relay_urls
            .iter()
            .map(|s| {
                s.parse::<RelayUrl>()
                    .with_context(|| format!("invalid relay URL: {s}"))
            })
            .collect::<Result<Vec<_>>>()?
    };

    let pkarr_relay_url = resolve_pkarr_url(args.disable_relays, args.discovery_url.as_deref())?;

    let cfg = LinkEndpointConfig {
        secret_key,
        relay_urls,
        pkarr_relay_url,
        disable_relays: args.disable_relays,
        alpns: vec![ALPN_HTTP1.to_vec()],
    };

    let server =
        XopcLinkServer::start_with_allowed_peers(cfg, args.gateway_target, initial_allowed_peers)
            .await?;

    if let Some(secs) = args.pairing_ttl_secs {
        server.open_pairing_window(Duration::from_secs(secs));
    }

    if !args.disable_relays {
        let _ = tokio::time::timeout(Duration::from_secs(10), server.wait_online()).await;
    }

    let endpoint_id = server.endpoint_id().to_string();
    let endpoint_addr = serde_json::to_value(server.endpoint_addr())?;
    info!(%endpoint_id, target = %args.gateway_target, "xopc-link-daemon ready");

    let mut stdout = tokio::io::stdout();
    emit(
        &mut stdout,
        &DaemonEvent::Ready {
            endpoint_id: endpoint_id.clone(),
            endpoint_addr,
        },
    )
    .await?;

    let mut stdin_lines = BufReader::new(tokio::io::stdin()).lines();
    let shutdown_signal = wait_shutdown_signal();
    tokio::pin!(shutdown_signal);

    loop {
        tokio::select! {
            _ = &mut shutdown_signal => {
                break;
            }
            line = stdin_lines.next_line() => {
                let Ok(Some(line)) = line else {
                    if args.detached {
                        info!("stdin closed in detached mode; waiting for termination signal");
                        shutdown_signal.await;
                    } else {
                        info!("stdin closed (parent exited), shutting down");
                    }
                    break;
                };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let fallback_id = serde_json::from_str::<serde_json::Value>(trimmed)
                    .ok()
                    .and_then(|v| v.get("id").cloned());

                match serde_json::from_str::<AdminEnvelope>(trimmed) {
                    Ok(AdminEnvelope { id, command: AdminCommand::AllowPeer { endpoint_id: peer_str } }) => {
                        match peer_str.parse::<EndpointId>() {
                            Ok(peer) => {
                                server.allow_peer(peer);
                                emit(&mut stdout, &DaemonEvent::Ok { id, cmd: "allow_peer".into(), detail: Some(peer_str) }).await?;
                            }
                            Err(err) => {
                                emit(&mut stdout, &DaemonEvent::Error { id, message: format!("invalid endpoint_id: {err}") }).await?;
                            }
                        }
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::RevokePeer { endpoint_id: peer_str } }) => {
                        match peer_str.parse::<EndpointId>() {
                            Ok(peer) => {
                                let closed = server.revoke_peer(&peer);
                                emit(&mut stdout, &DaemonEvent::Ok { id, cmd: "revoke_peer".into(), detail: Some(format!("closed={closed}")) }).await?;
                            }
                            Err(err) => {
                                emit(&mut stdout, &DaemonEvent::Error { id, message: format!("invalid endpoint_id: {err}") }).await?;
                            }
                        }
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::ReplaceAllowedPeers { endpoint_ids } }) => {
                        let parsed: Result<Vec<EndpointId>, _> = endpoint_ids.iter().map(|s| s.parse()).collect();
                        match parsed {
                            Ok(peers) => {
                                let count = peers.len();
                                server.gatekeeper().replace_allowed_peers(peers);
                                emit(&mut stdout, &DaemonEvent::Ok { id, cmd: "replace_allowed_peers".into(), detail: Some(format!("count={count}")) }).await?;
                            }
                            Err(err) => {
                                emit(&mut stdout, &DaemonEvent::Error { id, message: format!("invalid endpoint_id in list: {err}") }).await?;
                            }
                        }
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::OpenPairingWindow { ttl_secs } }) => {
                        server.open_pairing_window(Duration::from_secs(ttl_secs));
                        emit(&mut stdout, &DaemonEvent::Ok { id, cmd: "open_pairing_window".into(), detail: Some(format!("ttl_secs={ttl_secs}")) }).await?;
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::ClosePairingWindow }) => {
                        server.close_pairing_window();
                        emit(&mut stdout, &DaemonEvent::Ok { id, cmd: "close_pairing_window".into(), detail: None }).await?;
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::NetworkChanged }) => {
                        match tokio::time::timeout(NETWORK_CHANGE_TIMEOUT, server.network_change()).await {
                            Ok(()) => {
                                emit(&mut stdout, &DaemonEvent::Ok { id, cmd: "network_changed".into(), detail: None }).await?;
                            }
                            Err(_) => {
                                warn!("network_change timed out after {}s", NETWORK_CHANGE_TIMEOUT.as_secs());
                                emit(&mut stdout, &DaemonEvent::Error { id, message: "network_changed timed out".into() }).await?;
                            }
                        }
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::Status }) => {
                        emit(&mut stdout, &DaemonEvent::Status {
                            id,
                            endpoint_id: endpoint_id.clone(),
                            allowed_peers: server.gatekeeper().allowed_peer_count(),
                            active_peers: server.active_peers(),
                        }).await?;
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::Shutdown }) => {
                        emit(&mut stdout, &DaemonEvent::Ok { id, cmd: "shutdown".into(), detail: None }).await?;
                        break;
                    }
                    Err(err) => {
                        warn!(%err, "invalid admin command");
                        emit(&mut stdout, &DaemonEvent::Error { id: fallback_id, message: format!("invalid command: {err}") }).await?;
                    }
                }
            }
        }
    }

    server.shutdown().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disable_relays_disables_pkarr_discovery() {
        let disabled = resolve_pkarr_url(true, Some("https://discovery.xopc.ai/pkarr")).unwrap();
        assert!(disabled.is_none());

        let enabled = resolve_pkarr_url(false, Some("https://discovery.xopc.ai/pkarr")).unwrap();
        assert_eq!(
            enabled.as_ref().map(Url::as_str),
            Some("https://discovery.xopc.ai/pkarr")
        );
    }

    #[test]
    fn admin_envelope_parses_optional_id_and_events_echo_it() {
        let with_num_id: AdminEnvelope =
            serde_json::from_str(r#"{"id":42,"cmd":"status"}"#).unwrap();
        assert_eq!(with_num_id.id, Some(serde_json::json!(42)));
        assert!(matches!(with_num_id.command, AdminCommand::Status));

        let with_str_id: AdminEnvelope =
            serde_json::from_str(r#"{"id":"req-1","cmd":"open_pairing_window","ttl_secs":30}"#)
                .unwrap();
        assert_eq!(with_str_id.id, Some(serde_json::json!("req-1")));
        assert!(matches!(
            with_str_id.command,
            AdminCommand::OpenPairingWindow { ttl_secs: 30 }
        ));

        let without_id: AdminEnvelope =
            serde_json::from_str(r#"{"cmd":"close_pairing_window"}"#).unwrap();
        assert_eq!(without_id.id, None);

        let ev_without_id = serde_json::to_value(DaemonEvent::Ok {
            id: None,
            cmd: "close_pairing_window".into(),
            detail: None,
        })
        .unwrap();
        assert!(ev_without_id.get("id").is_none());

        let ev_with_id = serde_json::to_value(DaemonEvent::Error {
            id: Some(serde_json::json!(42)),
            message: "bad".into(),
        })
        .unwrap();
        assert_eq!(ev_with_id["id"], 42);
    }
}
