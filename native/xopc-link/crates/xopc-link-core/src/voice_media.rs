use std::{
    collections::HashMap,
    sync::{
        Arc, RwLock,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};

use anyhow::{Context, Result, bail};
use iroh::{
    Endpoint, EndpointAddr, EndpointId,
    endpoint::{Connection, RecvStream, SendDatagramError, SendStream, VarInt},
    protocol::{AcceptError, ProtocolHandler},
};
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use tokio::{
    sync::{mpsc, watch},
    time::timeout,
};
use tracing::{debug, info, warn};
use xopc_voice_media::XOP4_MAX_FRAME_BYTES;

use crate::{
    gatekeeper::{ERR_CODE_UNAUTHORIZED, PeerAccessRole, PeerGatekeeper},
    protocol::{ALPN_VOICE_MEDIA_V4, PeerPathSnapshot, inspect_connection_path},
};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_HANDSHAKE_BYTES: usize = 1_024;
const SESSION_TAG_BYTES: usize = 4;
const MIN_VOICE_DATAGRAM_BYTES: usize = 256;
const MEDIA_CHANNEL_CAPACITY: usize = 128;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoiceMediaHandshakeRequest {
    session_id: String,
    media_token: String,
    #[serde(default)]
    max_datagram_bytes: u32,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoiceMediaHandshakeResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_tag: Option<u32>,
    #[serde(default)]
    datagram_supported: bool,
    #[serde(default)]
    max_datagram_bytes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

struct RegisteredSession {
    session_tag: u32,
    media_token: Vec<u8>,
    uplink_tx: mpsc::Sender<Vec<u8>>,
    downlink_rx: Arc<tokio::sync::Mutex<Option<mpsc::Receiver<Vec<u8>>>>>,
    shutdown_tx: watch::Sender<bool>,
}

/// Server-side handles returned to the Gateway bridge when registering a voice media session.
pub struct VoiceSessionRegistration {
    pub session_id: String,
    pub session_tag: u32,
    pub uplink_rx: mpsc::Receiver<Vec<u8>>,
    pub downlink_tx: mpsc::Sender<Vec<u8>>,
}

/// Thread-safe registry mapping active Voice v4 session IDs to their QUIC media bridge channels.
#[derive(Default)]
pub struct VoiceMediaRegistry {
    next_tag: AtomicU32,
    sessions: RwLock<HashMap<String, Arc<RegisteredSession>>>,
}

impl std::fmt::Debug for VoiceMediaRegistry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let count = self.sessions.read().map(|m| m.len()).unwrap_or(0);
        f.debug_struct("VoiceMediaRegistry")
            .field("active_sessions", &count)
            .finish()
    }
}

impl VoiceMediaRegistry {
    pub fn new() -> Self {
        Self {
            next_tag: AtomicU32::new(1),
            sessions: RwLock::new(HashMap::new()),
        }
    }

    pub fn register_session(
        &self,
        session_id: String,
        media_token: String,
    ) -> Result<VoiceSessionRegistration> {
        if session_id.is_empty() || media_token.len() < 16 {
            bail!("invalid voice media session registration");
        }
        let session_tag = loop {
            let candidate = self.next_tag.fetch_add(1, Ordering::Relaxed);
            if candidate != 0 {
                break candidate;
            }
        };
        let (uplink_tx, uplink_rx) = mpsc::channel(MEDIA_CHANNEL_CAPACITY);
        let (downlink_tx, downlink_rx) = mpsc::channel(MEDIA_CHANNEL_CAPACITY);
        let (shutdown_tx, _) = watch::channel(false);

        let entry = Arc::new(RegisteredSession {
            session_tag,
            media_token: media_token.into_bytes(),
            uplink_tx,
            downlink_rx: Arc::new(tokio::sync::Mutex::new(Some(downlink_rx))),
            shutdown_tx,
        });
        let mut guard = self
            .sessions
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(prev) = guard.insert(session_id.clone(), entry) {
            let _ = prev.shutdown_tx.send(true);
        }
        Ok(VoiceSessionRegistration {
            session_id,
            session_tag,
            uplink_rx,
            downlink_tx,
        })
    }

