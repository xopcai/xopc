use std::{net::SocketAddr, time::{Duration, Instant}};

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use iroh::{EndpointAddr, EndpointId, RelayUrl};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};
use url::Url;
use xopc_link_core::{
    ALPN_HTTP1, LinkEndpointConfig, XopcLinkClient, XopcLinkServer, generate_secret_key,
};

#[derive(Parser, Debug)]
#[command(
    name = "xopc-link-bench",
    version,
    about = "M0 real-network P2P hole-punching, latency & throughput benchmark for xopc-link"
)]
struct Cli {
    /// Custom relay URL (default: https://relay.xopc.ai/).
    #[arg(long, default_value = "https://relay.xopc.ai/")]
    relay_url: String,

    /// Custom Pkarr discovery URL (default: https://discovery.xopc.ai/pkarr).
    #[arg(long, default_value = "https://discovery.xopc.ai/pkarr")]
    discovery_url: String,

    /// Use Iroh's public n0 relays instead of custom relay (for baseline comparison).
    #[arg(long, default_value_t = false)]
    use_n0_default: bool,

    #[command(subcommand)]
    cmd: Command,
}

#[derive(Subcommand, Debug)]
enum Command {
    /// Run a desktop-side benchmark server (either proxying a real Gateway or built-in echo/download server).
    Serve {
        /// Optional existing Gateway address (if omitted, starts an embedded synthetic benchmark server).
        #[arg(long)]
        gateway_target: Option<SocketAddr>,
        /// Additional peer EndpointId(s) granted full access (required for non-pairing routes when proxying a real Gateway).
        #[arg(long = "allow-peer")]
        allow_peers: Vec<String>,
    },
    /// Connect from a second machine / cellular hotspot to measure connect time, direct upgrade, RTT, and throughput.
    Probe {
        /// Target server EndpointId printed by `xopc-link-bench serve`.
        #[arg(long)]
        peer: String,
        /// Optional relay hint URL (defaults to --relay-url).
        #[arg(long)]
        peer_relay: Option<String>,
        /// Number of HTTP health round-trips to sample.
        #[arg(long, default_value_t = 10)]
        rounds: usize,
        /// Payload size in MiB for throughput measurement (0 to skip).
        #[arg(long, default_value_t = 16)]
        download_mib: usize,
        /// Watch path changes for N seconds (e.g. switch Wi-Fi <-> 5G to verify QUIC migration).
        #[arg(long, default_value_t = 5)]
        watch_secs: u64,
        /// Use the deterministic synthetic client key (only for the embedded synthetic bench server).
        #[arg(long, default_value_t = false)]
        use_synthetic_key: bool,
    },
}

fn build_cfg(cli: &Cli, alpns: Vec<Vec<u8>>, secret_key: iroh::SecretKey) -> Result<LinkEndpointConfig> {
    let relay_urls = if cli.use_n0_default {
        Vec::new()
    } else {
        vec![
            cli.relay_url
                .parse::<RelayUrl>()
                .with_context(|| format!("invalid relay URL: {}", cli.relay_url))?,
        ]
    };
    let pkarr_relay_url = if cli.use_n0_default {
        None
    } else {
        Some(
            Url::parse(&cli.discovery_url)
                .with_context(|| format!("invalid discovery URL: {}", cli.discovery_url))?,
        )
    };
    Ok(LinkEndpointConfig {
        secret_key,
        relay_urls,
        pkarr_relay_url,
        pkarr_relay_urls: Vec::new(),
        disable_relays: false,
        alpns,
    })
}

/// Deterministic key used ONLY when probing the synthetic embedded benchmark server (never for real Gateways).
fn synthetic_bench_client_key() -> iroh::SecretKey {
    iroh::SecretKey::from_bytes(&[0x58; 32])
}

const MAX_BENCH_HTTP_HEAD_BYTES: usize = 16 * 1024;
const BENCH_HEAD_READ_TIMEOUT: Duration = Duration::from_secs(10);

async fn read_full_http_head(sock: &mut TcpStream) -> Result<Vec<u8>> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    tokio::time::timeout(BENCH_HEAD_READ_TIMEOUT, async {
        loop {
            let n = sock.read(&mut chunk).await?;
            if n == 0 {
                anyhow::bail!("EOF before completing HTTP head");
            }
            let scan_start = buf.len().saturating_sub(3);
            buf.extend_from_slice(&chunk[..n]);
            if buf[scan_start..].windows(4).any(|w| w == b"\r\n\r\n") {
                return Ok(buf);
            }
            if buf.len() > MAX_BENCH_HTTP_HEAD_BYTES {
                anyhow::bail!("HTTP head exceeded {MAX_BENCH_HTTP_HEAD_BYTES} bytes");
            }
        }
    })
    .await
    .map_err(|_| anyhow::anyhow!("timed out reading HTTP head"))?
}

async fn spawn_bench_http_server() -> Result<SocketAddr> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move {
        let chunk = vec![b'X'; 64 * 1024];
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let chunk = chunk.clone();
            tokio::spawn(async move {
                let Ok(buf) = read_full_http_head(&mut sock).await else {
                    return;
                };
                let req = String::from_utf8_lossy(&buf);
                let first = req.lines().next().unwrap_or("");
                if let Some(rest) = first.strip_prefix("GET /bench/download/") {
                    let mib: usize = rest
                        .split_whitespace()
                        .next()
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(1)
                        .min(256);
                    let total = mib * 1024 * 1024;
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {total}\r\nConnection: close\r\n\r\n"
                    );
                    if sock.write_all(header.as_bytes()).await.is_err() {
                        return;
                    }
                    let mut remaining = total;
                    while remaining > 0 {
                        let to_write = remaining.min(chunk.len());
                        if sock.write_all(&chunk[..to_write]).await.is_err() {
                            return;
                        }
                        remaining -= to_write;
                    }
                } else {
                    let body = r#"{"status":"ok","ready":true,"service":"xopc-link-bench"}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                }
            });
        }
    });
    Ok(addr)
}

