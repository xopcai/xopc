use std::{convert::Infallible, net::SocketAddr, sync::Arc, time::Duration};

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
    endpoint::{Connection, VarInt},
    protocol::{AcceptError, ProtocolHandler, Router},
};
use tokio::{
    io::{AsyncRead, AsyncWrite, copy_bidirectional},
    net::TcpStream,
    sync::Semaphore,
    time::timeout,
};
use tracing::{debug, info, warn};

use crate::{
    config::{LinkEndpointConfig, build_iroh_endpoint},
    gatekeeper::{ERR_CODE_UNAUTHORIZED, PeerAccessRole, PeerGatekeeper},
    pairing::{remove_hop_headers, serve_pairing_stream},
    protocol::{
        ALPN_HTTP1, ALPN_VOICE_MEDIA_V4, LOCAL_GUARD_HEADER, PEER_ID_HEADER, PeerPathSnapshot,
    },
    voice_media::{VoiceMediaHandler, VoiceMediaRegistry},
};

const MAX_GLOBAL_STREAMS: usize = 512;
const MAX_PAIRING_STREAMS: usize = 16;
const MAX_STREAMS_PER_CONNECTION: usize = 64;
/// Header-only read timeout for FullDevice HTTP streams. Response/request body streaming
/// (SSE, AI token streams, WebSocket upgrades, large media transfers) is intentionally unbounded.
const FULL_DEVICE_HEADER_READ_TIMEOUT: Duration = Duration::from_secs(15);
const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_FULL_DEVICE_HEAD_BYTES: usize = 64 * 1024;

type TunnelResponse = Response<UnsyncBoxBody<Bytes, hyper::Error>>;

#[derive(Debug, Clone)]
struct HttpTunnelHandler {
    gateway_target: SocketAddr,
    gatekeeper: Arc<PeerGatekeeper>,
    global_streams: Arc<Semaphore>,
    pairing_streams: Arc<Semaphore>,
}

