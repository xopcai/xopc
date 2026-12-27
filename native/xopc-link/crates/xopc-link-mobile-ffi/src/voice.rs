use std::{
    collections::HashMap,
    ffi::{CStr, CString},
    net::SocketAddr,
    os::raw::c_char,
    panic::{AssertUnwindSafe, catch_unwind},
    ptr,
    sync::{
        Arc, LazyLock, Mutex, Weak,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result};
use iroh::{EndpointAddr, EndpointId, RelayUrl, TransportAddr};
use serde::Deserialize;
use url::Url;
use xopc_link_core::VoiceClientMediaChannel;
use xopc_voice_media::{AudioCodecId, OpusConfig, VoiceMediaPipeline};

use crate::{ClientRuntime, XopcLinkHandle, json_err_string, lookup_handle};

const OPEN_VOICE_TIMEOUT: Duration = Duration::from_secs(10);

/// Opaque FFI handle for a Voice Protocol v4 QUIC-Opus media session.
pub struct XopcVoiceHandle {
    _private: [u8; 0],
}

struct VoiceSessionEntry {
    parent: Weak<ClientRuntime>,
    channel: VoiceClientMediaChannel,
    pipeline: Mutex<VoiceMediaPipeline>,
}

static NEXT_VOICE_HANDLE_ID: AtomicUsize = AtomicUsize::new(1);
static VOICE_HANDLES: LazyLock<Mutex<HashMap<usize, Arc<VoiceSessionEntry>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn insert_voice_handle(entry: VoiceSessionEntry) -> *mut XopcVoiceHandle {
    let arc = Arc::new(entry);
    let mut table = VOICE_HANDLES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    loop {
        let id = NEXT_VOICE_HANDLE_ID.fetch_add(1, Ordering::Relaxed);
        if id == 0 || table.contains_key(&id) {
            continue;
        }
        table.insert(id, arc);
        return ptr::without_provenance_mut(id);
    }
}

fn lookup_voice_handle(handle: *mut XopcVoiceHandle) -> Result<Arc<VoiceSessionEntry>> {
    if handle.is_null() {
        anyhow::bail!("null XopcVoiceHandle");
    }
    let id = handle.addr();
    let table = VOICE_HANDLES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    table
        .get(&id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("invalid or closed XopcVoiceHandle"))
}

fn remove_voice_handle_by_id(id: usize) -> Option<Arc<VoiceSessionEntry>> {
    let mut table = VOICE_HANDLES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    table.remove(&id)
}

fn remove_voice_handle(handle: *mut XopcVoiceHandle) -> Option<(usize, Arc<VoiceSessionEntry>)> {
    if handle.is_null() {
        return None;
    }
    let id = handle.addr();
    remove_voice_handle_by_id(id).map(|entry| (id, entry))
}

pub(crate) fn close_voice_handles_by_id(ids: &[usize]) {
    for &id in ids {
        if let Some(entry) = remove_voice_handle_by_id(id) {
            entry.channel.close();
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenVoiceConfig {
    peer_endpoint_id: String,
    #[serde(default)]
    relay_url: Option<String>,
    #[serde(default)]
    direct_addrs: Vec<String>,
    session_id: String,
    media_token: String,
    #[serde(default = "default_epoch")]
    connection_epoch: u16,
    #[serde(default = "default_rate_in")]
    sample_rate_in: u32,
    #[serde(default = "default_rate_out")]
    sample_rate_out: u32,
    #[serde(default)]
    codec: Option<String>,
    #[serde(default)]
    opus: Option<OpusConfig>,
}

fn default_epoch() -> u16 {
    1
}
fn default_rate_in() -> u32 {
    16_000
}
fn default_rate_out() -> u32 {
    24_000
}

fn write_c_string(out: *mut *mut c_char, value: String) {
    if out.is_null() {
        return;
    }
    let cstr = CString::new(value)
        .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"interior NUL"}"#).unwrap());
    unsafe { *out = cstr.into_raw() };
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn parse_peer_addr(cfg: &OpenVoiceConfig) -> Result<EndpointAddr> {
    let endpoint_id: EndpointId = cfg
        .peer_endpoint_id
        .trim()
        .parse()
        .context("invalid peerEndpointId")?;
    let mut addrs = Vec::new();
    if let Some(raw_relay) = &cfg.relay_url
        && !raw_relay.trim().is_empty()
    {
        let parsed_url = Url::parse(raw_relay.trim()).context("invalid relayUrl")?;
        let relay: RelayUrl = parsed_url.into();
        addrs.push(TransportAddr::Relay(relay));
    }
    for raw_addr in &cfg.direct_addrs {
        if let Ok(sock) = raw_addr.trim().parse::<SocketAddr>() {
            addrs.push(TransportAddr::Ip(sock));
        }
    }
    Ok(EndpointAddr::from_parts(endpoint_id, addrs))
}

/// Opens a Voice Protocol v4 QUIC-Opus media session on an existing `XopcLinkHandle`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_voice_open(
    link_handle: *mut XopcLinkHandle,
    config_json: *const c_char,
    out_result_json: *mut *mut c_char,
) -> *mut XopcVoiceHandle {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<*mut XopcVoiceHandle> {
        let runtime = lookup_handle(link_handle)?;
        if config_json.is_null() {
            anyhow::bail!("null config_json");
        }
        let raw = unsafe { CStr::from_ptr(config_json) }
            .to_str()
            .context("config_json is not valid UTF-8")?;
        let cfg: OpenVoiceConfig =
            serde_json::from_str(raw).context("failed parsing OpenVoiceConfig JSON")?;
        let peer_addr = parse_peer_addr(&cfg)?;

        let codec_id = match cfg.codec.as_deref() {
            Some("pcm_s16le") => AudioCodecId::PcmS16Le,
            _ => AudioCodecId::Opus,
        };
        let pipeline = VoiceMediaPipeline::new(
            cfg.connection_epoch.max(1),
            codec_id,
            cfg.sample_rate_in,
            16_000,
            cfg.sample_rate_out,
            cfg.opus.as_ref(),
        )?;

        let channel = runtime.rt().block_on(async {
            tokio::time::timeout(
                OPEN_VOICE_TIMEOUT,
                runtime.client.open_voice_media(
                    peer_addr,
                    cfg.session_id.clone(),
                    cfg.media_token.clone(),
                ),
            )
            .await
            .context("timed out opening QUIC voice media channel")?
        })?;

        let datagram = channel.is_datagram();
        let session_tag = channel.session_tag();
        let handle = insert_voice_handle(VoiceSessionEntry {
            parent: Arc::downgrade(&runtime),
            channel,
            pipeline: Mutex::new(pipeline),
        });
        if !runtime.register_voice_handle(handle.addr()) {
            if let Some((_, entry)) = remove_voice_handle(handle) {
                entry.channel.close();
            }
            anyhow::bail!("XopcLinkHandle is closing");
        }
        write_c_string(
            out_result_json,
            serde_json::json!({
                "ok": true,
                "datagram": datagram,
                "sessionTag": session_tag,
            })
            .to_string(),
        );
        Ok(handle)
    }));

    match outcome {
        Ok(Ok(handle)) => handle,
        Ok(Err(err)) => {
            write_c_string(out_result_json, json_err_string(&err.to_string()));
            ptr::null_mut()
        }
        Err(_) => {
            write_c_string(out_result_json, json_err_string("panic in xopc_voice_open"));
            ptr::null_mut()
        }
    }
}

/// Encodes one 20ms PCM16 capture frame (FIR resample + Opus DTX/FEC) and transmits over QUIC.
/// Returns: `0` = sent, `1` = DTX suppressed, `<0` = error.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_voice_push_capture_pcm(
    voice_handle: *mut XopcVoiceHandle,
    stream_id: u32,
    pcm_samples: *const i16,
    sample_count: usize,
    flags: u8,
    timestamp_ms: u32,
) -> i32 {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<i32> {
        let entry = lookup_voice_handle(voice_handle)?;
        if pcm_samples.is_null() || sample_count == 0 {
            anyhow::bail!("invalid capture PCM buffer");
        }
        let pcm = unsafe { std::slice::from_raw_parts(pcm_samples, sample_count) };
        let (encoded, dtx) = {
            let mut pipe = entry
                .pipeline
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            pipe.encode_uplink_20ms(stream_id.max(1), pcm, flags, timestamp_ms)?
        };
        entry.channel.try_send_uplink(encoded)?;
        Ok(if dtx { 1 } else { 0 })
    }));
    match outcome {
        Ok(Ok(code)) => code,
        _ => -1,
    }
}

