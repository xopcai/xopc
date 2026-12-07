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

    /// Disable all relays (LAN/localhost only).
    #[arg(long, default_value_t = false)]
    disable_relays: bool,

    /// Initial allowed peer EndpointId(s), repeatable.
    #[arg(long = "allow-peer")]
    allow_peers: Vec<String>,

    /// Open pairing window for N seconds on startup (for testing).
    #[arg(long)]
    pairing_ttl_secs: Option<u64>,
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
        endpoint_id: String,
        allowed_peers: usize,
        active_peers: Vec<PeerPathSnapshot>,
    },
    Ok {
        cmd: String,
        detail: Option<String>,
    },
    Error {
        message: String,
    },
}

async fn emit(stdout: &mut tokio::io::Stdout, event: &DaemonEvent) -> Result<()> {
    let mut line = serde_json::to_string(event)?;
    line.push('\n');
    stdout.write_all(line.as_bytes()).await?;
    stdout.flush().await?;
    Ok(())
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

    let relay_urls: Vec<RelayUrl> = if args.disable_relays {
        Vec::new()
    } else {
        args.relay_urls
            .iter()
            .map(|s| s.parse::<RelayUrl>().with_context(|| format!("invalid relay URL: {s}")))
            .collect::<Result<Vec<_>>>()?
    };

    let pkarr_relay_url = match args.discovery_url.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            Some(Url::parse(raw).with_context(|| format!("invalid discovery URL: {raw}"))?)
        }
        _ => None,
    };

    let cfg = LinkEndpointConfig {
        secret_key,
        relay_urls,
        pkarr_relay_url,
        disable_relays: args.disable_relays,
        alpns: vec![ALPN_HTTP1.to_vec()],
    };

    let server = XopcLinkServer::start(cfg, args.gateway_target).await?;

    for peer_str in &args.allow_peers {
        let peer: EndpointId = peer_str
            .parse()
            .with_context(|| format!("invalid --allow-peer EndpointId: {peer_str}"))?;
        server.allow_peer(peer);
    }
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

    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                info!("received ctrl-c, shutting down");
                break;
            }
            line = stdin_lines.next_line() => {
                let Ok(Some(line)) = line else {
                    // Keep running if stdin is closed in detached mode; exit only on Shutdown/SIGINT.
                    tokio::signal::ctrl_c().await.ok();
                    break;
                };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                match serde_json::from_str::<AdminCommand>(trimmed) {
                    Ok(AdminCommand::AllowPeer { endpoint_id: id }) => {
                        match id.parse::<EndpointId>() {
                            Ok(peer) => {
                                server.allow_peer(peer);
                                emit(&mut stdout, &DaemonEvent::Ok { cmd: "allow_peer".into(), detail: Some(id) }).await?;
                            }
                            Err(err) => {
                                emit(&mut stdout, &DaemonEvent::Error { message: format!("invalid endpoint_id: {err}") }).await?;
                            }
                        }
                    }
                    Ok(AdminCommand::RevokePeer { endpoint_id: id }) => {
                        match id.parse::<EndpointId>() {
                            Ok(peer) => {
                                let closed = server.revoke_peer(&peer);
                                emit(&mut stdout, &DaemonEvent::Ok { cmd: "revoke_peer".into(), detail: Some(format!("closed={closed}")) }).await?;
                            }
                            Err(err) => {
                                emit(&mut stdout, &DaemonEvent::Error { message: format!("invalid endpoint_id: {err}") }).await?;
                            }
                        }
                    }
                    Ok(AdminCommand::ReplaceAllowedPeers { endpoint_ids }) => {
                        let parsed: Result<Vec<EndpointId>, _> = endpoint_ids.iter().map(|s| s.parse()).collect();
                        match parsed {
                            Ok(peers) => {
                                let count = peers.len();
                                server.gatekeeper().replace_allowed_peers(peers);
                                emit(&mut stdout, &DaemonEvent::Ok { cmd: "replace_allowed_peers".into(), detail: Some(format!("count={count}")) }).await?;
                            }
                            Err(err) => {
                                emit(&mut stdout, &DaemonEvent::Error { message: format!("invalid endpoint_id in list: {err}") }).await?;
                            }
                        }
                    }
                    Ok(AdminCommand::OpenPairingWindow { ttl_secs }) => {
                        server.open_pairing_window(Duration::from_secs(ttl_secs));
                        emit(&mut stdout, &DaemonEvent::Ok { cmd: "open_pairing_window".into(), detail: Some(format!("ttl_secs={ttl_secs}")) }).await?;
                    }
                    Ok(AdminCommand::ClosePairingWindow) => {
                        server.close_pairing_window();
                        emit(&mut stdout, &DaemonEvent::Ok { cmd: "close_pairing_window".into(), detail: None }).await?;
                    }
                    Ok(AdminCommand::NetworkChanged) => {
                        server.network_change().await;
                        emit(&mut stdout, &DaemonEvent::Ok { cmd: "network_changed".into(), detail: None }).await?;
                    }
                    Ok(AdminCommand::Status) => {
                        emit(&mut stdout, &DaemonEvent::Status {
                            endpoint_id: endpoint_id.clone(),
                            allowed_peers: server.gatekeeper().allowed_peer_count(),
                            active_peers: server.active_peers(),
                        }).await?;
                    }
                    Ok(AdminCommand::Shutdown) => {
                        emit(&mut stdout, &DaemonEvent::Ok { cmd: "shutdown".into(), detail: None }).await?;
                        break;
                    }
                    Err(err) => {
                        warn!(%err, "invalid admin command");
                        emit(&mut stdout, &DaemonEvent::Error { message: format!("invalid command: {err}") }).await?;
                    }
                }
            }
        }
    }

    server.shutdown().await?;
    Ok(())
}
