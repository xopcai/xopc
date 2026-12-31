mod voice_bridge;
mod webrtc_str0m;

use std::{
    net::SocketAddr,
    path::PathBuf,
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use clap::Parser;
use iroh::{Endpoint, EndpointAddr, EndpointId, RelayUrl};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::watch,
    task::JoinHandle,
    time::MissedTickBehavior,
};
use tracing::{info, warn};
use url::Url;
use voice_bridge::{VoiceDaemonManager, VoiceDaemonMediaMode};
use webrtc_str0m::WebRtcSignalPayload;
use xopc_link_core::{
    ALPN_HTTP1, ALPN_VOICE_MEDIA_V4, LinkEndpointConfig, PeerPathSnapshot, XopcLinkServer,
    load_or_create_secret_key,
};
use xopc_voice_media::{OpusConfig, SemanticEouRequest, SemanticEouResponse, VoiceMediaStats};

const NETWORK_CHANGE_TIMEOUT: Duration = Duration::from_secs(8);
const HEALTH_WATCHDOG_INTERVAL: Duration = Duration::from_secs(15);
const HEALTH_WATCHDOG_DISCONNECT_THRESHOLD: u32 = 2;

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

    /// Optional Pkarr discovery URL(s), repeatable or comma-separated (e.g. https://discovery.xopc.ai/pkarr).
    #[arg(
        long = "discovery-url",
        value_delimiter = ',',
        default_value = "https://discovery.xopc.ai/pkarr"
    )]
    discovery_urls: Vec<String>,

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
    VoiceOpenSession {
        session_id: String,
        media_token: String,
        mode: VoiceDaemonMediaMode,
        #[serde(default)]
        ipc_socket_path: Option<PathBuf>,
        #[serde(default = "default_voice_epoch")]
        connection_epoch: u16,
        #[serde(default)]
        opus_config: OpusConfig,
    },
    VoiceUpdateEpoch {
        session_id: String,
        connection_epoch: u16,
    },
    VoiceWebRtcSignal {
        session_id: String,
        signal: WebRtcSignalPayload,
    },
    VoiceCloseSession {
        session_id: String,
    },
    VoiceSessionStats {
        session_id: String,
    },
    VoiceEvalTurn {
        request: SemanticEouRequest,
    },
    Shutdown,
}

fn default_voice_epoch() -> u16 {
    1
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
        uptime_secs: u64,
        relay_connected: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        direct_addrs: Vec<String>,
    },
    VoiceWebRtcSignal {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<serde_json::Value>,
        session_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        signal: Option<WebRtcSignalPayload>,
    },
    VoiceStats {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<serde_json::Value>,
        session_id: String,
        stats: VoiceMediaStats,
    },
    VoiceTurnEvaluated {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<serde_json::Value>,
        result: SemanticEouResponse,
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

fn resolve_pkarr_urls(disable_relays: bool, discovery_urls: &[String]) -> Result<Vec<Url>> {
    if disable_relays {
        return Ok(Vec::new());
    }
    let mut urls = Vec::new();
    for entry in discovery_urls {
        for raw in entry.split(',') {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let parsed =
                Url::parse(trimmed).with_context(|| format!("invalid discovery URL: {trimmed}"))?;
            if !urls.contains(&parsed) {
                urls.push(parsed);
            }
        }
    }
    Ok(urls)
}

fn is_relay_connected(addr: &EndpointAddr, disable_relays: bool) -> bool {
    disable_relays || addr.relay_urls().next().is_some()
}

fn is_usable_direct_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            !v4.is_loopback() && !v4.is_unspecified() && !v4.is_link_local() && !v4.is_multicast()
        }
        std::net::IpAddr::V6(v6) => {
            !v6.is_loopback()
                && !v6.is_unspecified()
                && !v6.is_unicast_link_local()
                && !v6.is_multicast()
        }
    }
}

fn extract_direct_addrs(addr: &EndpointAddr) -> Vec<String> {
    let mut lan = Vec::new();
    let mut public = Vec::new();
    for sock in addr.ip_addrs() {
        let ip = sock.ip();
        if !is_usable_direct_ip(ip) {
            continue;
        }
        let formatted = sock.to_string();
        let is_lan = match ip {
            std::net::IpAddr::V4(v4) => v4.is_private(),
            std::net::IpAddr::V6(v6) => v6.is_unique_local(),
        };
        if is_lan {
            if !lan.contains(&formatted) {
                lan.push(formatted);
            }
        } else if !public.contains(&formatted) {
            public.push(formatted);
        }
    }
    lan.extend(public);
    lan.truncate(8);
    lan
}