/// Drains incoming QUIC downlink frames into the adaptive jitter buffer and outputs one 20ms PCM16 frame.
/// Returns samples written (>= 0) or `<0` on error.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_voice_poll_playback_pcm(
    voice_handle: *mut XopcVoiceHandle,
    out_pcm_buffer: *mut i16,
    expected_samples: usize,
    out_stream_id: *mut u32,
    out_played_ms: *mut u32,
    out_state: *mut u8,
) -> i32 {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<i32> {
        let entry = lookup_voice_handle(voice_handle)?;
        if out_pcm_buffer.is_null() || expected_samples == 0 {
            anyhow::bail!("invalid playback PCM buffer");
        }
        let out_slice = unsafe { std::slice::from_raw_parts_mut(out_pcm_buffer, expected_samples) };
        let mut pipe = entry
            .pipeline
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        // Drain all arrived QUIC downlink frames into the jitter buffer before polling playout.
        let now_ms = now_unix_ms();
        while let Some(raw) = entry.channel.try_recv_downlink() {
            let _ = pipe.push_downlink_bytes(&raw, now_ms);
        }
        if let Some(rtt) = entry.channel.path_snapshot().rtt_ms {
            pipe.set_rtt_ms(rtt as f64);
        }

        let res = pipe.poll_playback_20ms(out_slice);
        if !out_stream_id.is_null() {
            unsafe { *out_stream_id = res.stream_id };
        }
        if !out_played_ms.is_null() {
            unsafe { *out_played_ms = res.played_ms };
        }
        if !out_state.is_null() {
            unsafe { *out_state = res.state as u8 };
        }
        Ok(res.samples_written as i32)
    }));
    match outcome {
        Ok(Ok(samples)) => samples,
        _ => -1,
    }
}