impl ProtocolHandler for HttpTunnelHandler {
    async fn accept(&self, connection: Connection) -> std::result::Result<(), AcceptError> {
        let remote_id = connection.remote_id();
        let initial_role = self.gatekeeper.try_register_connection(connection.clone());
        if initial_role == PeerAccessRole::Denied {
            warn!(%remote_id, "rejecting unauthorized peer");
            connection.close(
                VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
                b"peer not authorized",
            );
            return Ok(());
        }

        info!(%remote_id, ?initial_role, "accepted xopc-link peer connection");
        let conn_streams = Arc::new(Semaphore::new(MAX_STREAMS_PER_CONNECTION));

        loop {
            let (mut quic_send, quic_recv) = match connection.accept_bi().await {
                Ok(pair) => pair,
                Err(err) => {
                    debug!(%remote_id, %err, "peer connection closed");
                    break;
                }
            };

            // Re-check role per stream so pairing approval upgrades immediately
            // and revocation/expiry closes the connection right away.
            let role = self.gatekeeper.role_for(&remote_id);
            if role == PeerAccessRole::Denied {
                let _ = quic_send
                    .write_all(
                        b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .await;
                let _ = quic_send.finish();
                connection.close(
                    VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
                    b"peer not authorized",
                );
                break;
            }

            let Ok(global_permit) = self.global_streams.clone().try_acquire_owned() else {
                warn!(%remote_id, "global stream limit reached, rejecting stream");
                let _ = quic_send
                    .write_all(
                        b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .await;
                let _ = quic_send.finish();
                continue;
            };
            let Ok(conn_permit) = conn_streams.clone().try_acquire_owned() else {
                warn!(%remote_id, "per-peer stream limit reached, rejecting stream");
                let _ = quic_send
                    .write_all(
                        b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .await;
                let _ = quic_send.finish();
                continue;
            };
            let pairing_permit = if role == PeerAccessRole::PairingOnly {
                match self.pairing_streams.clone().try_acquire_owned() {
                    Ok(p) => Some(p),
                    Err(_) => {
                        warn!(%remote_id, "pairing stream limit reached, rejecting stream");
                        let _ = quic_send
                            .write_all(
                                b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                            )
                            .await;
                        let _ = quic_send.finish();
                        continue;
                    }
                }
            } else {
                None
            };

            let target = self.gateway_target;
            let gatekeeper = Arc::clone(&self.gatekeeper);
            let conn_for_stream = connection.clone();
            tokio::spawn(async move {
                let _permits = (global_permit, conn_permit, pairing_permit);
                let quic_duplex = tokio::io::join(quic_recv, quic_send);
                if role == PeerAccessRole::PairingOnly {
                    if let Err(err) = serve_pairing_stream(
                        quic_duplex,
                        target,
                        remote_id,
                        conn_for_stream,
                        gatekeeper,
                    )
                    .await
                    {
                        debug!(%remote_id, %err, "pairing HTTP stream ended");
                    }
                    return;
                }

                if let Err(err) = serve_full_device_stream(
                    quic_duplex,
                    target,
                    remote_id,
                    conn_for_stream,
                    gatekeeper,
                )
                .await
                {
                    debug!(%remote_id, %err, "full-device HTTP stream ended");
                }
            });
        }

        self.gatekeeper.unregister_closed(&remote_id);
        Ok(())
    }
}

async fn serve_full_device_stream(
    stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
    gateway: SocketAddr,
    peer: EndpointId,
    connection: Connection,
    gatekeeper: Arc<PeerGatekeeper>,
) -> hyper::Result<()> {
    let service = service_fn(move |request| {
        let connection = connection.clone();
        let gatekeeper = Arc::clone(&gatekeeper);
        async move {
            let response =
                handle_full_device_request(request, gateway, peer, &connection, &gatekeeper).await;
            Ok::<_, Infallible>(response)
        }
    });
    hyper::server::conn::http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(FULL_DEVICE_HEADER_READ_TIMEOUT)
        .max_buf_size(MAX_FULL_DEVICE_HEAD_BYTES)
        .serve_connection(TokioIo::new(stream), service)
        .with_upgrades()
        .await
}

async fn handle_full_device_request(
    mut request: Request<Incoming>,
    gateway: SocketAddr,
    peer: EndpointId,
    connection: &Connection,
    gatekeeper: &PeerGatekeeper,
) -> TunnelResponse {
    if gatekeeper.role_for(&peer) != PeerAccessRole::FullDevice {
        connection.close(
            VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
            b"peer not authorized",
        );
        return status_response(StatusCode::FORBIDDEN, true);
    }

    let is_upgrade = request.headers().contains_key(header::UPGRADE);
    let server_upgrade = if is_upgrade {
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
    // Strip any client-supplied guard or peer ID headers and inject the verified peer EndpointId.
    parts.headers.remove(LOCAL_GUARD_HEADER);
    parts.headers.remove(PEER_ID_HEADER);
    parts.headers.remove(header::EXPECT);
    if !parts.headers.contains_key(header::HOST) {
        let fallback_host = HeaderValue::from_str(&gateway.to_string())
            .unwrap_or_else(|_| HeaderValue::from_static("127.0.0.1"));
        parts.headers.insert(header::HOST, fallback_host);
    }
    if let Ok(peer_val) = HeaderValue::from_str(&peer.to_string()) {
        parts.headers.insert(PEER_ID_HEADER, peer_val);
    }
    parts.version = Version::HTTP_11;

    let upstream_req = Request::from_parts(parts, body);

    let upstream = match timeout(UPSTREAM_CONNECT_TIMEOUT, TcpStream::connect(gateway)).await {
        Ok(Ok(stream)) => stream,
        Ok(Err(err)) => {
            warn!(%peer, %gateway, %err, "failed to connect to local Gateway");
            return status_response(StatusCode::BAD_GATEWAY, true);
        }
        Err(_) => {
            warn!(%peer, %gateway, "timed out connecting to local Gateway");
            return status_response(StatusCode::BAD_GATEWAY, true);
        }
    };
    let _ = upstream.set_nodelay(true);

    let (mut sender, upstream_conn) =
        match hyper::client::conn::http1::Builder::new()
            .handshake(TokioIo::new(upstream))
            .await
        {
            Ok(pair) => pair,
            Err(err) => {
                warn!(%peer, %gateway, %err, "failed HTTP/1.1 handshake with local Gateway");
                return status_response(StatusCode::BAD_GATEWAY, true);
            }
        };

    tokio::spawn(async move {
        if let Err(err) = upstream_conn.with_upgrades().await {
            debug!(%peer, %err, "upstream Gateway HTTP connection closed");
        }
    });

    let mut response = match sender.send_request(upstream_req).await {
        Ok(resp) => resp,
        Err(err) => {
            warn!(%peer, %gateway, %err, "failed forwarding request to local Gateway");
            return status_response(StatusCode::BAD_GATEWAY, true);
        }
    };

    if response.status() == StatusCode::SWITCHING_PROTOCOLS {
        if let Some(server_upgrade) = server_upgrade {
            let upstream_upgrade = hyper::upgrade::on(&mut response);
            tokio::spawn(async move {
                match tokio::try_join!(server_upgrade, upstream_upgrade) {
                    Ok((client_upgraded, upstream_upgraded)) => {
                        let mut client_io = TokioIo::new(client_upgraded);
                        let mut upstream_io = TokioIo::new(upstream_upgraded);
                        if let Err(err) =
                            copy_bidirectional(&mut client_io, &mut upstream_io).await
                        {
                            debug!(%peer, %err, "upgraded full-device stream ended");
                        }
                    }
                    Err(err) => {
                        debug!(%peer, %err, "full-device HTTP upgrade failed");
                    }
                }
            });
        }
        return response.map(BodyExt::boxed_unsync);
    }

    remove_hop_headers(response.headers_mut());
    if gatekeeper.role_for(&peer) != PeerAccessRole::FullDevice {
        response
            .headers_mut()
            .insert(header::CONNECTION, HeaderValue::from_static("close"));
    }
    response.map(BodyExt::boxed_unsync)
}

fn status_response(status: StatusCode, close: bool) -> TunnelResponse {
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

/// Desktop-side xopc-link server exposing a loopback Gateway over Iroh QUIC
/// plus `ALPN_VOICE_MEDIA_V4` QUIC Datagram media channels.
pub struct XopcLinkServer {
    endpoint: Endpoint,
    router: Router,
    gatekeeper: Arc<PeerGatekeeper>,
    voice_registry: Arc<VoiceMediaRegistry>,
}

impl XopcLinkServer {
    pub async fn start(cfg: LinkEndpointConfig, gateway_target: SocketAddr) -> Result<Self> {
        Self::start_with_allowed_peers(cfg, gateway_target, std::iter::empty()).await
    }

    pub async fn start_with_allowed_peers<I: IntoIterator<Item = EndpointId>>(
        mut cfg: LinkEndpointConfig,
        gateway_target: SocketAddr,
        allowed_peers: I,
    ) -> Result<Self> {
        if !cfg.alpns.iter().any(|a| a.as_slice() == ALPN_HTTP1) {
            cfg.alpns.push(ALPN_HTTP1.to_vec());
        }
        if !cfg.alpns.iter().any(|a| a.as_slice() == ALPN_VOICE_MEDIA_V4) {
            cfg.alpns.push(ALPN_VOICE_MEDIA_V4.to_vec());
        }
        let gatekeeper = Arc::new(PeerGatekeeper::with_allowed_peers(allowed_peers));
        let voice_registry = Arc::new(VoiceMediaRegistry::new());
        let endpoint = build_iroh_endpoint(&cfg).await?;
        let handler = HttpTunnelHandler {
            gateway_target,
            gatekeeper: Arc::clone(&gatekeeper),
            global_streams: Arc::new(Semaphore::new(MAX_GLOBAL_STREAMS)),
            pairing_streams: Arc::new(Semaphore::new(MAX_PAIRING_STREAMS)),
        };
        let voice_handler = VoiceMediaHandler {
            gatekeeper: Arc::clone(&gatekeeper),
            registry: Arc::clone(&voice_registry),
        };
        let router = Router::builder(endpoint.clone())
            .accept(ALPN_HTTP1, handler)
            .accept(ALPN_VOICE_MEDIA_V4, voice_handler)
            .spawn();

        Ok(Self {
            endpoint,
            router,
            gatekeeper,
            voice_registry,
        })
    }

    pub fn voice_registry(&self) -> &Arc<VoiceMediaRegistry> {
        &self.voice_registry
    }

    pub fn endpoint_id(&self) -> EndpointId {
        self.endpoint.id()
    }

    pub fn endpoint_addr(&self) -> EndpointAddr {
        self.endpoint.addr()
    }

    pub fn endpoint(&self) -> &Endpoint {
        &self.endpoint
    }

    pub async fn wait_online(&self) {
        self.endpoint.online().await;
    }

    pub fn gatekeeper(&self) -> &Arc<PeerGatekeeper> {
        &self.gatekeeper
    }

    pub fn allow_peer(&self, peer: EndpointId) {
        self.gatekeeper.allow_peer(peer);
    }

    pub fn revoke_peer(&self, peer: &EndpointId) -> usize {
        self.gatekeeper.revoke_peer(peer)
    }

    pub fn open_pairing_window(&self, ttl: Duration) {
        self.gatekeeper.open_pairing_window(ttl);
    }

    pub fn close_pairing_window(&self) {
        self.gatekeeper.close_pairing_window();
    }

    pub fn active_peers(&self) -> Vec<PeerPathSnapshot> {
        self.gatekeeper.active_peer_snapshots()
    }

    pub async fn network_change(&self) {
        self.endpoint.network_change().await;
    }

    pub async fn shutdown(self) -> Result<()> {
        self.router
            .shutdown()
            .await
            .context("error shutting down Iroh router")?;
        Ok(())
    }
}
