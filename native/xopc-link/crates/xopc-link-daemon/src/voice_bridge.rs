use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::{mpsc, watch},
};
use tracing::{debug, info, warn};
use xopc_link_core::VoiceMediaRegistry;
use xopc_voice_media::{
    AudioCodecId, FrameKind, OpusConfig, SemanticEouEngine, SemanticEouRequest,
    SemanticEouResponse, VoiceMediaPipeline, VoiceMediaStats, VoiceV4Frame, XOP4_MAX_FRAME_BYTES,
};

use crate::webrtc_str0m::{Str0mWebRtcSession, WebRtcSignalPayload};

const DEFAULT_MAX_ACTIVE_SESSIONS: usize = 32;
const DEFAULT_IDLE_SESSION_TIMEOUT: Duration = Duration::from_secs(30 * 60);

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceDaemonMediaMode {
    QuicOpus,
    WebrtcOpus,
}

struct ActiveBridgeSession {
    mode: VoiceDaemonMediaMode,
    pipeline: Arc<Mutex<VoiceMediaPipeline>>,
    webrtc: Option<Str0mWebRtcSession>,
    /// Keeps channels open when no external IPC socket has attached yet.
    _keepalive_downlink: Option<mpsc::Sender<Vec<u8>>>,
    _keepalive_uplink: Option<mpsc::Receiver<Vec<u8>>>,
    shutdown_tx: watch::Sender<bool>,
    last_activity_ms: Arc<AtomicU64>,
}

impl ActiveBridgeSession {
    fn touch(&self) {
        self.last_activity_ms.store(now_unix_ms(), Ordering::Relaxed);
    }

    fn shutdown(self) {
        let _ = self.shutdown_tx.send(true);
        if let Some(rtc) = self.webrtc {
            rtc.close();
        }
    }
}

/// Manages active voice media sessions inside `xopc-link-daemon` (both QUIC-Opus and str0m WebRTC)
/// plus the shared Rust Semantic EOU engine (`ort` + multilingual fallback).
pub struct VoiceDaemonManager {
    voice_registry: Arc<VoiceMediaRegistry>,
    sessions: tokio::sync::Mutex<HashMap<String, ActiveBridgeSession>>,
    eou: Mutex<SemanticEouEngine>,
    max_sessions: usize,
    idle_timeout: Duration,
}

impl VoiceDaemonManager {
    pub fn new(voice_registry: Arc<VoiceMediaRegistry>) -> Self {
        Self::with_limits(
            voice_registry,
            DEFAULT_MAX_ACTIVE_SESSIONS,
            DEFAULT_IDLE_SESSION_TIMEOUT,
        )
    }

    fn with_limits(
        voice_registry: Arc<VoiceMediaRegistry>,
        max_sessions: usize,
        idle_timeout: Duration,
    ) -> Self {
        Self {
            voice_registry,
            sessions: tokio::sync::Mutex::new(HashMap::new()),
            eou: Mutex::new(SemanticEouEngine::new(SemanticEouEngine::default_model_path())),
            max_sessions: max_sessions.max(1),
            idle_timeout,
        }
    }

    fn reap_idle_locked(&self, map: &mut HashMap<String, ActiveBridgeSession>) -> usize {
        let now = now_unix_ms();
        let timeout_ms = self.idle_timeout.as_millis() as u64;
        let expired: Vec<String> = map
            .iter()
            .filter_map(|(id, sess)| {
                let last = sess.last_activity_ms.load(Ordering::Relaxed);
                if now.saturating_sub(last) >= timeout_ms {
                    Some(id.clone())
                } else {
                    None
                }
            })
            .collect();
        let count = expired.len();
        for id in expired {
            if let Some(sess) = map.remove(&id) {
                warn!(session_id = %id, "reaping idle voice daemon session");
                self.voice_registry.unregister_session(&id);
                sess.shutdown();
            }
        }
        count
    }

    pub async fn reap_idle_sessions(&self) -> usize {
        let mut map = self.sessions.lock().await;
        self.reap_idle_locked(&mut map)
    }