/// Immediately triggers a pop-free cosine fade-out (e.g., 15ms) on local barge-in and returns played ms.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_voice_barge_in_fade(
    voice_handle: *mut XopcVoiceHandle,
    stream_id: u32,
    fade_ms: u16,
) -> u32 {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<u32> {
        let entry = lookup_voice_handle(voice_handle)?;
        let mut pipe = entry
            .pipeline
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Ok(pipe.barge_in_fade(stream_id, fade_ms))
    }));
    outcome.ok().and_then(Result::ok).unwrap_or(0)
}

/// Advances the active media epoch on `session.resume` without tearing down the audio pipeline.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_voice_update_epoch(
    voice_handle: *mut XopcVoiceHandle,
    new_connection_epoch: u16,
) -> i32 {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<i32> {
        let entry = lookup_voice_handle(voice_handle)?;
        let mut pipe = entry
            .pipeline
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        pipe.update_epoch(new_connection_epoch.max(1));
        Ok(0)
    }));
    match outcome {
        Ok(Ok(code)) => code,
        _ => -1,
    }
}

/// Returns a newly allocated JSON C-string of current media stats (`xopc_link_string_free` to free).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_voice_get_stats_json(
    voice_handle: *mut XopcVoiceHandle,
) -> *mut c_char {
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<String> {
        let entry = lookup_voice_handle(voice_handle)?;
        let stats = {
            let pipe = entry
                .pipeline
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            pipe.stats()
        };
        let path = entry.channel.path_snapshot();
        Ok(serde_json::json!({
            "ok": true,
            "datagram": entry.channel.is_datagram(),
            "pathKind": path.selected_kind,
            "stats": stats,
        })
        .to_string())
    }));
    let text = match outcome {
        Ok(Ok(s)) => s,
        Ok(Err(err)) => json_err_string(&err.to_string()),
        Err(_) => json_err_string("panic in xopc_voice_get_stats_json"),
    };
    CString::new(text)
        .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"interior NUL"}"#).unwrap())
        .into_raw()
}