#[derive(Debug, Default)]
struct HealthWatchdogState {
    consecutive_disconnected: u32,
}

impl HealthWatchdogState {
    /// Records one health check sample and returns `true` when the disconnect threshold is reached
    /// and a `network_change` self-heal should be triggered.
    fn record_check(&mut self, relay_connected: bool) -> bool {
        if relay_connected {
            self.consecutive_disconnected = 0;
            return false;
        }
        self.consecutive_disconnected = self.consecutive_disconnected.saturating_add(1);
        if self.consecutive_disconnected >= HEALTH_WATCHDOG_DISCONNECT_THRESHOLD {
            self.consecutive_disconnected = 0;
            true
        } else {
            false
        }
    }
}

async fn wait_watch_shutdown(rx: &mut watch::Receiver<bool>) {
    if *rx.borrow() {
        return;
    }
    while rx.changed().await.is_ok() {
        if *rx.borrow() {
            return;
        }
    }
}

fn spawn_health_watchdog(
    endpoint: Endpoint,
    mut shutdown_rx: watch::Receiver<bool>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(HEALTH_WATCHDOG_INTERVAL);
        interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
        // Wait one full interval after startup before checking relay connectivity.
        interval.tick().await;

        let mut state = HealthWatchdogState::default();
        loop {
            tokio::select! {
                _ = wait_watch_shutdown(&mut shutdown_rx) => break,
                _ = interval.tick() => {
                    let connected = endpoint.addr().relay_urls().next().is_some();
                    let was_disconnected = state.consecutive_disconnected;
                    if connected && was_disconnected > 0 {
                        info!(missed_checks = was_disconnected, "relay connectivity restored");
                    }
                    let should_heal = state.record_check(connected);
                    if !connected && !should_heal {
                        warn!(
                            consecutive_disconnected = state.consecutive_disconnected,
                            threshold = HEALTH_WATCHDOG_DISCONNECT_THRESHOLD,
                            "relay connectivity missing during health check"
                        );
                    }
                    if should_heal {
                        warn!(
                            threshold = HEALTH_WATCHDOG_DISCONNECT_THRESHOLD,
                            "relay disconnected for consecutive checks; triggering network_change self-heal"
                        );
                        let heal = tokio::select! {
                            _ = wait_watch_shutdown(&mut shutdown_rx) => break,
                            res = tokio::time::timeout(NETWORK_CHANGE_TIMEOUT, endpoint.network_change()) => res,
                        };
                        match heal {
                            Ok(()) => {
                                info!("health watchdog network_change completed");
                            }
                            Err(_) => {
                                warn!(
                                    "health watchdog network_change timed out after {}s",
                                    NETWORK_CHANGE_TIMEOUT.as_secs()
                                );
                            }
                        }
                    }
                }
            }
        }
    })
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

    let pkarr_relay_urls = resolve_pkarr_urls(args.disable_relays, &args.discovery_urls)?;

    let cfg = LinkEndpointConfig {
        secret_key,
        relay_urls,
        pkarr_relay_url: pkarr_relay_urls.first().cloned(),
        pkarr_relay_urls,
        disable_relays: args.disable_relays,
        alpns: vec![ALPN_HTTP1.to_vec(), ALPN_VOICE_MEDIA_V4.to_vec()],
    };

    let started_at = Instant::now();
    let server =
        XopcLinkServer::start_with_allowed_peers(cfg, args.gateway_target, initial_allowed_peers)
            .await?;
    let voice_manager = VoiceDaemonManager::new(server.voice_registry().clone());

    if let Some(secs) = args.pairing_ttl_secs {
        server.open_pairing_window(Duration::from_secs(secs));
    }

    if !args.disable_relays {
        let _ = tokio::time::timeout(Duration::from_secs(10), server.wait_online()).await;
    }

    let (watchdog_shutdown_tx, watchdog_shutdown_rx) = watch::channel(false);
    let watchdog_handle = if !args.disable_relays {
        Some(spawn_health_watchdog(
            server.endpoint().clone(),
            watchdog_shutdown_rx,
        ))
    } else {
        None
    };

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
                        let _ = voice_manager.reap_idle_sessions().await;
                        let addr = server.endpoint_addr();
                        let relay_connected = is_relay_connected(&addr, args.disable_relays);
                        let direct_addrs = extract_direct_addrs(&addr);
                        emit(&mut stdout, &DaemonEvent::Status {
                            id,
                            endpoint_id: endpoint_id.clone(),
                            allowed_peers: server.gatekeeper().allowed_peer_count(),
                            active_peers: server.active_peers(),
                            uptime_secs: started_at.elapsed().as_secs(),
                            relay_connected,
                            direct_addrs,
                        }).await?;
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::VoiceOpenSession { session_id, media_token, mode, ipc_socket_path, connection_epoch, opus_config } }) => {
                        match voice_manager.open_session(session_id.clone(), media_token, mode, ipc_socket_path, connection_epoch, opus_config).await {
                            Ok(tag) => {
                                let detail = tag.map(|t| format!("session_tag={t}"));
                                emit(&mut stdout, &DaemonEvent::Ok { id, cmd: "voice_open_session".into(), detail }).await?;
                            }
                            Err(err) => {
                                emit(&mut stdout, &DaemonEvent::Error { id, message: format!("voice_open_session failed: {err}") }).await?;
                            }
                        }
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::VoiceUpdateEpoch { session_id, connection_epoch } }) => {
                        match voice_manager.update_epoch(&session_id, connection_epoch).await {
                            Ok(()) => {
                                emit(&mut stdout, &DaemonEvent::Ok { id, cmd: "voice_update_epoch".into(), detail: Some(format!("epoch={connection_epoch}")) }).await?;
                            }
                            Err(err) => {
                                emit(&mut stdout, &DaemonEvent::Error { id, message: format!("voice_update_epoch failed: {err}") }).await?;
                            }
                        }
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::VoiceWebRtcSignal { session_id, signal } }) => {
                        match voice_manager.handle_webrtc_signal(&session_id, signal).await {
                            Ok(reply_signal) => {
                                emit(&mut stdout, &DaemonEvent::VoiceWebRtcSignal { id, session_id, signal: reply_signal }).await?;
                            }
                            Err(err) => {
                                emit(&mut stdout, &DaemonEvent::Error { id, message: format!("voice_web_rtc_signal failed: {err}") }).await?;
                            }
                        }
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::VoiceCloseSession { session_id } }) => {
                        let closed = voice_manager.close_session(&session_id).await;
                        emit(&mut stdout, &DaemonEvent::Ok { id, cmd: "voice_close_session".into(), detail: Some(format!("closed={closed}")) }).await?;
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::VoiceSessionStats { session_id } }) => {
                        match voice_manager.stats(&session_id).await {
                            Ok(stats) => {
                                emit(&mut stdout, &DaemonEvent::VoiceStats { id, session_id, stats }).await?;
                            }
                            Err(err) => {
                                emit(&mut stdout, &DaemonEvent::Error { id, message: format!("voice_session_stats failed: {err}") }).await?;
                            }
                        }
                    }
                    Ok(AdminEnvelope { id, command: AdminCommand::VoiceEvalTurn { request } }) => {
                        let result = voice_manager.eval_turn(&request);
                        emit(&mut stdout, &DaemonEvent::VoiceTurnEvaluated { id, result }).await?;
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

    voice_manager.shutdown_all().await;
    let _ = watchdog_shutdown_tx.send(true);
    if let Some(handle) = watchdog_handle {
        let _ = tokio::time::timeout(Duration::from_millis(200), handle).await;
    }
    match tokio::time::timeout(Duration::from_millis(800), server.shutdown()).await {
        Ok(res) => res?,
        Err(_) => warn!("timed out waiting for Iroh router shutdown; exiting"),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disable_relays_disables_pkarr_discovery() {
        let urls = vec!["https://discovery.xopc.ai/pkarr".to_string()];
        let disabled = resolve_pkarr_urls(true, &urls).unwrap();
        assert!(disabled.is_empty());

        let enabled = resolve_pkarr_urls(false, &urls).unwrap();
        assert_eq!(
            enabled.iter().map(Url::as_str).collect::<Vec<_>>(),
            vec!["https://discovery.xopc.ai/pkarr"]
        );
    }

    #[test]
    fn cli_supports_single_repeated_and_comma_separated_discovery_urls() {
        let default_args =
            Args::try_parse_from(["xopc-link-daemon", "--key-path", "/tmp/k"]).unwrap();
        assert_eq!(
            resolve_pkarr_urls(false, &default_args.discovery_urls)
                .unwrap()
                .iter()
                .map(Url::as_str)
                .collect::<Vec<_>>(),
            vec!["https://discovery.xopc.ai/pkarr"]
        );

        let single_args = Args::try_parse_from([
            "xopc-link-daemon",
            "--key-path",
            "/tmp/k",
            "--discovery-url",
            "https://d1.example/pkarr",
        ])
        .unwrap();
        assert_eq!(
            resolve_pkarr_urls(false, &single_args.discovery_urls)
                .unwrap()
                .iter()
                .map(Url::as_str)
                .collect::<Vec<_>>(),
            vec!["https://d1.example/pkarr"]
        );

        let repeated_args = Args::try_parse_from([
            "xopc-link-daemon",
            "--key-path",
            "/tmp/k",
            "--discovery-url",
            "https://d1.example/pkarr",
            "--discovery-url",
            "https://d2.example/pkarr",
        ])
        .unwrap();
        assert_eq!(
            resolve_pkarr_urls(false, &repeated_args.discovery_urls)
                .unwrap()
                .iter()
                .map(Url::as_str)
                .collect::<Vec<_>>(),
            vec!["https://d1.example/pkarr", "https://d2.example/pkarr"]
        );

        let csv_args = Args::try_parse_from([
            "xopc-link-daemon",
            "--key-path",
            "/tmp/k",
            "--discovery-url",
            "https://d1.example/pkarr,https://d2.example/pkarr,https://d1.example/pkarr",
        ])
        .unwrap();
        assert_eq!(
            resolve_pkarr_urls(false, &csv_args.discovery_urls)
                .unwrap()
                .iter()
                .map(Url::as_str)
                .collect::<Vec<_>>(),
            vec!["https://d1.example/pkarr", "https://d2.example/pkarr"]
        );

        let empty_args = Args::try_parse_from([
            "xopc-link-daemon",
            "--key-path",
            "/tmp/k",
            "--discovery-url",
            "",
        ])
        .unwrap();
        assert!(
            resolve_pkarr_urls(false, &empty_args.discovery_urls)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn health_watchdog_triggers_after_two_consecutive_disconnects() {
        let mut state = HealthWatchdogState::default();
        assert!(!state.record_check(true));
        assert!(!state.record_check(false));
        assert_eq!(state.consecutive_disconnected, 1);
        // Recovery resets counter.
        assert!(!state.record_check(true));
        assert_eq!(state.consecutive_disconnected, 0);
        // Two consecutive misses trigger self-heal and reset.
        assert!(!state.record_check(false));
        assert!(state.record_check(false));
        assert_eq!(state.consecutive_disconnected, 0);
    }

    #[test]
    fn status_event_includes_uptime_and_relay_connected() {
        let ev = serde_json::to_value(DaemonEvent::Status {
            id: Some(serde_json::json!(7)),
            endpoint_id: "abc".into(),
            allowed_peers: 2,
            active_peers: vec![],
            uptime_secs: 123,
            relay_connected: true,
            direct_addrs: vec!["192.168.1.46:50411".into()],
        })
        .unwrap();
        assert_eq!(ev["event"], "status");
        assert_eq!(ev["id"], 7);
        assert_eq!(ev["uptime_secs"], 123);
        assert_eq!(ev["relay_connected"], true);
        assert_eq!(ev["direct_addrs"][0], "192.168.1.46:50411");

        let id = xopc_link_core::generate_secret_key().public();
        let addr_without_relay = EndpointAddr::new(id);
        assert!(!is_relay_connected(&addr_without_relay, false));
        assert!(is_relay_connected(&addr_without_relay, true));

        let addr_with_ips = EndpointAddr::new(id).with_addrs([
            iroh::TransportAddr::Ip("127.0.0.1:1234".parse().unwrap()),
            iroh::TransportAddr::Ip("203.0.113.5:50411".parse().unwrap()),
            iroh::TransportAddr::Ip("192.168.1.46:50411".parse().unwrap()),
        ]);
        assert_eq!(
            extract_direct_addrs(&addr_with_ips),
            vec![
                "192.168.1.46:50411".to_string(),
                "203.0.113.5:50411".to_string()
            ]
        );

        let addr_with_relay =
            addr_without_relay.with_relay_url("https://relay.xopc.ai/".parse().unwrap());
        assert!(is_relay_connected(&addr_with_relay, false));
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