    pub async fn open_session(
        &self,
        session_id: String,
        media_token: String,
        mode: VoiceDaemonMediaMode,
        ipc_socket_path: Option<PathBuf>,
        connection_epoch: u16,
        opus_config: OpusConfig,
    ) -> Result<Option<u32>> {
        let epoch = connection_epoch.max(1);
        let downlink_sample_rate = if opus_config.sample_rate == 0 {
            24_000
        } else {
            opus_config.sample_rate
        };
        let pipeline = Arc::new(Mutex::new(VoiceMediaPipeline::new(
            epoch,
            AudioCodecId::Opus,
            16_000,
            16_000,
            downlink_sample_rate,
            Some(&opus_config),
        )?));

        // Clean up any prior session with the same ID (e.g. QuicOpus -> WebrtcOpus replacement),
        // reap idle sessions, and enforce the active session cap before opening new resources.
        {
            let mut map = self.sessions.lock().await;
            if let Some(prev) = map.remove(&session_id) {
                self.voice_registry.unregister_session(&session_id);
                prev.shutdown();
            } else {
                // Ensure no orphaned QUIC registry entry remains for this session_id.
                self.voice_registry.unregister_session(&session_id);
            }
            self.reap_idle_locked(&mut map);
            while map.len() >= self.max_sessions {
                let oldest_id = map
                    .iter()
                    .min_by_key(|(_, sess)| sess.last_activity_ms.load(Ordering::Relaxed))
                    .map(|(id, _)| id.clone());
                let Some(evict_id) = oldest_id else {
                    break;
                };
                if let Some(evicted) = map.remove(&evict_id) {
                    warn!(
                        session_id = %evict_id,
                        max_sessions = self.max_sessions,
                        "evicting oldest voice daemon session to enforce cap"
                    );
                    self.voice_registry.unregister_session(&evict_id);
                    evicted.shutdown();
                }
            }
        }

        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let last_activity_ms = Arc::new(AtomicU64::new(now_unix_ms()));
        let mut session_tag = None;
        let mut webrtc = None;
        let mut keepalive_downlink = None;
        let mut keepalive_uplink = None;

        match mode {
            VoiceDaemonMediaMode::QuicOpus => {
                let reg = self
                    .voice_registry
                    .register_session(session_id.clone(), media_token)?;
                session_tag = Some(reg.session_tag);
                if let Some(ipc_path) = ipc_socket_path {
                    spawn_local_ipc_bridge(
                        session_id.clone(),
                        ipc_path,
                        Arc::clone(&pipeline),
                        reg.uplink_rx,
                        reg.downlink_tx,
                        shutdown_rx,
                        Arc::clone(&last_activity_ms),
                    );
                } else {
                    keepalive_uplink = Some(reg.uplink_rx);
                    keepalive_downlink = Some(reg.downlink_tx);
                }
            }
            VoiceDaemonMediaMode::WebrtcOpus => {
                let (uplink_tx, uplink_rx) = mpsc::channel::<Vec<u8>>(128);
                let (downlink_tx, downlink_rx) = mpsc::channel::<Vec<u8>>(128);
                let rtc =
                    Str0mWebRtcSession::start(session_id.clone(), epoch, uplink_tx, downlink_rx)
                        .await?;
                if let Some(ipc_path) = ipc_socket_path {
                    spawn_local_ipc_bridge(
                        session_id.clone(),
                        ipc_path,
                        Arc::clone(&pipeline),
                        uplink_rx,
                        downlink_tx,
                        shutdown_rx,
                        Arc::clone(&last_activity_ms),
                    );
                } else {
                    keepalive_uplink = Some(uplink_rx);
                    keepalive_downlink = Some(downlink_tx);
                }
                webrtc = Some(rtc);
            }
        }

        let mut map = self.sessions.lock().await;
        if let Some(prev) = map.insert(
            session_id.clone(),
            ActiveBridgeSession {
                mode,
                pipeline,
                webrtc,
                _keepalive_downlink: keepalive_downlink,
                _keepalive_uplink: keepalive_uplink,
                shutdown_tx,
                last_activity_ms,
            },
        ) {
            prev.shutdown();
        }
        info!(%session_id, ?mode, ?session_tag, "voice daemon media session opened");
        Ok(session_tag)
    }