    pub fn unregister_session(&self, session_id: &str) -> bool {
        let mut guard = self
            .sessions
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(removed) = guard.remove(session_id) {
            let _ = removed.shutdown_tx.send(true);
            true
        } else {
            false
        }
    }

    fn authenticate(&self, session_id: &str, media_token: &str) -> Option<Arc<RegisteredSession>> {
        let guard = self
            .sessions
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let entry = guard.get(session_id)?;
        let provided = media_token.as_bytes();
        if provided.len() == entry.media_token.len()
            && bool::from(provided.ct_eq(&entry.media_token))
        {
            Some(Arc::clone(entry))
        } else {
            None
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct VoiceMediaHandler {
    pub(crate) gatekeeper: Arc<PeerGatekeeper>,
    pub(crate) registry: Arc<VoiceMediaRegistry>,
}

struct ConnectionCleanupGuard {
    gatekeeper: Arc<PeerGatekeeper>,
    remote_id: EndpointId,
    connection: Connection,
}

impl Drop for ConnectionCleanupGuard {
    fn drop(&mut self) {
        if self.connection.close_reason().is_none() {
            self.connection
                .close(VarInt::from_u32(0), b"voice media closed");
        }
        self.gatekeeper.unregister_closed(&self.remote_id);
    }
}

async fn finish_and_reject(
    send: &mut SendStream,
    connection: &Connection,
    code: u32,
    reason: &'static [u8],
) {
    let _ = send.finish();
    let _ = timeout(Duration::from_millis(50), connection.closed()).await;
    connection.close(VarInt::from_u32(code), reason);
}

impl ProtocolHandler for VoiceMediaHandler {
    async fn accept(&self, connection: Connection) -> std::result::Result<(), AcceptError> {
        let remote_id = connection.remote_id();
        // Check role_for before registering so PairingOnly or Denied peers are never added
        // to active_connections.
        let initial_role = self.gatekeeper.role_for(&remote_id);
        if initial_role != PeerAccessRole::FullDevice {
            warn!(%remote_id, role = ?initial_role, "rejecting unauthorized peer on voice media ALPN");
            connection.close(
                VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
                b"full device authorization required for voice media",
            );
            return Ok(());
        }

        let role = self.gatekeeper.try_register_connection(connection.clone());
        let _conn_guard = ConnectionCleanupGuard {
            gatekeeper: Arc::clone(&self.gatekeeper),
            remote_id,
            connection: connection.clone(),
        };
        // Re-verify atomic registration role in case peer was revoked concurrently.
        if role != PeerAccessRole::FullDevice {
            warn!(%remote_id, ?role, "rejecting unauthorized peer on voice media ALPN");
            connection.close(
                VarInt::from_u32(ERR_CODE_UNAUTHORIZED),
                b"full device authorization required for voice media",
            );
            return Ok(());
        }

        let (mut send, mut recv) = match timeout(HANDSHAKE_TIMEOUT, connection.accept_bi()).await {
            Ok(Ok(pair)) => pair,
            Ok(Err(err)) => {
                debug!(%remote_id, %err, "voice media handshake stream closed");
                return Ok(());
            }
            Err(_) => {
                warn!(%remote_id, "voice media handshake timed out");
                return Ok(());
            }
        };

        let req = match timeout(
            HANDSHAKE_TIMEOUT,
            read_framed_json::<VoiceMediaHandshakeRequest>(&mut recv, MAX_HANDSHAKE_BYTES),
        )
        .await
        {
            Ok(Ok(req)) => req,
            Ok(Err(err)) => {
                warn!(%remote_id, %err, "invalid voice media handshake payload");
                let _ = write_framed_json(
                    &mut send,
                    &VoiceMediaHandshakeResponse {
                        ok: false,
                        session_tag: None,
                        datagram_supported: false,
                        max_datagram_bytes: 0,
                        error: Some("invalid handshake".into()),
                    },
                )
                .await;
                finish_and_reject(&mut send, &connection, ERR_CODE_UNAUTHORIZED, b"invalid handshake").await;
                return Ok(());
            }
            Err(_) => {
                warn!(%remote_id, "voice media handshake read timed out");
                return Ok(());
            }
        };

        let Some(entry) = self.registry.authenticate(&req.session_id, &req.media_token) else {
            warn!(%remote_id, session_id = %req.session_id, "voice media token rejected");
            let _ = write_framed_json(
                &mut send,
                &VoiceMediaHandshakeResponse {
                    ok: false,
                    session_tag: None,
                    datagram_supported: false,
                    max_datagram_bytes: 0,
                    error: Some("invalid media token".into()),
                },
            )
            .await;
            finish_and_reject(&mut send, &connection, ERR_CODE_UNAUTHORIZED, b"invalid media token").await;
            return Ok(());
        };

        let mut downlink_rx_opt = entry.downlink_rx.lock().await;
        let Some(mut downlink_rx) = downlink_rx_opt.take() else {
            drop(downlink_rx_opt);
            let _ = write_framed_json(
                &mut send,
                &VoiceMediaHandshakeResponse {
                    ok: false,
                    session_tag: None,
                    datagram_supported: false,
                    max_datagram_bytes: 0,
                    error: Some("voice media session already attached".into()),
                },
            )
            .await;
            finish_and_reject(&mut send, &connection, ERR_CODE_UNAUTHORIZED, b"already attached").await;
            return Ok(());
        };
        drop(downlink_rx_opt);

        // Subscribe to shutdown BEFORE awaiting handshake write and check immediately to eliminate TOCTOU.
        let mut shutdown_rx = entry.shutdown_tx.subscribe();
        if *shutdown_rx.borrow() {
            let _ = write_framed_json(
                &mut send,
                &VoiceMediaHandshakeResponse {
                    ok: false,
                    session_tag: None,
                    datagram_supported: false,
                    max_datagram_bytes: 0,
                    error: Some("voice media session closed".into()),
                },
            )
            .await;
            finish_and_reject(&mut send, &connection, 0, b"session closed").await;
            return Ok(());
        }

        let server_max = connection.max_datagram_size().unwrap_or(0);
        let client_max = req.max_datagram_bytes as usize;
        let datagram_supported =
            server_max >= MIN_VOICE_DATAGRAM_BYTES && client_max >= MIN_VOICE_DATAGRAM_BYTES;
        let max_datagram_bytes = if datagram_supported {
            server_max.min(client_max)
        } else {
            0
        };

        if write_framed_json(
            &mut send,
            &VoiceMediaHandshakeResponse {
                ok: true,
                session_tag: Some(entry.session_tag),
                datagram_supported,
                max_datagram_bytes,
                error: None,
            },
        )
        .await
        .is_err()
        {
            if !*shutdown_rx.borrow() {
                let mut slot = entry.downlink_rx.lock().await;
                if slot.is_none() {
                    *slot = Some(downlink_rx);
                }
            }
            return Ok(());
        }

        if *shutdown_rx.borrow() {
            let _ = send.finish();
            return Ok(());
        }

        info!(
            %remote_id,
            session_id = %req.session_id,
            session_tag = entry.session_tag,
            datagram_supported,
            max_datagram_bytes,
            "voice v4 QUIC media channel established"
        );

        let tag_bytes = entry.session_tag.to_be_bytes();
        let uplink_tx = entry.uplink_tx.clone();
        let mut downlink_channel_closed = false;

        if datagram_supported {
            let conn_up = connection.clone();
            let mut shutdown_up = shutdown_rx.clone();
            let mut uplink_task = tokio::spawn(async move {
                loop {
                    tokio::select! {
                        _ = shutdown_up.changed() => break,
                        res = conn_up.read_datagram() => {
                            let Ok(dgram) = res else { break; };
                            if dgram.len() <= SESSION_TAG_BYTES || dgram[..SESSION_TAG_BYTES] != tag_bytes {
                                continue;
                            }
                            let _ = uplink_tx.try_send(dgram[SESSION_TAG_BYTES..].to_vec());
                        }
                    }
                }
            });

            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => break,
                    _ = connection.closed() => break,
                    _ = &mut uplink_task => break,
                    maybe_frame = downlink_rx.recv() => {
                        let Some(frame) = maybe_frame else {
                            downlink_channel_closed = true;
                            break;
                        };
                        let mut packet = Vec::with_capacity(SESSION_TAG_BYTES + frame.len());
                        packet.extend_from_slice(&tag_bytes);
                        packet.extend_from_slice(&frame);
                        match connection.send_datagram(packet.into()) {
                            Ok(()) => {}
                            Err(SendDatagramError::TooLarge) => {
                                warn!(
                                    %remote_id,
                                    session_id = %req.session_id,
                                    frame_bytes = frame.len(),
                                    "dropping oversized voice downlink datagram"
                                );
                                continue;
                            }
                            Err(err) => {
                                debug!(%remote_id, session_id = %req.session_id, %err, "voice downlink send_datagram failed");
                                break;
                            }
                        }
                    }
                }
            }
            uplink_task.abort();
            let _ = send.finish();
        } else {
            // Length-prefixed BiStream fallback when relay/path disables QUIC datagrams.
            let mut shutdown_up = shutdown_rx.clone();
            let mut uplink_task = tokio::spawn(async move {
                loop {
                    tokio::select! {
                        _ = shutdown_up.changed() => break,
                        res = read_framed_bytes(&mut recv, XOP4_MAX_FRAME_BYTES) => {
                            let Ok(frame) = res else { break; };
                            let _ = uplink_tx.try_send(frame);
                        }
                    }
                }
            });

            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => break,
                    _ = connection.closed() => break,
                    _ = &mut uplink_task => break,
                    maybe_frame = downlink_rx.recv() => {
                        let Some(frame) = maybe_frame else {
                            downlink_channel_closed = true;
                            break;
                        };
                        if write_framed_bytes(&mut send, &frame).await.is_err() {
                            break;
                        }
                    }
                }
            }
            uplink_task.abort();
            let _ = send.finish();
        }

