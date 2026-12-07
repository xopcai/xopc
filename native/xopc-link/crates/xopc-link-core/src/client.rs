use std::{collections::HashMap, net::SocketAddr, sync::Arc};

use anyhow::{Context, Result};
use iroh::{Endpoint, EndpointAddr, EndpointId, endpoint::Connection};
use tokio::{
    io::{AsyncWriteExt, copy_bidirectional},
    net::TcpListener,
    sync::{Mutex, watch},
    task::JoinHandle,
};
use tracing::{debug, info, warn};

use crate::{
    config::{LinkEndpointConfig, build_iroh_endpoint},
    guard::{LocalGuardToken, read_and_strip_local_guard},
    protocol::{ALPN_HTTP1, PeerPathSnapshot, inspect_connection_path},
};

struct PeerProxyEntry {
    local_addr: SocketAddr,
    connection: Arc<Mutex<Option<Connection>>>,
    shutdown_tx: watch::Sender<bool>,
    task: JoinHandle<()>,
}

/// Client-side xopc-link runtime (mobile SDK / CLI / benchmark client).
/// Maintains a single Iroh Endpoint and exposes authenticated `127.0.0.1:0` loopback
/// proxies per paired desktop peer so existing HTTP/1.1 & WebSocket code works unmodified.
pub struct XopcLinkClient {
    endpoint: Endpoint,
    local_guard: LocalGuardToken,
    proxies: Mutex<HashMap<EndpointId, PeerProxyEntry>>,
}

impl XopcLinkClient {
    pub async fn start(cfg: LinkEndpointConfig) -> Result<Self> {
        let endpoint = build_iroh_endpoint(&cfg).await?;
        Ok(Self {
            endpoint,
            local_guard: LocalGuardToken::generate(),
            proxies: Mutex::new(HashMap::new()),
        })
    }

    pub fn endpoint_id(&self) -> EndpointId {
        self.endpoint.id()
    }

    pub fn local_guard_token(&self) -> &str {
        self.local_guard.as_str()
    }

    pub async fn wait_online(&self) {
        self.endpoint.online().await;
    }

    pub async fn network_change(&self) {
        self.endpoint.network_change().await;
    }

    /// Ensures a local loopback proxy is listening for `peer_addr`, returning `127.0.0.1:<port>`.
    /// Every incoming local TCP connection must carry `X-Xopc-Link-Guard: <local_guard_token>`.
    pub async fn ensure_peer_proxy(&self, peer_addr: EndpointAddr) -> Result<SocketAddr> {
        let peer_id = peer_addr.id;
        let mut guard = self.proxies.lock().await;
        if let Some(existing) = guard.get(&peer_id) {
            return Ok(existing.local_addr);
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .context("failed to bind local loopback proxy")?;
        let local_addr = listener.local_addr()?;

        // Establish initial QUIC connection eagerly (zero-wait relay first, upgrades to direct P2P).
        let conn = self
            .endpoint
            .connect(peer_addr.clone(), ALPN_HTTP1)
            .await
            .with_context(|| format!("failed to connect to peer {peer_id}"))?;
        let shared_conn = Arc::new(Mutex::new(Some(conn)));

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let endpoint = self.endpoint.clone();
        let local_guard = self.local_guard.clone();
        let conn_holder = Arc::clone(&shared_conn);

        let task = tokio::spawn(async move {
            info!(%peer_id, %local_addr, "started local xopc-link loopback proxy");
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    accepted = listener.accept() => {
                        let (mut local_stream, _) = match accepted {
                            Ok(pair) => pair,
                            Err(err) => {
                                warn!(%peer_id, %err, "loopback accept failed");
                                continue;
                            }
                        };
                        let _ = local_stream.set_nodelay(true);
                        let endpoint = endpoint.clone();
                        let peer_addr = peer_addr.clone();
                        let local_guard = local_guard.clone();
                        let conn_holder = Arc::clone(&conn_holder);

                        tokio::spawn(async move {
                            let sanitized_head = match read_and_strip_local_guard(&mut local_stream, &local_guard).await {
                                Ok(bytes) => bytes,
                                Err(err) => {
                                    warn!(%peer_id, %err, "rejected unguarded local loopback request");
                                    let _ = local_stream
                                        .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                                        .await;
                                    return;
                                }
                            };

                            let conn = match get_or_reconnect(&endpoint, &peer_addr, &conn_holder).await {
                                Ok(c) => c,
                                Err(err) => {
                                    warn!(%peer_id, %err, "peer reconnect failed");
                                    let _ = local_stream
                                        .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                                        .await;
                                    return;
                                }
                            };

                            let (mut quic_send, quic_recv) = match conn.open_bi().await {
                                Ok(pair) => pair,
                                Err(err) => {
                                    debug!(%peer_id, %err, "open_bi failed, clearing cached connection");
                                    *conn_holder.lock().await = None;
                                    let _ = local_stream
                                        .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                                        .await;
                                    return;
                                }
                            };

                            if let Err(err) = quic_send.write_all(&sanitized_head).await {
                                debug!(%peer_id, %err, "failed forwarding sanitized head");
                                return;
                            }

                            let mut quic_duplex = tokio::io::join(quic_recv, quic_send);
                            if let Err(err) = copy_bidirectional(&mut local_stream, &mut quic_duplex).await {
                                debug!(%peer_id, %err, "client stream closed");
                            }
                        });
                    }
                }
            }
        });

        guard.insert(
            peer_id,
            PeerProxyEntry {
                local_addr,
                connection: shared_conn,
                shutdown_tx,
                task,
            },
        );
        Ok(local_addr)
    }

    pub async fn peer_path_snapshot(&self, peer_id: &EndpointId) -> Option<PeerPathSnapshot> {
        let conn_arc = {
            let guard = self.proxies.lock().await;
            guard.get(peer_id).map(|e| Arc::clone(&e.connection))
        }?;
        let conn_guard = conn_arc.lock().await;
        conn_guard.as_ref().map(inspect_connection_path)
    }

    pub async fn close(self) {
        let mut guard = self.proxies.lock().await;
        for (_, entry) in guard.drain() {
            let _ = entry.shutdown_tx.send(true);
            entry.task.abort();
        }
        drop(guard);
        self.endpoint.close().await;
    }
}

async fn get_or_reconnect(
    endpoint: &Endpoint,
    peer_addr: &EndpointAddr,
    holder: &Mutex<Option<Connection>>,
) -> Result<Connection> {
    let mut guard = holder.lock().await;
    if let Some(conn) = guard.as_ref()
        && conn.close_reason().is_none()
    {
        return Ok(conn.clone());
    }
    let fresh = endpoint
        .connect(peer_addr.clone(), ALPN_HTTP1)
        .await
        .with_context(|| format!("failed to reconnect to peer {}", peer_addr.id))?;
    *guard = Some(fresh.clone());
    Ok(fresh)
}