    pub async fn update_epoch(&self, session_id: &str, connection_epoch: u16) -> Result<()> {
        let map = self.sessions.lock().await;
        let session = map
            .get(session_id)
            .ok_or_else(|| anyhow::anyhow!("voice session not found: {session_id}"))?;
        session.touch();
        if let Ok(mut pipe) = session.pipeline.lock() {
            pipe.update_epoch(connection_epoch.max(1));
        }
        if let Some(rtc) = &session.webrtc {
            rtc.update_epoch(connection_epoch.max(1)).await;
        }
        Ok(())
    }

    pub async fn handle_webrtc_signal(
        &self,
        session_id: &str,
        signal: WebRtcSignalPayload,
    ) -> Result<Option<WebRtcSignalPayload>> {
        let map = self.sessions.lock().await;
        let session = map
            .get(session_id)
            .ok_or_else(|| anyhow::anyhow!("voice session not found: {session_id}"))?;
        session.touch();
        let Some(rtc) = &session.webrtc else {
            bail!("voice session {session_id} is not in webrtc_opus mode (mode={:?})", session.mode);
        };
        rtc.apply_signal(signal).await
    }

    pub async fn close_session(&self, session_id: &str) -> bool {
        self.voice_registry.unregister_session(session_id);
        let mut map = self.sessions.lock().await;
        if let Some(session) = map.remove(session_id) {
            session.shutdown();
            true
        } else {
            false
        }
    }

    pub async fn stats(&self, session_id: &str) -> Result<VoiceMediaStats> {
        let map = self.sessions.lock().await;
        let session = map
            .get(session_id)
            .ok_or_else(|| anyhow::anyhow!("voice session not found: {session_id}"))?;
        let pipe = session
            .pipeline
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Ok(pipe.stats())
    }

    pub fn eval_turn(&self, req: &SemanticEouRequest) -> SemanticEouResponse {
        let mut eou = self
            .eou
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        eou.evict_if_idle();
        eou.evaluate(req)
    }

    pub async fn shutdown_all(&self) {
        let mut map = self.sessions.lock().await;
        for (session_id, session) in map.drain() {
            self.voice_registry.unregister_session(&session_id);
            session.shutdown();
        }
    }
}