        // Restore downlink receiver on disconnect unless session shutdown was signaled,
        // allowing QUIC reconnect / `session.resume` to reattach seamlessly.
        if !*shutdown_rx.borrow() && !downlink_channel_closed {
            let mut slot = entry.downlink_rx.lock().await;
            if slot.is_none() {
                *slot = Some(downlink_rx);
            }
        }

        debug!(%remote_id, session_id = %req.session_id, "voice v4 QUIC media channel ended");
        Ok(())
    }
}

/// Client-side Voice Protocol v4 QUIC media channel (used by mobile FFI and bench tools).
pub struct VoiceClientMediaChannel {
    connection: Connection,
    session_tag: u32,
    datagram_supported: bool,
    uplink_tx: mpsc::Sender<Vec<u8>>,
    downlink_rx: tokio::sync::Mutex<mpsc::Receiver<Vec<u8>>>,
    shutdown_tx: watch::Sender<bool>,
}

impl VoiceClientMediaChannel {
    pub async fn connect(
        endpoint: &Endpoint,
        peer_addr: EndpointAddr,
        session_id: String,
        media_token: String,
    ) -> Result<Self> {
        let connection = timeout(
            Duration::from_secs(10),
            endpoint.connect(peer_addr, ALPN_VOICE_MEDIA_V4),
        )
        .await
        .context("timed out connecting voice media QUIC channel")?
        .context("failed connecting voice media QUIC channel")?;

        let (mut send, mut recv) = connection
            .open_bi()
            .await
            .context("failed opening voice media handshake stream")?;
        let client_max_datagram_bytes =
            u32::try_from(connection.max_datagram_size().unwrap_or(0)).unwrap_or(u32::MAX);
        write_framed_json(
            &mut send,
            &VoiceMediaHandshakeRequest {
                session_id,
                media_token,
                max_datagram_bytes: client_max_datagram_bytes,
            },
        )
        .await?;
        let resp: VoiceMediaHandshakeResponse =
            timeout(HANDSHAKE_TIMEOUT, read_framed_json(&mut recv, MAX_HANDSHAKE_BYTES))
                .await
                .context("timed out waiting for voice media handshake reply")??;
        if !resp.ok {
            bail!(
                "voice media handshake rejected: {}",
                resp.error.unwrap_or_else(|| "unknown".into())
            );
        }
        let session_tag = resp
            .session_tag
            .ok_or_else(|| anyhow::anyhow!("missing sessionTag in voice media handshake"))?;
        // Client obeys server's negotiated datagram decision unconditionally.
        let datagram_supported = resp.datagram_supported;

        let (uplink_tx, mut uplink_rx) = mpsc::channel::<Vec<u8>>(MEDIA_CHANNEL_CAPACITY);
        let (downlink_tx, downlink_rx) = mpsc::channel::<Vec<u8>>(MEDIA_CHANNEL_CAPACITY);
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let tag_bytes = session_tag.to_be_bytes();

        if datagram_supported {
            let conn_tx = connection.clone();
            let mut shut_tx = shutdown_rx.clone();
            tokio::spawn(async move {
                let _hold_send = send;
                loop {
                    tokio::select! {
                        _ = shut_tx.changed() => break,
                        _ = conn_tx.closed() => break,
                        maybe_frame = uplink_rx.recv() => {
                            let Some(frame) = maybe_frame else { break; };
                            let mut pkt = Vec::with_capacity(SESSION_TAG_BYTES + frame.len());
                            pkt.extend_from_slice(&tag_bytes);
                            pkt.extend_from_slice(&frame);
                            match conn_tx.send_datagram(pkt.into()) {
                                Ok(()) => {}
                                Err(SendDatagramError::TooLarge) => {
                                    warn!(frame_bytes = frame.len(), "dropping oversized voice uplink datagram");
                                    continue;
                                }
                                Err(_) => break,
                            }
                        }
                    }
                }
            });

            let conn_rx = connection.clone();
            let mut shut_rx = shutdown_rx;
            tokio::spawn(async move {
                let _hold_recv = recv;
                loop {
                    tokio::select! {
                        _ = shut_rx.changed() => break,
                        res = conn_rx.read_datagram() => {
                            let Ok(dgram) = res else { break; };
                            if dgram.len() <= SESSION_TAG_BYTES || dgram[..SESSION_TAG_BYTES] != tag_bytes {
                                continue;
                            }
                            let _ = downlink_tx.try_send(dgram[SESSION_TAG_BYTES..].to_vec());
                        }
                    }
                }
            });
        } else {
            let conn_tx = connection.clone();
            let mut shut_tx = shutdown_rx.clone();
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        _ = shut_tx.changed() => break,
                        _ = conn_tx.closed() => break,
                        maybe_frame = uplink_rx.recv() => {
                            let Some(frame) = maybe_frame else { break; };
                            if write_framed_bytes(&mut send, &frame).await.is_err() {
                                break;
                            }
                        }
                    }
                }
                let _ = send.finish();
            });

            let mut shut_rx = shutdown_rx;
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        _ = shut_rx.changed() => break,
                        res = read_framed_bytes(&mut recv, XOP4_MAX_FRAME_BYTES) => {
                            let Ok(frame) = res else { break; };
                            let _ = downlink_tx.try_send(frame);
                        }
                    }
                }
            });
        }

        Ok(Self {
            connection,
            session_tag,
            datagram_supported,
            uplink_tx,
            downlink_rx: tokio::sync::Mutex::new(downlink_rx),
            shutdown_tx,
        })
    }

    pub fn session_tag(&self) -> u32 {
        self.session_tag
    }

    pub fn is_datagram(&self) -> bool {
        self.datagram_supported
    }

    pub fn path_snapshot(&self) -> PeerPathSnapshot {
        inspect_connection_path(&self.connection)
    }

    pub fn try_send_uplink(&self, xop4_bytes: Vec<u8>) -> Result<()> {
        self.uplink_tx
            .try_send(xop4_bytes)
            .map_err(|_| anyhow::anyhow!("voice media uplink queue full or closed"))
    }

    pub async fn recv_downlink(&self) -> Option<Vec<u8>> {
        self.downlink_rx.lock().await.recv().await
    }

    pub fn try_recv_downlink(&self) -> Option<Vec<u8>> {
        self.downlink_rx.try_lock().ok()?.try_recv().ok()
    }

    pub fn close(&self) {
        let _ = self.shutdown_tx.send(true);
        self.connection.close(VarInt::from_u32(0), b"voice media closed");
    }
}

