use std::{net::SocketAddr, sync::Arc, time::Duration};

use anyhow::{Context, Result};
use iroh::{
    Endpoint, EndpointAddr, EndpointId,
    endpoint::{Connection, VarInt},
    protocol::{AcceptError, ProtocolHandler, Router},
};
use tokio::{
    io::{AsyncWriteExt, copy_bidirectional},
    net::TcpStream,
};
use tracing::{debug, info, warn};

use crate::{
    config::{LinkEndpointConfig, build_iroh_endpoint},
    gatekeeper::{
        ERR_CODE_UNAUTHORIZED, PeerAccessRole, PeerGatekeeper, is_pairing_request_line_allowed,
    },
    guard::peek_http_request_head,
    protocol::{ALPN_HTTP1, PeerPathSnapshot},
};

const MAX_PAIRING_HEAD_BYTES: usize = 8 * 1024;

#[derive(Debug, Clone)]
struct HttpTunnelHandler {
    gateway_target: SocketAddr,
    gatekeeper: Arc<PeerGatekeeper>,
}

impl ProtocolHandler for HttpTunnelHandler {
    async fn accept(&self, connection: Connection) -> std::result::Result<(), AcceptError> {
        let remote_id = connection.remote_id();
        let initial_role = self.gatekeeper.role_for(&remote_id);
        if initial_role == PeerAccessRole::Denied {
            warn!(%remote_id, "rejecting unauthorized peer");
            connection.close(
                VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
                b"peer not authorized",
            );
            return Ok(());
        }

        self.gatekeeper.register_connection(connection.clone());
        info!(%remote_id, ?initial_role, "accepted xopc-link peer connection");

        loop {
            let (mut quic_send, mut quic_recv) = match connection.accept_bi().await {
                Ok(pair) => pair,
                Err(err) => {
                    debug!(%remote_id, %err, "peer connection closed");
                    break;
                }
            };

            let target = self.gateway_target;
            let gatekeeper = Arc::clone(&self.gatekeeper);
            tokio::spawn(async move {
                // Re-check role per stream so pairing approval upgrades immediately
                // and revocation takes effect even on in-flight sessions.
                let role = gatekeeper.role_for(&remote_id);
                if role == PeerAccessRole::Denied {
                    let _ = quic_send.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                    let _ = quic_send.finish();
                    return;
                }

                let prefetched = if role == PeerAccessRole::PairingOnly {
                    match peek_http_request_head(&mut quic_recv, MAX_PAIRING_HEAD_BYTES).await {
                        Ok((request_line, bytes)) => {
                            if !is_pairing_request_line_allowed(&request_line) {
                                warn!(%remote_id, %request_line, "blocked non-pairing path for unapproved peer");
                                let _ = quic_send
                                    .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                                    .await;
                                let _ = quic_send.finish();
                                return;
                            }
                            Some(bytes)
                        }
                        Err(err) => {
                            debug!(%remote_id, %err, "invalid pairing stream head");
                            return;
                        }
                    }
                } else {
                    None
                };

                let mut upstream = match TcpStream::connect(target).await {
                    Ok(stream) => stream,
                    Err(err) => {
                        warn!(%remote_id, %target, %err, "failed to connect to local Gateway");
                        let _ = quic_send
                            .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                            .await;
                        let _ = quic_send.finish();
                        return;
                    }
                };
                let _ = upstream.set_nodelay(true);

                if let Some(bytes) = prefetched
                    && let Err(err) = upstream.write_all(&bytes).await
                {
                    debug!(%remote_id, %err, "failed writing prefetched pairing head");
                    return;
                }

                let mut quic_duplex = tokio::io::join(quic_recv, quic_send);
                if let Err(err) = copy_bidirectional(&mut quic_duplex, &mut upstream).await {
                    debug!(%remote_id, %err, "stream relay ended");
                }
            });
        }

        self.gatekeeper.unregister_closed(&remote_id);
        Ok(())
    }
}

/// Desktop-side xopc-link server exposing a loopback Gateway over Iroh QUIC.
pub struct XopcLinkServer {
    endpoint: Endpoint,
    router: Router,
    gatekeeper: Arc<PeerGatekeeper>,
}

impl XopcLinkServer {
    pub async fn start(mut cfg: LinkEndpointConfig, gateway_target: SocketAddr) -> Result<Self> {
        if !cfg.alpns.iter().any(|a| a.as_slice() == ALPN_HTTP1) {
            cfg.alpns.push(ALPN_HTTP1.to_vec());
        }
        let endpoint = build_iroh_endpoint(&cfg).await?;
        let gatekeeper = Arc::new(PeerGatekeeper::new());
        let handler = HttpTunnelHandler {
            gateway_target,
            gatekeeper: Arc::clone(&gatekeeper),
        };
        let router = Router::builder(endpoint.clone())
            .accept(ALPN_HTTP1, handler)
            .spawn();

        Ok(Self {
            endpoint,
            router,
            gatekeeper,
        })
    }

    pub fn endpoint_id(&self) -> EndpointId {
        self.endpoint.id()
    }

    pub fn endpoint_addr(&self) -> EndpointAddr {
        self.endpoint.addr()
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