#[cfg(unix)]
fn spawn_local_ipc_bridge(
    session_id: String,
    ipc_socket_path: PathBuf,
    pipeline: Arc<Mutex<VoiceMediaPipeline>>,
    mut uplink_rx: mpsc::Receiver<Vec<u8>>,
    downlink_tx: mpsc::Sender<Vec<u8>>,
    mut shutdown_rx: watch::Receiver<bool>,
    last_activity_ms: Arc<AtomicU64>,
) {
    tokio::spawn(async move {
        let stream = match tokio::net::UnixStream::connect(&ipc_socket_path).await {
            Ok(s) => s,
            Err(err) => {
                warn!(%session_id, path = %ipc_socket_path.display(), %err, "failed connecting voice IPC socket");
                return;
            }
        };
        let (mut ipc_read, mut ipc_write) = stream.into_split();

        let mut shut_down = shutdown_rx.clone();
        let sid_down = session_id.clone();
        let pipe_down = Arc::clone(&pipeline);
        let activity_down = Arc::clone(&last_activity_ms);
        let down_task = tokio::spawn(async move {
            let mut len_buf = [0u8; 4];
            loop {
                tokio::select! {
                    _ = shut_down.changed() => break,
                    res = ipc_read.read_exact(&mut len_buf) => {
                        if res.is_err() { break; }
                        let len = u32::from_be_bytes(len_buf) as usize;
                        if len == 0 || len > XOP4_MAX_FRAME_BYTES { break; }
                        let mut frame_bytes = vec![0u8; len];
                        if ipc_read.read_exact(&mut frame_bytes).await.is_err() { break; }
                        activity_down.store(now_unix_ms(), Ordering::Relaxed);
                        // Gateway sends XOP4 PCM16 (24 kHz) or Opus frames; encode full 20ms downlink frame to Opus.
                        let outgoing = match VoiceV4Frame::decode(&frame_bytes, Some(FrameKind::Downlink)) {
                            Ok(f) if f.codec == AudioCodecId::Opus => frame_bytes,
                            Ok(f) if f.codec == AudioCodecId::PcmS16Le => {
                                let pcm: Vec<i16> = f.payload.chunks_exact(2)
                                    .map(|c| i16::from_le_bytes([c[0], c[1]]))
                                    .collect();
                                let encoded = {
                                    let mut guard = pipe_down.lock().unwrap_or_else(|p| p.into_inner());
                                    guard.encode_downlink_20ms(f.stream_id, &pcm, f.flags, f.seq, f.timestamp_ms)
                                };
                                match encoded {
                                    Ok(bytes) => bytes,
                                    Err(_) => frame_bytes,
                                }
                            }
                            _ => frame_bytes,
                        };
                        if downlink_tx.send(outgoing).await.is_err() { break; }
                    }
                }
            }
            debug!(session_id = %sid_down, "voice IPC downlink bridge stopped");
        });

        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => break,
                maybe_up = uplink_rx.recv() => {
                    let Some(frame_bytes) = maybe_up else { break; };
                    let now_ms = now_unix_ms();
                    last_activity_ms.store(now_ms, Ordering::Relaxed);
                    // Track uplink jitter/loss stats & forward framed XOP4 bytes to Gateway IPC
                    if let Ok(mut guard) = pipeline.lock() {
                        let _ = guard.record_uplink_frame_bytes(&frame_bytes, now_ms);
                    }
                    let Ok(len) = u32::try_from(frame_bytes.len()).context("frame too large") else {
                        continue;
                    };
                    if ipc_write.write_all(&len.to_be_bytes()).await.is_err()
                        || ipc_write.write_all(&frame_bytes).await.is_err()
                    {
                        break;
                    }
                }
            }
        }
        down_task.abort();
        debug!(%session_id, "voice IPC uplink bridge stopped");
    });
}

