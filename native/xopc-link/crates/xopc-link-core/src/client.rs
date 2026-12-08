use std::{
    collections::HashMap,
    convert::Infallible,
    net::SocketAddr,
    sync::{Arc, RwLock},
    time::Duration,
};

use anyhow::{Context, Result};
use http_body_util::{BodyExt, Full, combinators::UnsyncBoxBody};
use hyper::{
    Request, Response, StatusCode, Version,
    body::{Bytes, Incoming},
    header::{self, HeaderValue},
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use iroh::{
    Endpoint, EndpointAddr, EndpointId,
    endpoint::{Connection, RecvStream, SendStream},
};
use tokio::{
    io::copy_bidirectional,
    net::TcpListener,
    sync::{Mutex, Semaphore, watch},
    task::JoinHandle,
    time::timeout,
};
use tracing::{debug, info, warn};

use crate::{
    config::{LinkEndpointConfig, build_iroh_endpoint},
    guard::{LocalGuardToken, verify_and_strip_local_guard},
    pairing::remove_hop_headers,
    protocol::{ALPN_HTTP1, PeerPathSnapshot, inspect_connection_path},
};

const MAX_LOCAL_CONNECTIONS: usize = 256;
const ACCEPT_ERROR_BACKOFF: Duration = Duration::from_millis(50);
const LOCAL_HEADER_READ_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_LOCAL_HEAD_BYTES: usize = 64 * 1024;
const PEER_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

type ProxyResponse = Response<UnsyncBoxBody<Bytes, hyper::Error>>;

struct PeerProxyEntry {
    local_addr: SocketAddr,
    peer_addr: Arc<RwLock<EndpointAddr>>,
    conn_snapshot: Arc<RwLock<Option<Connection>>>,
    shutdown_tx: watch::Sender<bool>,
    task: JoinHandle<()>,
}

/// Client-side xopc-link runtime (mobile SDK / CLI / benchmark client).
/// Maintains a single Iroh Endpoint and exposes authenticated `127.0.0.1:0` loopback
/// proxies per paired desktop peer so existing HTTP/1.1 & WebSocket code works unmodified.
pub struct XopcLinkClient {
    endpoint: Endpoint,
    local_guard: LocalGuardToken,
    proxies: RwLock<HashMap<EndpointId, PeerProxyEntry>>,
}

impl XopcLinkClient {
    pub async fn start(cfg: LinkEndpointConfig) -> Result<Self> {
        let endpoint = build_iroh_endpoint(&cfg).await?;
        Ok(Self {
            endpoint,
            local_guard: LocalGuardToken::generate(),
            proxies: RwLock::new(HashMap::new()),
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
    /// Every incoming HTTP request on local loopback connections must carry a single valid
    /// `X-Xopc-Link-Guard: <local_guard_token>` header, which is validated and stripped per request.
    pub async fn ensure_peer_proxy(&self, peer_addr: EndpointAddr) -> Result<SocketAddr> {
        let peer_id = peer_addr.id;
        {
            let guard = self.proxies.read().expect("proxies lock poisoned");
            if let Some(existing) = guard.get(&peer_id) {
                // Refresh relay/direct hints so subsequent reconnects use the latest address info.
                *existing
                    .peer_addr
                    .write()
                    .expect("peer_addr lock poisoned") = peer_addr;
                return Ok(existing.local_addr);
            }
        }

        // Perform network dial and listener bind WITHOUT holding `self.proxies`.
        let conn = connect_peer(&self.endpoint, &peer_addr).await?;
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .context("failed to bind local loopback proxy")?;
        let local_addr = listener.local_addr()?;

        let mut guard = self.proxies.write().expect("proxies lock poisoned");
        if let Some(existing) = guard.get(&peer_id) {
            *existing
                .peer_addr
                .write()
                .expect("peer_addr lock poisoned") = peer_addr;
            return Ok(existing.local_addr);
        }

        let peer_addr_rw = Arc::new(RwLock::new(peer_addr));
        let conn_snapshot = Arc::new(RwLock::new(Some(conn.clone())));
        let conn_holder = Arc::new(Mutex::new(Some(conn)));
        let conn_limiter = Arc::new(Semaphore::new(MAX_LOCAL_CONNECTIONS));
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

        let endpoint = self.endpoint.clone();
        let local_guard = self.local_guard.clone();
        let peer_addr_for_task = Arc::clone(&peer_addr_rw);
        let conn_snapshot_for_task = Arc::clone(&conn_snapshot);

        let task = tokio::spawn(async move {
            info!(%peer_id, %local_addr, "started local xopc-link loopback proxy");
            loop {
                let permit = tokio::select! {
                    _ = wait_shutdown(&mut shutdown_rx) => break,
                    res = conn_limiter.clone().acquire_owned() => match res {
                        Ok(permit) => permit,
                        Err(_) => break,
                    }
                };

                let accepted = tokio::select! {
                    _ = wait_shutdown(&mut shutdown_rx) => break,
                    res = listener.accept() => res,
                };

                let (local_stream, _) = match accepted {
                    Ok(pair) => pair,
                    Err(err) => {
                        drop(permit);
                        warn!(%peer_id, %err, "loopback accept failed");
                        tokio::select! {
                            _ = wait_shutdown(&mut shutdown_rx) => break,
                            _ = tokio::time::sleep(ACCEPT_ERROR_BACKOFF) => {}
                        }
                        continue;
                    }
                };
                let _ = local_stream.set_nodelay(true);

                let endpoint = endpoint.clone();
                let peer_addr_rw = Arc::clone(&peer_addr_for_task);
                let local_guard = local_guard.clone();
                let conn_holder = Arc::clone(&conn_holder);
                let conn_snapshot = Arc::clone(&conn_snapshot_for_task);
                let mut conn_shutdown_rx = shutdown_rx.clone();

                tokio::spawn(async move {
                    let _permit = permit;
                    let req_shutdown_rx = conn_shutdown_rx.clone();
                    let service = service_fn(move |request| {
                        let endpoint = endpoint.clone();
                        let peer_addr_rw = Arc::clone(&peer_addr_rw);
                        let local_guard = local_guard.clone();
                        let conn_holder = Arc::clone(&conn_holder);
                        let conn_snapshot = Arc::clone(&conn_snapshot);
                        let shutdown_rx = req_shutdown_rx.clone();
                        async move {
                            let response = handle_local_request(
                                request,
                                peer_id,
                                &endpoint,
                                &peer_addr_rw,
                                &local_guard,
                                &conn_holder,
                                &conn_snapshot,
                                shutdown_rx,
                            )
                            .await;
                            Ok::<_, Infallible>(response)
                        }
                    });

                    let conn_fut = hyper::server::conn::http1::Builder::new()
                        .timer(TokioTimer::new())
                        .header_read_timeout(LOCAL_HEADER_READ_TIMEOUT)
                        .max_buf_size(MAX_LOCAL_HEAD_BYTES)
                        .serve_connection(TokioIo::new(local_stream), service)
                        .with_upgrades();

                    tokio::select! {
                        _ = wait_shutdown(&mut conn_shutdown_rx) => {
                            debug!(%peer_id, "cancelled local loopback connection on shutdown");
                        }
                        res = conn_fut => {
                            if let Err(err) = res {
                                debug!(%peer_id, %err, "local loopback HTTP connection ended");
                            }
                        }
                    }
                });
            }
        });

        guard.insert(
            peer_id,
            PeerProxyEntry {
                local_addr,
                peer_addr: peer_addr_rw,
                conn_snapshot,
                shutdown_tx,
                task,
            },
        );
        Ok(local_addr)
    }

    /// Returns a live path snapshot without blocking behind any in-flight reconnect.
    pub async fn peer_path_snapshot(&self, peer_id: &EndpointId) -> Option<PeerPathSnapshot> {
        let snapshot_arc = {
            let guard = self.proxies.read().expect("proxies lock poisoned");
            guard.get(peer_id).map(|e| Arc::clone(&e.conn_snapshot))
        }?;
        let conn = {
            let guard = snapshot_arc.read().expect("conn_snapshot lock poisoned");
            guard.clone()
        }?;
        Some(inspect_connection_path(&conn))
    }

    /// Shuts down all local loopback proxies, cancels active connection tasks, and closes the endpoint.
    pub async fn shutdown(&self) {
        let entries: Vec<PeerProxyEntry> = {
            let mut guard = self.proxies.write().expect("proxies lock poisoned");
            guard.drain().map(|(_, entry)| entry).collect()
        };
        for entry in entries {
            let _ = entry.shutdown_tx.send(true);
            entry.task.abort();
        }
        self.endpoint.close().await;
    }

    pub async fn close(self) {
        self.shutdown().await;
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_local_request(
    mut request: Request<Incoming>,
    peer_id: EndpointId,
    endpoint: &Endpoint,
    peer_addr_rw: &RwLock<EndpointAddr>,
    local_guard: &LocalGuardToken,
    conn_holder: &Mutex<Option<Connection>>,
    conn_snapshot: &RwLock<Option<Connection>>,
    mut shutdown_rx: watch::Receiver<bool>,
) -> ProxyResponse {
    if let Err(err) = verify_and_strip_local_guard(request.headers_mut(), local_guard) {
        warn!(%peer_id, %err, "rejected unguarded local loopback request");
        return proxy_status(StatusCode::FORBIDDEN, true);
    }

    let is_upgrade = request.headers().contains_key(header::UPGRADE);
    let client_upgrade = if is_upgrade {
        Some(hyper::upgrade::on(&mut request))
    } else {
        None
    };

    let (mut parts, body) = request.into_parts();
    if !is_upgrade {
        remove_hop_headers(&mut parts.headers);
        parts
            .headers
            .insert(header::CONNECTION, HeaderValue::from_static("close"));
    }
    parts.headers.remove(header::EXPECT);
    if !parts.headers.contains_key(header::HOST) {
        parts
            .headers
            .insert(header::HOST, HeaderValue::from_static("127.0.0.1"));
    }
    parts.version = Version::HTTP_11;
    let upstream_req = Request::from_parts(parts, body);

    let (quic_conn, quic_send, quic_recv) =
        match open_bi_with_retry(endpoint, peer_addr_rw, conn_holder, conn_snapshot).await {
            Ok(triple) => triple,
            Err(err) => {
                warn!(%peer_id, %err, "failed opening QUIC stream to peer");
                return proxy_status(StatusCode::BAD_GATEWAY, true);
            }
        };

    let quic_duplex = tokio::io::join(quic_recv, quic_send);
    let (mut sender, upstream_conn) = match hyper::client::conn::http1::Builder::new()
        .handshake(TokioIo::new(quic_duplex))
        .await
    {
        Ok(pair) => pair,
        Err(err) => {
            if quic_conn.close_reason().is_some() {
                clear_connection_if_matching(&quic_conn, conn_holder, conn_snapshot).await;
            }
            warn!(%peer_id, %err, "HTTP/1.1 handshake over QUIC stream failed");
            return proxy_status(StatusCode::BAD_GATEWAY, true);
        }
    };

    let mut upstream_shutdown_rx = shutdown_rx.clone();
    tokio::spawn(async move {
        tokio::select! {
            _ = wait_shutdown(&mut upstream_shutdown_rx) => {}
            res = upstream_conn.with_upgrades() => {
                if let Err(err) = res {
                    debug!(%peer_id, %err, "remote QUIC HTTP stream closed");
                }
            }
        }
    });

    let mut response = match sender.send_request(upstream_req).await {
        Ok(resp) => resp,
        Err(err) => {
            if quic_conn.close_reason().is_some() {
                clear_connection_if_matching(&quic_conn, conn_holder, conn_snapshot).await;
            }
            warn!(%peer_id, %err, "forwarding request over QUIC stream failed");
            return proxy_status(StatusCode::BAD_GATEWAY, true);
        }
    };

    if response.status() == StatusCode::SWITCHING_PROTOCOLS {
        if let Some(client_upgrade) = client_upgrade {
            let upstream_upgrade = hyper::upgrade::on(&mut response);
            tokio::spawn(async move {
                let upgraded = tokio::select! {
                    _ = wait_shutdown(&mut shutdown_rx) => return,
                    res = async { tokio::try_join!(client_upgrade, upstream_upgrade) } => res,
                };
                match upgraded {
                    Ok((local_upgraded, remote_upgraded)) => {
                        let mut local_io = TokioIo::new(local_upgraded);
                        let mut remote_io = TokioIo::new(remote_upgraded);
                        tokio::select! {
                            _ = wait_shutdown(&mut shutdown_rx) => {}
                            res = copy_bidirectional(&mut local_io, &mut remote_io) => {
                                if let Err(err) = res {
                                    debug!(%peer_id, %err, "upgraded client stream ended");
                                }
                            }
                        }
                    }
                    Err(err) => {
                        debug!(%peer_id, %err, "client HTTP upgrade failed");
                    }
                }
            });
        }
        return response.map(BodyExt::boxed_unsync);
    }

    // Keep the local loopback TCP connection reusable while each QUIC BiStream closes cleanly.
    remove_hop_headers(response.headers_mut());
    response.map(BodyExt::boxed_unsync)
}

async fn wait_shutdown(rx: &mut watch::Receiver<bool>) {
    if *rx.borrow() {
        return;
    }
    while rx.changed().await.is_ok() {
        if *rx.borrow() {
            return;
        }
    }
}

fn proxy_status(status: StatusCode, close: bool) -> ProxyResponse {
    let mut response = Response::new(
        Full::new(Bytes::new())
            .map_err(|err| match err {})
            .boxed_unsync(),
    );
    *response.status_mut() = status;
    if close {
        response
            .headers_mut()
            .insert(header::CONNECTION, HeaderValue::from_static("close"));
    }
    response
}

async fn connect_peer(endpoint: &Endpoint, peer_addr: &EndpointAddr) -> Result<Connection> {
    let peer_id = peer_addr.id;
    timeout(
        PEER_CONNECT_TIMEOUT,
        endpoint.connect(peer_addr.clone(), ALPN_HTTP1),
    )
    .await
    .map_err(|_| anyhow::anyhow!("timed out connecting to peer {peer_id}"))?
    .with_context(|| format!("failed to connect to peer {peer_id}"))
}

async fn get_or_reconnect(
    endpoint: &Endpoint,
    peer_addr_rw: &RwLock<EndpointAddr>,
    holder: &Mutex<Option<Connection>>,
    snapshot: &RwLock<Option<Connection>>,
) -> Result<Connection> {
    let mut guard = holder.lock().await;
    if let Some(conn) = guard.as_ref()
        && conn.close_reason().is_none()
    {
        return Ok(conn.clone());
    }
    let peer_addr = peer_addr_rw
        .read()
        .expect("peer_addr lock poisoned")
        .clone();
    let fresh = connect_peer(endpoint, &peer_addr).await?;
    *guard = Some(fresh.clone());
    *snapshot.write().expect("conn_snapshot lock poisoned") = Some(fresh.clone());
    Ok(fresh)
}

async fn clear_connection_if_matching(
    failed_conn: &Connection,
    holder: &Mutex<Option<Connection>>,
    snapshot: &RwLock<Option<Connection>>,
) {
    let failed_id = failed_conn.stable_id();
    let mut guard = holder.lock().await;
    if guard
        .as_ref()
        .is_some_and(|existing| existing.stable_id() == failed_id)
    {
        *guard = None;
    }
    let mut snap_guard = snapshot.write().expect("conn_snapshot lock poisoned");
    if snap_guard
        .as_ref()
        .is_some_and(|existing| existing.stable_id() == failed_id)
    {
        *snap_guard = None;
    }
}

async fn open_bi_with_retry(
    endpoint: &Endpoint,
    peer_addr_rw: &RwLock<EndpointAddr>,
    holder: &Mutex<Option<Connection>>,
    snapshot: &RwLock<Option<Connection>>,
) -> Result<(Connection, SendStream, RecvStream)> {
    let conn = get_or_reconnect(endpoint, peer_addr_rw, holder, snapshot).await?;
    match conn.open_bi().await {
        Ok((send, recv)) => Ok((conn, send, recv)),
        Err(first_err) => {
            debug!(
                peer_id = %conn.remote_id(),
                err = %first_err,
                "open_bi failed on cached connection, reconnecting once"
            );
            clear_connection_if_matching(&conn, holder, snapshot).await;
            let fresh = get_or_reconnect(endpoint, peer_addr_rw, holder, snapshot).await?;
            let (send, recv) = fresh
                .open_bi()
                .await
                .with_context(|| format!("open_bi failed after reconnect to {}", fresh.remote_id()))?;
            Ok((fresh, send, recv))
        }
    }
}