async fn write_framed_bytes(send: &mut SendStream, bytes: &[u8]) -> Result<()> {
    let len = u32::try_from(bytes.len()).context("frame exceeds u32")?;
    send.write_all(&len.to_be_bytes()).await?;
    send.write_all(bytes).await?;
    Ok(())
}

async fn read_framed_bytes(recv: &mut RecvStream, max_bytes: usize) -> Result<Vec<u8>> {
    let mut len_buf = [0u8; 4];
    recv.read_exact(&mut len_buf).await?;
    let len = u32::from_be_bytes(len_buf) as usize;
    if len == 0 || len > max_bytes {
        bail!("framed payload length {len} out of bounds (max {max_bytes})");
    }
    let mut buf = vec![0u8; len];
    recv.read_exact(&mut buf).await?;
    Ok(buf)
}

async fn write_framed_json<T: Serialize>(send: &mut SendStream, value: &T) -> Result<()> {
    let bytes = serde_json::to_vec(value)?;
    write_framed_bytes(send, &bytes).await
}

async fn read_framed_json<T: for<'de> Deserialize<'de>>(
    recv: &mut RecvStream,
    max_bytes: usize,
) -> Result<T> {
    let bytes = read_framed_bytes(recv, max_bytes).await?;
    Ok(serde_json::from_slice(&bytes)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{LinkEndpointConfig, XopcLinkClient, XopcLinkServer};
    use xopc_voice_media::{AudioCodecId, FrameKind, VoiceV4Frame};

    #[tokio::test]
    async fn voice_media_alpn_roundtrips_xop4_over_iroh_quic_and_rejects_bad_tokens() {
        let client = XopcLinkClient::start(LinkEndpointConfig::random_local_only(vec![]))
            .await
            .unwrap();
        let server = XopcLinkServer::start_with_allowed_peers(
            LinkEndpointConfig::random_local_only(vec![]),
            "127.0.0.1:18790".parse().unwrap(),
            [client.endpoint_id()],
        )
        .await
        .unwrap();

        let session_id = "voice-sess-quic-1".to_string();
        let media_token = "m".repeat(32);
        let mut reg = server
            .voice_registry()
            .register_session(session_id.clone(), media_token.clone())
            .unwrap();

        // Wrong token must be rejected
        let bad = client
            .open_voice_media(server.endpoint_addr(), session_id.clone(), "x".repeat(32))
            .await;
        assert!(bad.is_err());

        // Valid token establishes QUIC Datagram (or fallback) channel
        let ch = client
            .open_voice_media(server.endpoint_addr(), session_id.clone(), media_token)
            .await
            .unwrap();
        assert!(ch.session_tag() > 0);

        let uplink = VoiceV4Frame {
            kind: FrameKind::Uplink,
            codec: AudioCodecId::Opus,
            flags: 0,
            connection_epoch: 1,
            duration_ms: 20,
            stream_id: 1,
            seq: 1,
            timestamp_ms: 0,
            payload: vec![0xfc, 1, 2, 3, 4],
        }
        .encode()
        .unwrap();
        ch.try_send_uplink(uplink.clone()).unwrap();

        let received_up = timeout(Duration::from_secs(3), reg.uplink_rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(received_up, uplink);

        let downlink = VoiceV4Frame {
            kind: FrameKind::Downlink,
            codec: AudioCodecId::Opus,
            flags: 0,
            connection_epoch: 1,
            duration_ms: 20,
            stream_id: 2,
            seq: 1,
            timestamp_ms: 20,
            payload: vec![0xfc, 9, 8, 7, 6],
        }
        .encode()
        .unwrap();
        reg.downlink_tx.send(downlink.clone()).await.unwrap();

        let received_down = timeout(Duration::from_secs(3), ch.recv_downlink())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(received_down, downlink);

        ch.close();
        server.voice_registry().unregister_session(&session_id);
        server.shutdown().await.unwrap();
        client.close().await;
    }

    #[tokio::test]
    async fn voice_media_restores_downlink_on_disconnect_for_session_resume_and_rejects_pairing_only() {
        let client = XopcLinkClient::start(LinkEndpointConfig::random_local_only(vec![]))
            .await
            .unwrap();
        let pairing_client = XopcLinkClient::start(LinkEndpointConfig::random_local_only(vec![]))
            .await
            .unwrap();
        let server = XopcLinkServer::start_with_allowed_peers(
            LinkEndpointConfig::random_local_only(vec![]),
            "127.0.0.1:18790".parse().unwrap(),
            [client.endpoint_id()],
        )
        .await
        .unwrap();
        server.open_pairing_window(Duration::from_secs(60));

        let session_id = "voice-sess-resume-1".to_string();
        let media_token = "r".repeat(32);
        let mut reg = server
            .voice_registry()
            .register_session(session_id.clone(), media_token.clone())
            .unwrap();

        // PairingOnly peer must be rejected and NEVER registered in gatekeeper active connections
        let pairing_res = pairing_client
            .open_voice_media(server.endpoint_addr(), session_id.clone(), media_token.clone())
            .await;
        assert!(pairing_res.is_err());
        assert!(
            !server
                .active_peers()
                .iter()
                .any(|p| p.remote_endpoint_id == pairing_client.endpoint_id().to_string()),
            "PairingOnly peer must not be registered in gatekeeper"
        );

        // First attachment works, then disconnects (simulating network drop / backgrounding)
        let ch1 = client
            .open_voice_media(server.endpoint_addr(), session_id.clone(), media_token.clone())
            .await
            .unwrap();
        ch1.close();

        // Allow server handler loop to observe connection.closed() and restore downlink_rx
        tokio::time::sleep(Duration::from_millis(120)).await;

        // Reconnect with same session_id + media_token (session.resume) must succeed!
        let ch2 = client
            .open_voice_media(server.endpoint_addr(), session_id.clone(), media_token)
            .await
            .expect("reconnect after disconnect must restore downlink_rx and succeed");

        let downlink = VoiceV4Frame {
            kind: FrameKind::Downlink,
            codec: AudioCodecId::Opus,
            flags: 0,
            connection_epoch: 2,
            duration_ms: 20,
            stream_id: 3,
            seq: 1,
            timestamp_ms: 20,
            payload: vec![0xfc, 4, 3, 2, 1],
        }
        .encode()
        .unwrap();
        reg.downlink_tx.send(downlink.clone()).await.unwrap();
        let received_down = timeout(Duration::from_secs(3), ch2.recv_downlink())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(received_down, downlink);

        let uplink = VoiceV4Frame {
            kind: FrameKind::Uplink,
            codec: AudioCodecId::Opus,
            flags: 0,
            connection_epoch: 2,
            duration_ms: 20,
            stream_id: 1,
            seq: 1,
            timestamp_ms: 20,
            payload: vec![0xfc, 1, 2, 3],
        }
        .encode()
        .unwrap();
        ch2.try_send_uplink(uplink.clone()).unwrap();
        let received_up = timeout(Duration::from_secs(3), reg.uplink_rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(received_up, uplink);

        ch2.close();
        tokio::time::sleep(Duration::from_millis(80)).await;
        // Drop guard must clean up closed connection from gatekeeper
        assert!(server.active_peers().is_empty());

        server.voice_registry().unregister_session(&session_id);
        server.shutdown().await.unwrap();
        client.close().await;
        pairing_client.close().await;
    }

    #[test]
    fn voice_handshake_request_defaults_max_datagram_bytes_to_zero() {
        let req: VoiceMediaHandshakeRequest =
            serde_json::from_str(r#"{"sessionId":"s1","mediaToken":"t1"}"#).unwrap();
        assert_eq!(req.max_datagram_bytes, 0);
    }
}