#[cfg(not(unix))]
fn spawn_local_ipc_bridge(
    _session_id: String,
    _ipc_socket_path: PathBuf,
    _pipeline: Arc<Mutex<VoiceMediaPipeline>>,
    _uplink_rx: mpsc::Receiver<Vec<u8>>,
    _downlink_tx: mpsc::Sender<Vec<u8>>,
    _shutdown_rx: watch::Receiver<bool>,
    _last_activity_ms: Arc<AtomicU64>,
) {
    // Windows Named Pipe bridge hook (M3 desktop packaging)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;
    use str0m::{
        Rtc,
        media::{Direction, MediaKind},
    };

    #[tokio::test]
    async fn daemon_voice_manager_negotiates_str0m_webrtc_and_evaluates_eou() {
        let registry = Arc::new(VoiceMediaRegistry::new());
        let mgr = VoiceDaemonManager::new(registry);

        // 1. Open WebRTC session & exchange real SDP Offer -> Answer with str0m
        mgr.open_session(
            "sess-rtc-1".into(),
            "m".repeat(32),
            VoiceDaemonMediaMode::WebrtcOpus,
            None,
            1,
            OpusConfig::default(),
        )
        .await
        .unwrap();

        let mut browser_rtc = Rtc::builder().build(Instant::now());
        let mut change = browser_rtc.sdp_api();
        let _mid = change.add_media(MediaKind::Audio, Direction::SendRecv, None, None, None);
        let (offer, _pending) = change.apply().unwrap();

        let answer = mgr
            .handle_webrtc_signal(
                "sess-rtc-1",
                WebRtcSignalPayload {
                    kind: "offer".into(),
                    sdp: Some(offer.to_sdp_string()),
                    candidate: None,
                    sdp_mid: None,
                    sdp_m_line_index: None,
                },
            )
            .await
            .unwrap()
            .expect("str0m must return an SDP answer");
        assert_eq!(answer.kind, "answer");
        let answer_sdp = answer.sdp.unwrap();
        assert!(answer_sdp.contains("m=audio"));
        assert!(answer_sdp.contains("opus/48000"));

        // 2. Stats & epoch update
        mgr.update_epoch("sess-rtc-1", 2).await.unwrap();
        let stats = mgr.stats("sess-rtc-1").await.unwrap();
        assert_eq!(stats.level, "good");

        // 3. Semantic EOU IPC handler
        let eou = mgr.eval_turn(&SemanticEouRequest {
            text: "嗯嗯，继续".into(),
            silence_duration_ms: 100,
            speech_duration_ms: Some(300),
            is_assistant_speaking: true,
            vad_mode: None,
            recent_turns: vec![],
        });
        assert!(eou.p_backchannel >= 0.85);

        assert!(mgr.close_session("sess-rtc-1").await);
    }

    #[tokio::test]
    async fn daemon_voice_manager_unregisters_on_mode_replace_and_enforces_cap_and_idle_reap() {
        let registry = Arc::new(VoiceMediaRegistry::new());
        let mgr = VoiceDaemonManager::with_limits(
            Arc::clone(&registry),
            2,
            Duration::from_millis(40),
        );

        // Open QuicOpus session, then replace same session_id with WebrtcOpus
        let tag = mgr
            .open_session(
                "sess-switch".into(),
                "a".repeat(32),
                VoiceDaemonMediaMode::QuicOpus,
                None,
                1,
                OpusConfig::default(),
            )
            .await
            .unwrap();
        assert!(tag.is_some());

        let tag2 = mgr
            .open_session(
                "sess-switch".into(),
                "b".repeat(32),
                VoiceDaemonMediaMode::WebrtcOpus,
                None,
                1,
                OpusConfig::default(),
            )
            .await
            .unwrap();
        assert!(tag2.is_none());
        // Old QuicOpus registration must have been removed from voice_registry!
        assert!(!registry.unregister_session("sess-switch"));

        // Enforce max_sessions cap = 2: opening 2 more sessions must evict the oldest ("sess-switch")
        tokio::time::sleep(Duration::from_millis(5)).await;
        mgr.open_session(
            "sess-2".into(),
            "c".repeat(32),
            VoiceDaemonMediaMode::QuicOpus,
            None,
            1,
            OpusConfig::default(),
        )
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(5)).await;
        mgr.open_session(
            "sess-3".into(),
            "d".repeat(32),
            VoiceDaemonMediaMode::QuicOpus,
            None,
            1,
            OpusConfig::default(),
        )
        .await
        .unwrap();
        assert!(mgr.stats("sess-switch").await.is_err());
        assert!(mgr.stats("sess-2").await.is_ok());
        assert!(mgr.stats("sess-3").await.is_ok());

        // Idle timeout reaping clears expired sessions and unregisters them from voice_registry
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert_eq!(mgr.reap_idle_sessions().await, 2);
        assert!(mgr.stats("sess-2").await.is_err());
        assert!(mgr.stats("sess-3").await.is_err());
        assert!(!registry.unregister_session("sess-2"));
        assert!(!registry.unregister_session("sess-3"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn daemon_ipc_bridge_transcodes_24khz_downlink_and_records_uplink_stats() {
        let tmp_dir = std::env::temp_dir();
        let sock_path = tmp_dir.join(format!("xopc-voice-ipc-test-{}.sock", std::process::id()));
        let _ = std::fs::remove_file(&sock_path);
        let listener = tokio::net::UnixListener::bind(&sock_path).unwrap();

        let registry = Arc::new(VoiceMediaRegistry::new());
        let mgr = VoiceDaemonManager::new(Arc::clone(&registry));
        let pipeline = Arc::new(Mutex::new(
            VoiceMediaPipeline::new(
                3,
                AudioCodecId::Opus,
                16_000,
                16_000,
                24_000,
                Some(&OpusConfig::default()),
            )
            .unwrap(),
        ));
        let (uplink_tx, uplink_rx) = mpsc::channel::<Vec<u8>>(16);
        let (downlink_tx, mut downlink_rx) = mpsc::channel::<Vec<u8>>(16);
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let activity = Arc::new(AtomicU64::new(now_unix_ms()));

        spawn_local_ipc_bridge(
            "sess-ipc-1".into(),
            sock_path.clone(),
            Arc::clone(&pipeline),
            uplink_rx,
            downlink_tx,
            shutdown_rx,
            activity,
        );

        let (mut server_stream, _) = listener.accept().await.unwrap();

        // 1. Send a 24 kHz 20ms PCM16 downlink frame (480 samples = 960 bytes) from Gateway IPC -> bridge
        let pcm_samples: Vec<i16> = (0..480)
            .map(|i| ((i as f32 * 0.1).sin() * 14_000.0) as i16)
            .collect();
        let mut pcm_bytes = Vec::with_capacity(960);
        for s in pcm_samples {
            pcm_bytes.extend_from_slice(&s.to_le_bytes());
        }
        let raw_down = VoiceV4Frame {
            kind: FrameKind::Downlink,
            codec: AudioCodecId::PcmS16Le,
            flags: xopc_voice_media::XOP4_FLAG_START,
            connection_epoch: 3,
            duration_ms: 20,
            stream_id: 9,
            seq: 17,
            timestamp_ms: 340,
            payload: pcm_bytes,
        }
        .encode()
        .unwrap();
        server_stream
            .write_all(&(raw_down.len() as u32).to_be_bytes())
            .await
            .unwrap();
        server_stream.write_all(&raw_down).await.unwrap();

        let encoded_down = tokio::time::timeout(Duration::from_secs(2), downlink_rx.recv())
            .await
            .unwrap()
            .unwrap();
        let decoded_down =
            VoiceV4Frame::decode(&encoded_down, Some(FrameKind::Downlink)).unwrap();
        assert_eq!(decoded_down.codec, AudioCodecId::Opus);
        assert_eq!(decoded_down.connection_epoch, 3);
        assert_eq!(decoded_down.stream_id, 9);
        assert_eq!(decoded_down.seq, 17);
        assert_eq!(decoded_down.timestamp_ms, 340);
        assert_ne!(decoded_down.flags & xopc_voice_media::XOP4_FLAG_START, 0);

        // 2. Push two uplink frames with a gap (seq 1 then seq 3) and verify daemon stats record loss!
        for (seq, ts) in [(1u32, 20u32), (3u32, 60u32)] {
            let up = VoiceV4Frame {
                kind: FrameKind::Uplink,
                codec: AudioCodecId::Opus,
                flags: 0,
                connection_epoch: 3,
                duration_ms: 20,
                stream_id: 1,
                seq,
                timestamp_ms: ts,
                payload: vec![0xfc, 1, 2, 3],
            }
            .encode()
            .unwrap();
            uplink_tx.send(up).await.unwrap();
            let mut len_buf = [0u8; 4];
            server_stream.read_exact(&mut len_buf).await.unwrap();
            let len = u32::from_be_bytes(len_buf) as usize;
            let mut body = vec![0u8; len];
            server_stream.read_exact(&mut body).await.unwrap();
        }

        let stats = pipeline.lock().unwrap().stats();
        assert!(
            stats.packet_loss_pct > 30.0,
            "expected uplink stats to record ~33% loss, got {}",
            stats.packet_loss_pct
        );

        let _ = shutdown_tx.send(true);
        let _ = mgr;
        let _ = std::fs::remove_file(&sock_path);
    }
}
