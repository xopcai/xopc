use std::{
    collections::HashMap,
    convert::Infallible,
    error::Error as StdError,
    io::ErrorKind,
    net::SocketAddr,
    sync::{
        Arc, RwLock,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use anyhow::{Context, Result};
use http_body_util::{BodyExt, Full, combinators::UnsyncBoxBody};
use hyper::{
    HeaderMap, Method, Request, Response, StatusCode, Uri, Version,
    body::{Body, Bytes, Incoming},
    header::{self, HeaderValue},
    http::request::Parts,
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
    sync::{Semaphore, watch},
    task::JoinHandle,
    time::timeout,
};
use tracing::{debug, info, warn};

use crate::{
    config::{LinkEndpointConfig, build_iroh_endpoint},
    guard::{LocalGuardToken, verify_and_strip_local_guard},
    pairing::remove_hop_headers,
    protocol::{PeerPathSnapshot, inspect_connection_path},
};

mod connection;

use connection::{PEER_CONNECT_TIMEOUT, PeerConnection};

const MAX_LOCAL_CONNECTIONS: usize = 256;
const ACCEPT_ERROR_BACKOFF: Duration = Duration::from_millis(50);
/// Header-only read timeout on the local loopback proxy. Body streaming (SSE, AI streaming,
/// WebSocket upgrades, large media transfers) is intentionally unbounded.
const LOCAL_HEADER_READ_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_LOCAL_HEAD_BYTES: usize = 64 * 1024;

type ProxyResponse = Response<UnsyncBoxBody<Bytes, hyper::Error>>;

struct PeerProxyEntry {
    local_addr: SocketAddr,
    connection: Arc<PeerConnection>,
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
    closing: AtomicBool,
}

impl XopcLinkClient {
    pub async fn start(cfg: LinkEndpointConfig) -> Result<Self> {
        let endpoint = build_iroh_endpoint(&cfg).await?;
        Ok(Self {
            endpoint,
            local_guard: LocalGuardToken::generate(),
            proxies: RwLock::new(HashMap::new()),
            closing: AtomicBool::new(false),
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
        let guard = self.proxies.read().expect("proxies lock poisoned");
        for proxy in guard.values() {
            proxy.connection.network_changed();
        }
    }

    /// Resolves the proxy and waits for its initial transport connection.
    pub async fn ensure_peer_proxy(&self, peer_addr: EndpointAddr) -> Result<SocketAddr> {
        let (addr, peer) = self.peer_proxy(peer_addr).await?;
        peer.get().await?;
        Ok(addr)
    }

    /// Starts a guarded loopback listener and warms the peer connection in the background.
    /// A bound loopback port does not indicate that the remote Gateway is reachable.
    pub async fn prepare_peer_proxy(&self, peer_addr: EndpointAddr) -> Result<SocketAddr> {
        let (addr, peer) = self.peer_proxy(peer_addr).await?;
        peer.prewarm();
        Ok(addr)
    }

    /// Opens a dedicated Voice Protocol v4 QUIC Datagram (+ BiStream fallback) media channel
    /// directly to an authorized desktop peer on `ALPN_VOICE_MEDIA_V4`.
    pub async fn open_voice_media(
        &self,
        peer_addr: EndpointAddr,
        session_id: String,
        media_token: String,
    ) -> Result<crate::voice_media::VoiceClientMediaChannel> {
        crate::voice_media::VoiceClientMediaChannel::connect(
            &self.endpoint,
            peer_addr,
            session_id,
            media_token,
        )
        .await
    }

    async fn peer_proxy(
        &self,
        peer_addr: EndpointAddr,
    ) -> Result<(SocketAddr, Arc<PeerConnection>)> {
        let peer_id = peer_addr.id;
        {
            let guard = self.proxies.read().expect("proxies lock poisoned");
            anyhow::ensure!(
                !self.closing.load(Ordering::Acquire),
                "xopc-link endpoint closed"
            );
            if let Some(existing) = guard.get(&peer_id) {
                existing.connection.update_address(peer_addr);
                return Ok((existing.local_addr, existing.connection.clone()));
            }
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .context("failed to bind local loopback proxy")?;
        let local_addr = listener.local_addr()?;

        let mut guard = self.proxies.write().expect("proxies lock poisoned");
        anyhow::ensure!(
            !self.closing.load(Ordering::Acquire),
            "xopc-link endpoint closed"
        );
        if let Some(existing) = guard.get(&peer_id) {
            existing.connection.update_address(peer_addr);
            return Ok((existing.local_addr, existing.connection.clone()));
        }
        let peer = PeerConnection::new(self.endpoint.clone(), peer_addr);
        let listener_peer = peer.clone();
        let conn_limiter = Arc::new(Semaphore::new(MAX_LOCAL_CONNECTIONS));
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let local_guard = self.local_guard.clone();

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

                let peer = listener_peer.clone();
                let local_guard = local_guard.clone();
                let mut conn_shutdown_rx = shutdown_rx.clone();

                tokio::spawn(async move {
                    let _permit = permit;
                    let req_shutdown_rx = conn_shutdown_rx.clone();
                    let service = service_fn(move |request| {
                        let peer = peer.clone();
                        let local_guard = local_guard.clone();
                        let shutdown_rx = req_shutdown_rx.clone();
                        async move {
                            let response = handle_local_request(
                                request,
                                peer_id,
                                &peer,
                                &local_guard,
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
                connection: peer.clone(),
                shutdown_tx,
                task,
            },
        );
        Ok((local_addr, peer))
    }

    /// Returns a live path snapshot without blocking behind any in-flight reconnect.
    pub async fn peer_path_snapshot(&self, peer_id: &EndpointId) -> Option<PeerPathSnapshot> {
        let guard = self.proxies.read().expect("proxies lock poisoned");
        let conn = guard.get(peer_id)?.connection.active()?;
        Some(inspect_connection_path(&conn))
    }

    /// Shuts down all local loopback proxies, cancels active connection tasks, and closes the endpoint.
    pub async fn shutdown(&self) {
        self.closing.store(true, Ordering::Release);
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

#[derive(Clone)]
struct ReplayableRequestHead {
    method: Method,
    uri: Uri,
    version: Version,
    headers: HeaderMap,
}

impl ReplayableRequestHead {
    fn from_parts(parts: &Parts) -> Self {
        Self {
            method: parts.method.clone(),
            uri: parts.uri.clone(),
            version: parts.version,
            headers: parts.headers.clone(),
        }
    }

    fn into_empty_request(self) -> Request<Full<Bytes>> {
        let mut req = Request::new(Full::new(Bytes::new()));
        *req.method_mut() = self.method;
        *req.uri_mut() = self.uri;
        *req.version_mut() = self.version;
        *req.headers_mut() = self.headers;
        req
    }
}

enum ForwardError {
    Handshake(hyper::Error),
    Send(hyper::Error),
}

impl ForwardError {
    fn hyper_error(&self) -> &hyper::Error {
        match self {
            Self::Handshake(err) | Self::Send(err) => err,
        }
    }

    fn stage(&self) -> &'static str {
        match self {
            Self::Handshake(_) => "HTTP/1.1 handshake over QUIC stream",
            Self::Send(_) => "forwarding request over QUIC stream",
        }
    }
}

fn is_idempotent_empty_head(method: &Method, headers: &HeaderMap, body_is_empty: bool) -> bool {
    if !matches!(*method, Method::GET | Method::HEAD) {
        return false;
    }
    if headers.contains_key(header::TRANSFER_ENCODING) {
        return false;
    }
    if let Some(cl) = headers.get(header::CONTENT_LENGTH) {
        let is_zero = cl.to_str().ok().is_some_and(|s| s.trim() == "0");
        if !is_zero {
            return false;
        }
    }
    body_is_empty
}

fn is_retryable_hyper_error(err: &hyper::Error) -> bool {
    if err.is_closed() || err.is_incomplete_message() || err.is_canceled() {
        return true;
    }
    let mut source = StdError::source(err);
    while let Some(cause) = source {
        if let Some(io_err) = cause.downcast_ref::<std::io::Error>()
            && matches!(
                io_err.kind(),
                ErrorKind::ConnectionReset
                    | ErrorKind::UnexpectedEof
                    | ErrorKind::BrokenPipe
                    | ErrorKind::ConnectionAborted
                    | ErrorKind::NotConnected
            )
        {
            return true;
        }
        source = cause.source();
    }
    false
}

fn is_retryable_connection_error(err: &hyper::Error, quic_conn: &Connection) -> bool {
    quic_conn.close_reason().is_some() || is_retryable_hyper_error(err)
}

async fn forward_over_quic_stream<B>(
    peer_id: EndpointId,
    quic_send: SendStream,
    quic_recv: RecvStream,
    request: Request<B>,
    mut shutdown_rx: watch::Receiver<bool>,
) -> std::result::Result<Response<Incoming>, ForwardError>
where
    B: Body<Data = Bytes> + Send + 'static,
    B::Error: Into<Box<dyn StdError + Send + Sync>>,
{
    let quic_duplex = tokio::io::join(quic_recv, quic_send);
    let (mut sender, upstream_conn) = hyper::client::conn::http1::Builder::new()
        .handshake(TokioIo::new(quic_duplex))
        .await
        .map_err(ForwardError::Handshake)?;

    tokio::spawn(async move {
        tokio::select! {
            _ = wait_shutdown(&mut shutdown_rx) => {}
            res = upstream_conn.with_upgrades() => {
                if let Err(err) = res {
                    debug!(%peer_id, %err, "remote QUIC HTTP stream closed");
                }
            }
        }
    });

    sender
        .send_request(request)
        .await
        .map_err(ForwardError::Send)
}

async fn handle_local_request(
    mut request: Request<Incoming>,
    peer_id: EndpointId,
    peer: &Arc<PeerConnection>,
    local_guard: &LocalGuardToken,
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
    let can_replay = !is_upgrade
        && is_idempotent_empty_head(&parts.method, &parts.headers, body.is_end_stream());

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

    let (quic_conn, quic_send, quic_recv, used_cached_conn) = match open_bi_with_retry(peer).await {
        Ok(quad) => quad,
        Err(err) => {
            warn!(%peer_id, %err, "failed opening QUIC stream to peer");
            return proxy_status(StatusCode::BAD_GATEWAY, true);
        }
    };

    let mut response = if can_replay {
        drop(body);
        let replay_head = ReplayableRequestHead::from_parts(&parts);
        let first = forward_over_quic_stream(
            peer_id,
            quic_send,
            quic_recv,
            replay_head.clone().into_empty_request(),
            shutdown_rx.clone(),
        );
        tokio::pin!(first);
        // Only a public health read can trigger a speculative repair. Slow business
        // requests and upgraded streams keep their own deadlines.
        let check_path = used_cached_conn
            && replay_head.method == Method::GET
            && replay_head.uri.path() == "/api/health";
        let response = tokio::select! {
            biased;
            result = &mut first => Some(result),
            changed = peer.check_stalled_path(&quic_conn), if check_path => match changed {
                Ok(false) => Some(first.await),
                Ok(true) => None,
                Err(err) => {
                    warn!(%peer_id, %err, "failed to recover stalled health request");
                    return proxy_status(StatusCode::BAD_GATEWAY, true);
                }
            },
        };
        match response {
            Some(Ok(resp)) => resp,
            Some(Err(err))
                if !used_cached_conn
                    || !is_retryable_connection_error(err.hyper_error(), &quic_conn) =>
            {
                if is_retryable_connection_error(err.hyper_error(), &quic_conn) {
                    peer.invalidate(&quic_conn);
                }
                warn!(%peer_id, err = %err.hyper_error(), "{} failed", err.stage());
                return proxy_status(StatusCode::BAD_GATEWAY, true);
            }
            Some(Err(_)) | None => {
                debug!(%peer_id, method = %replay_head.method, "retrying read on replacement QUIC connection");
                peer.invalidate(&quic_conn);
                let (fresh_conn, fresh_send, fresh_recv) = match open_bi_after_clear(peer).await {
                    Ok(triple) => triple,
                    Err(err) => {
                        warn!(%peer_id, %err, "failed reconnecting QUIC stream for idempotent replay");
                        return proxy_status(StatusCode::BAD_GATEWAY, true);
                    }
                };
                match forward_over_quic_stream(
                    peer_id,
                    fresh_send,
                    fresh_recv,
                    replay_head.into_empty_request(),
                    shutdown_rx.clone(),
                )
                .await
                {
                    Ok(resp) => resp,
                    Err(err) => {
                        if is_retryable_connection_error(err.hyper_error(), &fresh_conn) {
                            peer.invalidate(&fresh_conn);
                        }
                        warn!(%peer_id, err = %err.hyper_error(), "{} failed after replay", err.stage());
                        return proxy_status(StatusCode::BAD_GATEWAY, true);
                    }
                }
            }
        }
    } else {
        let upstream_req = Request::from_parts(parts, body);
        match forward_over_quic_stream(
            peer_id,
            quic_send,
            quic_recv,
            upstream_req,
            shutdown_rx.clone(),
        )
        .await
        {
            Ok(resp) => resp,
            Err(err) => {
                if is_retryable_connection_error(err.hyper_error(), &quic_conn) {
                    peer.invalidate(&quic_conn);
                }
                warn!(%peer_id, err = %err.hyper_error(), "{} failed", err.stage());
                return proxy_status(StatusCode::BAD_GATEWAY, true);
            }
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

async fn open_bi_bounded(conn: &Connection) -> Result<(SendStream, RecvStream)> {
    timeout(PEER_CONNECT_TIMEOUT, conn.open_bi())
        .await
        .map_err(|_| anyhow::anyhow!("timed out opening QUIC stream to {}", conn.remote_id()))?
        .with_context(|| format!("open_bi failed for {}", conn.remote_id()))
}

async fn open_bi_after_clear(
    peer: &Arc<PeerConnection>,
) -> Result<(Connection, SendStream, RecvStream)> {
    let (fresh, _) = peer.get().await?;
    let (send, recv) = open_bi_bounded(&fresh)
        .await
        .with_context(|| format!("open_bi failed after reconnect to {}", fresh.remote_id()))?;
    Ok((fresh, send, recv))
}

async fn open_bi_with_retry(
    peer: &Arc<PeerConnection>,
) -> Result<(Connection, SendStream, RecvStream, bool)> {
    let (conn, from_cache) = peer.get().await?;
    match open_bi_bounded(&conn).await {
        Ok((send, recv)) => Ok((conn, send, recv, from_cache)),
        Err(first_err) if from_cache => {
            debug!(
                peer_id = %conn.remote_id(),
                err = %first_err,
                "open_bi failed on cached connection, reconnecting once"
            );
            peer.invalidate(&conn);
            let (fresh, send, recv) = open_bi_after_clear(peer).await?;
            Ok((fresh, send, recv, false))
        }
        Err(err) => Err(err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idempotent_empty_head_allows_only_empty_get_and_head() {
        let empty_headers = HeaderMap::new();
        assert!(is_idempotent_empty_head(&Method::GET, &empty_headers, true));
        assert!(is_idempotent_empty_head(
            &Method::HEAD,
            &empty_headers,
            true
        ));
        assert!(!is_idempotent_empty_head(
            &Method::GET,
            &empty_headers,
            false
        ));
        assert!(!is_idempotent_empty_head(
            &Method::POST,
            &empty_headers,
            true
        ));
        assert!(!is_idempotent_empty_head(
            &Method::PUT,
            &empty_headers,
            true
        ));
        assert!(!is_idempotent_empty_head(
            &Method::PATCH,
            &empty_headers,
            true
        ));
        assert!(!is_idempotent_empty_head(
            &Method::DELETE,
            &empty_headers,
            true
        ));

        let mut zero_cl = HeaderMap::new();
        zero_cl.insert(header::CONTENT_LENGTH, HeaderValue::from_static("0"));
        assert!(is_idempotent_empty_head(&Method::GET, &zero_cl, true));

        let mut non_zero_cl = HeaderMap::new();
        non_zero_cl.insert(header::CONTENT_LENGTH, HeaderValue::from_static("4"));
        assert!(!is_idempotent_empty_head(&Method::GET, &non_zero_cl, true));

        let mut chunked = HeaderMap::new();
        chunked.insert(
            header::TRANSFER_ENCODING,
            HeaderValue::from_static("chunked"),
        );
        assert!(!is_idempotent_empty_head(&Method::GET, &chunked, true));
    }
}