async fn http_get(addr: SocketAddr, path: &str, guard: &str) -> Result<usize> {
    let mut stream = TcpStream::connect(addr).await?;
    let req = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {guard}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).await?;
    let mut total = 0usize;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = stream.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        total += n;
    }
    Ok(total)
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "warn,xopc_link_core=info".into()),
        )
        .init();

    let cli = Cli::parse();

    match &cli.cmd {
        Command::Serve {
            gateway_target,
            allow_peers,
        } => {
            let synthetic = gateway_target.is_none();
            let target = match gateway_target {
                Some(addr) => *addr,
                None => spawn_bench_http_server().await?,
            };
            let cfg = build_cfg(&cli, vec![ALPN_HTTP1.to_vec()], generate_secret_key())?;
            let server = XopcLinkServer::start(cfg, target).await?;
            server.open_pairing_window(Duration::from_secs(3600));
            if synthetic {
                // Allow synthetic bench probe client for /bench/download throughput tests only.
                server.allow_peer(synthetic_bench_client_key().public());
            }
            for peer_str in allow_peers {
                let id: EndpointId = peer_str
                    .parse()
                    .with_context(|| format!("invalid --allow-peer EndpointId: {peer_str}"))?;
                server.allow_peer(id);
            }
            server.wait_online().await;

            println!("=== xopc-link-bench SERVER READY ===");
            println!("EndpointId : {}", server.endpoint_id());
            println!("Relay      : {}", if cli.use_n0_default { "(n0 default)" } else { &cli.relay_url });
            println!("Upstream   : {target}{}", if synthetic { " (synthetic bench server)" } else { " (real Gateway)" });
            println!("\nRun on client machine / 5G hotspot:");
            if synthetic {
                println!(
                    "  cargo run --release -p xopc-link-bench -- probe --peer {} --use-synthetic-key",
                    server.endpoint_id()
                );
            } else {
                println!(
                    "  cargo run --release -p xopc-link-bench -- probe --peer {}",
                    server.endpoint_id()
                );
            }

            tokio::signal::ctrl_c().await?;
            server.shutdown().await?;
        }
        Command::Probe {
            peer,
            peer_relay,
            rounds,
            download_mib,
            watch_secs,
            use_synthetic_key,
        } => {
            let peer_id: EndpointId = peer.parse().context("invalid --peer EndpointId")?;
            let mut peer_addr = EndpointAddr::new(peer_id);
            if !cli.use_n0_default {
                let relay_str = peer_relay.as_deref().unwrap_or(&cli.relay_url);
                peer_addr = peer_addr.with_relay_url(relay_str.parse()?);
            }

            let client_key = if *use_synthetic_key {
                synthetic_bench_client_key()
            } else {
                generate_secret_key()
            };
            let cfg = build_cfg(&cli, vec![], client_key)?;
            let client = XopcLinkClient::start(cfg).await?;
            client.wait_online().await;

            let t0 = Instant::now();
            let proxy_addr = client.ensure_peer_proxy(peer_addr).await?;
            let connect_ms = t0.elapsed().as_millis();
            println!("Client EndpointId : {}", client.endpoint_id());
            println!("Connected in      : {connect_ms} ms (local proxy: {proxy_addr})");

            let guard = client.local_guard_token();
            let mut latencies = Vec::with_capacity(*rounds);
            for i in 0..*rounds {
                let start = Instant::now();
                let bytes = http_get(proxy_addr, "/api/health", guard).await?;
                let ms = start.elapsed().as_millis();
                latencies.push(ms);
                let snap = client.peer_path_snapshot(&peer_id).await;
                let kind = snap
                    .as_ref()
                    .map(|s| format!("{:?} (rtt={}ms)", s.selected_kind, s.rtt_ms.unwrap_or(0)))
                    .unwrap_or_else(|| "unknown".into());
                println!("  round {:>2}: {:>4} ms | {} bytes | path={}", i + 1, ms, bytes, kind);
                tokio::time::sleep(Duration::from_millis(200)).await;
            }

            latencies.sort_unstable();
            if !latencies.is_empty() {
                let p50 = latencies[latencies.len() / 2];
                let p95 = latencies[((latencies.len() * 95) / 100).min(latencies.len() - 1)];
                println!("Health RTT summary: p50={p50} ms, p95={p95} ms");
            }

            if *download_mib > 0 {
                let dl_start = Instant::now();
                let dl_bytes = http_get(proxy_addr, &format!("/bench/download/{download_mib}"), guard).await?;
                let secs = dl_start.elapsed().as_secs_f64().max(0.001);
                let mbps = (dl_bytes as f64 * 8.0) / (secs * 1_000_000.0);
                println!("Download probe: {dl_bytes} bytes in {secs:.2}s ({mbps:.2} Mbps)");
            }

            if *watch_secs > 0 {
                println!("Watching path evolution for {watch_secs}s (switch Wi-Fi <-> 5G now to observe migration)...");
                for sec in 1..=*watch_secs {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    if let Some(snap) = client.peer_path_snapshot(&peer_id).await {
                        println!(
                            "  t={sec}s: selected={:?} rtt={}ms addr={:?}",
                            snap.selected_kind,
                            snap.rtt_ms.unwrap_or(0),
                            snap.selected_remote_addr
                        );
                    }
                }
            }

            client.close().await;
        }
    }

    Ok(())
}