/// Closes and frees a `XopcVoiceHandle`. Double-close is a safe no-op.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn xopc_voice_close(voice_handle: *mut XopcVoiceHandle) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if let Some((id, entry)) = remove_voice_handle(voice_handle) {
            if let Some(parent) = entry.parent.upgrade() {
                parent.unregister_voice_handle(id);
            }
            entry.channel.close();
        }
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{xopc_link_client_close, xopc_link_client_start, xopc_link_string_free};
    use xopc_link_core::{LinkEndpointConfig, XopcLinkServer};

    fn take_c_str(ptr: *mut c_char) -> String {
        assert!(!ptr.is_null());
        let s = unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned();
        unsafe { xopc_link_string_free(ptr) };
        s
    }

    #[test]
    fn ffi_voice_open_push_poll_fade_stats_and_close_roundtrip() {
        let cfg = CString::new(r#"{"disableRelays":true}"#).unwrap();
        let mut start_out = ptr::null_mut();
        let link = unsafe { xopc_link_client_start(cfg.as_ptr(), &mut start_out) };
        assert!(!link.is_null());
        let start_json: serde_json::Value = serde_json::from_str(&take_c_str(start_out)).unwrap();
        let client_id: EndpointId = start_json["clientEndpointId"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap();

        let rt = tokio::runtime::Runtime::new().unwrap();
        let (server, server_addr, mut reg) = rt.block_on(async {
            let server = XopcLinkServer::start_with_allowed_peers(
                LinkEndpointConfig::random_local_only(vec![]),
                "127.0.0.1:18790".parse().unwrap(),
                [client_id],
            )
            .await
            .unwrap();
            let reg = server
                .voice_registry()
                .register_session("ffi-voice-1".into(), "t".repeat(32))
                .unwrap();
            let addr = server.endpoint_addr();
            (server, addr, reg)
        });

        let direct_addrs: Vec<String> = server_addr
            .ip_addrs()
            .map(|a| a.to_string())
            .collect();
        let open_cfg = CString::new(
            serde_json::json!({
                "peerEndpointId": server_addr.id.to_string(),
                "directAddrs": direct_addrs,
                "sessionId": "ffi-voice-1",
                "mediaToken": "t".repeat(32),
                "connectionEpoch": 1,
                "sampleRateIn": 16000,
                "sampleRateOut": 24000,
                "codec": "opus",
                "opus": { "sampleRate": 24000, "channels": 1, "uplinkBitrateBps": 24000, "downlinkBitrateBps": 32000, "dtx": false, "inbandFec": true }
            })
            .to_string(),
        )
        .unwrap();

        let mut open_out = ptr::null_mut();
        let voice = unsafe { xopc_voice_open(link, open_cfg.as_ptr(), &mut open_out) };
        let open_json: serde_json::Value = serde_json::from_str(&take_c_str(open_out)).unwrap();
        assert_eq!(open_json["ok"], true, "voice open failed: {open_json}");
        assert!(!voice.is_null());

        // Push one 20ms capture frame (320 samples @ 16kHz) -> verify server receives XOP4 Opus frame
        let pcm_up: Vec<i16> = (0..320).map(|i| ((i as f32 * 0.1).sin() * 12_000.0) as i16).collect();
        let push_rc = unsafe { xopc_voice_push_capture_pcm(voice, 1, pcm_up.as_ptr(), pcm_up.len(), 1, 20) };
        assert!(push_rc >= 0);

        let received = rt.block_on(async {
            tokio::time::timeout(Duration::from_secs(3), reg.uplink_rx.recv())
                .await
                .unwrap()
                .unwrap()
        });
        assert!(xopc_voice_media::is_xop4_frame(&received));

        // Update epoch, check fade, read stats, and close cleanly
        assert_eq!(unsafe { xopc_voice_update_epoch(voice, 2) }, 0);
        let _played = unsafe { xopc_voice_barge_in_fade(voice, 1, 15) };
        let stats_json: serde_json::Value =
            serde_json::from_str(&take_c_str(unsafe { xopc_voice_get_stats_json(voice) })).unwrap();
        assert_eq!(stats_json["ok"], true);

        unsafe { xopc_voice_close(voice) };
        unsafe { xopc_voice_close(voice) }; // double-close safe
        unsafe { xopc_link_client_close(link) };
        rt.block_on(async { server.shutdown().await.unwrap() });
    }

    #[test]
    fn ffi_link_client_close_closes_child_voice_handles_without_leaking_or_stalling() {
        let cfg = CString::new(r#"{"disableRelays":true}"#).unwrap();
        let mut start_out = ptr::null_mut();
        let link = unsafe { xopc_link_client_start(cfg.as_ptr(), &mut start_out) };
        assert!(!link.is_null());
        let start_json: serde_json::Value = serde_json::from_str(&take_c_str(start_out)).unwrap();
        let client_id: EndpointId = start_json["clientEndpointId"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap();

        let rt = tokio::runtime::Runtime::new().unwrap();
        let (server, server_addr, _reg) = rt.block_on(async {
            let server = XopcLinkServer::start_with_allowed_peers(
                LinkEndpointConfig::random_local_only(vec![]),
                "127.0.0.1:18790".parse().unwrap(),
                [client_id],
            )
            .await
            .unwrap();
            let reg = server
                .voice_registry()
                .register_session("ffi-voice-child-close".into(), "z".repeat(32))
                .unwrap();
            let addr = server.endpoint_addr();
            (server, addr, reg)
        });

        let direct_addrs: Vec<String> = server_addr
            .ip_addrs()
            .map(|a| a.to_string())
            .collect();
        let open_cfg = CString::new(
            serde_json::json!({
                "peerEndpointId": server_addr.id.to_string(),
                "directAddrs": direct_addrs,
                "sessionId": "ffi-voice-child-close",
                "mediaToken": "z".repeat(32),
                "connectionEpoch": 1,
                "sampleRateIn": 16000,
                "sampleRateOut": 24000,
                "codec": "opus",
            })
            .to_string(),
        )
        .unwrap();

        let mut open_out = ptr::null_mut();
        let voice = unsafe { xopc_voice_open(link, open_cfg.as_ptr(), &mut open_out) };
        let open_json: serde_json::Value = serde_json::from_str(&take_c_str(open_out)).unwrap();
        assert_eq!(open_json["ok"], true);
        assert!(!voice.is_null());

        // Close parent link handle directly WITHOUT closing voice handle first.
        let started = std::time::Instant::now();
        unsafe { xopc_link_client_close(link) };
        assert!(
            started.elapsed() < Duration::from_millis(1_500),
            "closing parent link handle stalled for {:?}",
            started.elapsed()
        );

        // Child voice handle must already be closed & removed from VOICE_HANDLES.
        let stats_after: serde_json::Value =
            serde_json::from_str(&take_c_str(unsafe { xopc_voice_get_stats_json(voice) })).unwrap();
        assert_eq!(stats_after["ok"], false);

        // Calling xopc_voice_close afterwards must remain a safe no-op.
        unsafe { xopc_voice_close(voice) };
        rt.block_on(async { server.shutdown().await.unwrap() });
    }
}
