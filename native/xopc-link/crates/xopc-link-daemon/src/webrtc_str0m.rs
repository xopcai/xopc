use std::{
    io::ErrorKind,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use str0m::{
    Candidate, Event, Input, Output, Rtc,
    change::SdpOffer,
    media::{Frequency, MediaKind, MediaTime, Mid},
    net::{Protocol, Receive},
};
use tokio::{
    net::UdpSocket,
    sync::{mpsc, oneshot, watch},
};
use tracing::{debug, info, warn};
use xopc_voice_media::{
    AudioCodecId, FrameKind, VoiceV4Frame, XOP4_FLAG_HAS_FEC, XOP4_FLAG_START,
};

const MAX_UDP_PACKET_BYTES: usize = 2_048;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcSignalPayload {
    pub kind: String, // "offer" | "answer" | "candidate"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sdp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub candidate: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sdp_mid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sdp_m_line_index: Option<u32>,
}

enum SignalCmd {
    Apply {
        signal: WebRtcSignalPayload,
        reply_tx: oneshot::Sender<Result<Option<WebRtcSignalPayload>>>,
    },
    UpdateEpoch(u16),
}

/// Pure-Rust `str0m` Sans-I/O WebRTC session serving Web / Electron browsers with
/// native SRTP + Opus audio (and reserving video negotiation for M4 Live Vision).
pub struct Str0mWebRtcSession {
    signal_tx: mpsc::Sender<SignalCmd>,
    shutdown_tx: watch::Sender<bool>,
}

/// Discovers reachable local non-loopback IPv4 interface addresses via non-sending UDP route
/// probes (LAN default route + Tailscale CGNAT route), always appending `127.0.0.1` fallback.
fn discover_local_ipv4_addrs() -> Vec<Ipv4Addr> {
    let mut addrs = Vec::new();
    for probe_target in ["1.1.1.1:80", "8.8.8.8:80", "100.100.100.100:80"] {
        if let Ok(sock) = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
            && sock.connect(probe_target).is_ok()
            && let Ok(SocketAddr::V4(local_v4)) = sock.local_addr()
        {
            let ip = *local_v4.ip();
            if !ip.is_unspecified() && !ip.is_loopback() && !addrs.contains(&ip) {
                addrs.push(ip);
            }
        }
    }
    if !addrs.contains(&Ipv4Addr::LOCALHOST) {
        addrs.push(Ipv4Addr::LOCALHOST);
    }
    addrs
}

fn is_tailscale_cgnat(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    octets[0] == 100 && (octets[1] & 0xC0) == 64
}

/// Maps an incoming packet on a `0.0.0.0:<port>` socket to the matching registered host candidate
/// `SocketAddr` so str0m's ICE agent accepts STUN checks from localhost, LAN, and Tailscale peers.
fn resolve_receive_destination(source: SocketAddr, host_addrs: &[SocketAddr]) -> SocketAddr {
    if source.ip().is_loopback() {
        if let Some(lo) = host_addrs.iter().find(|a| a.ip().is_loopback()) {
            return *lo;
        }
    }
    if let IpAddr::V4(src_v4) = source.ip() {
        if let Some(exact) = host_addrs.iter().find(|a| a.ip() == IpAddr::V4(src_v4)) {
            return *exact;
        }
        if is_tailscale_cgnat(src_v4) {
            if let Some(ts) = host_addrs.iter().find(|a| match a.ip() {
                IpAddr::V4(v4) => is_tailscale_cgnat(v4),
                IpAddr::V6(_) => false,
            }) {
                return *ts;
            }
        }
        let src_octets = src_v4.octets();
        if let Some(same_subnet) = host_addrs.iter().find(|a| match a.ip() {
            IpAddr::V4(v4) => {
                let o = v4.octets();
                !v4.is_loopback() && o[0] == src_octets[0] && o[1] == src_octets[1] && o[2] == src_octets[2]
            }
            IpAddr::V6(_) => false,
        }) {
            return *same_subnet;
        }
    }
    host_addrs
        .iter()
        .find(|a| !a.ip().is_loopback())
        .copied()
        .unwrap_or(host_addrs[0])
}

impl Str0mWebRtcSession {
    pub async fn start(
        session_id: String,
        initial_epoch: u16,
        uplink_tx: mpsc::Sender<Vec<u8>>,
        mut downlink_rx: mpsc::Receiver<Vec<u8>>,
    ) -> Result<Self> {
        let udp = UdpSocket::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0))
            .await
            .context("failed binding UDP socket for str0m WebRTC")?;
        let bound_addr = udp.local_addr()?;
        let port = bound_addr.port();

        let mut rtc = Rtc::builder().build(Instant::now());
        let mut host_addrs = Vec::new();
        for ip in discover_local_ipv4_addrs() {
            let candidate_addr = SocketAddr::new(IpAddr::V4(ip), port);
            if let Ok(candidate) = Candidate::host(candidate_addr, Protocol::Udp) {
                rtc.add_local_candidate(candidate);
                host_addrs.push(candidate_addr);
            }
        }
        if host_addrs.is_empty() {
            let fallback = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
            rtc.add_local_candidate(
                Candidate::host(fallback, Protocol::Udp)
                    .context("failed adding fallback host ICE candidate")?,
            );
            host_addrs.push(fallback);
        }

        let (signal_tx, mut signal_rx) = mpsc::channel::<SignalCmd>(16);
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

        info!(%session_id, %bound_addr, ?host_addrs, "str0m WebRTC voice endpoint bound");

        tokio::spawn(async move {
            let mut buf = vec![0u8; MAX_UDP_PACKET_BYTES];
            let mut audio_mid: Option<Mid> = None;
            let mut connection_epoch = initial_epoch;
            let mut uplink_seq: u32 = 0;

            loop {
                // Drain all pending Sans-I/O outputs before waiting on next timer / IO event.
                let next_timeout = loop {
                    match rtc.poll_output() {
                        Ok(Output::Timeout(instant)) => break instant,
                        Ok(Output::Transmit(tx)) => {
                            if let Err(err) = udp.send_to(&tx.contents, tx.destination).await {
                                debug!(%session_id, %err, "str0m UDP transmit failed");
                            }
                        }
                        Ok(Output::Event(event)) => match event {
                            Event::MediaAdded(media) => {
                                if media.kind == MediaKind::Audio {
                                    audio_mid = Some(media.mid);
                                    info!(%session_id, mid = ?media.mid, "str0m audio media track added");
                                }
                            }
                            Event::MediaData(data) => {
                                if audio_mid == Some(data.mid) && !data.data.is_empty() {
                                    uplink_seq = uplink_seq.saturating_add(1).max(1);
                                    let timestamp_ms =
                                        data.time.rebase(Frequency::MILLIS).numer() as u32;
                                    let is_start =
                                        uplink_seq == 1 || data.audio_start_of_talk_spurt;
                                    let frame = VoiceV4Frame {
                                        kind: FrameKind::Uplink,
                                        codec: AudioCodecId::Opus,
                                        flags: if is_start {
                                            XOP4_FLAG_START | XOP4_FLAG_HAS_FEC
                                        } else {
                                            XOP4_FLAG_HAS_FEC
                                        },
                                        connection_epoch,
                                        duration_ms: 20,
                                        stream_id: 1,
                                        seq: uplink_seq,
                                        timestamp_ms,
                                        payload: data.data.to_vec(),
                                    };
                                    if let Ok(encoded) = frame.encode() {
                                        let _ = uplink_tx.try_send(encoded);
                                    }
                                }
                            }
                            Event::IceConnectionStateChange(state) => {
                                debug!(%session_id, ?state, "str0m ICE state changed");
                            }
                            Event::Connected => {
                                info!(%session_id, "str0m WebRTC peer connected");
                            }
                            _ => {}
                        },
                        Err(err) => {
                            warn!(%session_id, %err, "str0m poll_output error");
                            return;
                        }
                    }
                };

                let sleep_dur = next_timeout
                    .checked_duration_since(Instant::now())
                    .unwrap_or(Duration::from_millis(1))
                    .min(Duration::from_millis(250));

                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        break;
                    }
                    _ = tokio::time::sleep(sleep_dur) => {
                        let _ = rtc.handle_input(Input::Timeout(Instant::now()));
                    }
                    recv_res = udp.recv_from(&mut buf) => {
                        match recv_res {
                            Ok((n, source)) => {
                                if let Ok(contents) = (&buf[..n]).try_into() {
                                    let destination = resolve_receive_destination(source, &host_addrs);
                                    let input = Input::Receive(
                                        Instant::now(),
                                        Receive {
                                            proto: Protocol::Udp,
                                            source,
                                            destination,
                                            contents,
                                        },
                                    );
                                    if let Err(err) = rtc.handle_input(input) {
                                        debug!(%session_id, %err, "str0m handle_input error");
                                    }
                                }
                            }
                            Err(err)
                                if matches!(
                                    err.kind(),
                                    ErrorKind::WouldBlock
                                        | ErrorKind::ConnectionReset
                                        | ErrorKind::Interrupted
                                ) =>
                            {
                                debug!(%session_id, %err, "transient str0m UDP recv error; continuing");
                                continue;
                            }
                            Err(err) => {
                                warn!(%session_id, %err, "str0m UDP recv error");
                                break;
                            }
                        }
                    }
                    maybe_cmd = signal_rx.recv() => {
                        let Some(cmd) = maybe_cmd else { break; };
                        match cmd {
                            SignalCmd::UpdateEpoch(epoch) => {
                                connection_epoch = epoch;
                            }
                            SignalCmd::Apply { signal, reply_tx } => {
                                let res = apply_signal(&mut rtc, &signal);
                                let _ = reply_tx.send(res);
                            }
                        }
                    }
                    maybe_down = downlink_rx.recv() => {
                        let Some(raw) = maybe_down else { break; };
                        if let Some(mid) = audio_mid
                            && let Ok(frame) = VoiceV4Frame::decode(&raw, Some(FrameKind::Downlink))
                            && frame.codec == AudioCodecId::Opus
                            && !frame.payload.is_empty()
                            && let Some(writer) = rtc.writer(mid)
                        {
                            let pt = writer.payload_params().next().map(|p| p.pt());
                            if let Some(pt) = pt {
                                let now = Instant::now();
                                // Opus RTP clock is always 48 kHz -> 48 ticks per ms.
                                let media_time = MediaTime::new(
                                    (frame.timestamp_ms as u64).saturating_mul(48),
                                    Frequency::FORTY_EIGHT_KHZ,
                                );
                                let is_start = (frame.flags & XOP4_FLAG_START) != 0;
                                if let Err(err) = writer
                                    .start_of_talkspurt(is_start)
                                    .write(pt, now, media_time, frame.payload)
                                {
                                    debug!(%session_id, %err, "str0m audio write failed");
                                }
                            }
                        }
                    }
                }
            }

            rtc.disconnect();
            info!(%session_id, "str0m WebRTC voice session closed");
        });

        Ok(Self {
            signal_tx,
            shutdown_tx,
        })
    }

    pub async fn apply_signal(
        &self,
        signal: WebRtcSignalPayload,
    ) -> Result<Option<WebRtcSignalPayload>> {
        let (reply_tx, reply_rx) = oneshot::channel();
        self.signal_tx
            .send(SignalCmd::Apply { signal, reply_tx })
            .await
            .map_err(|_| anyhow::anyhow!("str0m session closed"))?;
        reply_rx
            .await
            .map_err(|_| anyhow::anyhow!("str0m session reply dropped"))?
    }

    pub async fn update_epoch(&self, next_epoch: u16) {
        let _ = self.signal_tx.send(SignalCmd::UpdateEpoch(next_epoch)).await;
    }

    pub fn close(&self) {
        let _ = self.shutdown_tx.send(true);
    }
}

fn apply_signal(rtc: &mut Rtc, signal: &WebRtcSignalPayload) -> Result<Option<WebRtcSignalPayload>> {
    match signal.kind.as_str() {
        "offer" => {
            let sdp = signal
                .sdp
                .as_deref()
                .ok_or_else(|| anyhow::anyhow!("missing sdp in offer"))?;
            let offer = SdpOffer::from_sdp_string(sdp).context("invalid SDP offer")?;
            let answer = rtc
                .sdp_api()
                .accept_offer(offer)
                .context("str0m rejected SDP offer")?;
            Ok(Some(WebRtcSignalPayload {
                kind: "answer".to_string(),
                sdp: Some(answer.to_sdp_string()),
                candidate: None,
                sdp_mid: None,
                sdp_m_line_index: None,
            }))
        }
        "candidate" => {
            if let Some(cand_str) = signal.candidate.as_deref()
                && !cand_str.trim().is_empty()
                && let Ok(cand) = Candidate::from_sdp_string(cand_str)
            {
                rtc.add_remote_candidate(cand);
            }
            Ok(None)
        }
        other => bail!("unsupported WebRTC signal kind: {other}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discover_local_ipv4_always_includes_loopback_and_resolves_destinations() {
        let ips = discover_local_ipv4_addrs();
        assert!(ips.contains(&Ipv4Addr::LOCALHOST));

        let lan: SocketAddr = "192.168.1.42:55000".parse().unwrap();
        let ts: SocketAddr = "100.88.1.9:55000".parse().unwrap();
        let lo: SocketAddr = "127.0.0.1:55000".parse().unwrap();
        let candidates = vec![lan, ts, lo];

        assert_eq!(
            resolve_receive_destination("127.0.0.1:12345".parse().unwrap(), &candidates),
            lo
        );
        assert_eq!(
            resolve_receive_destination("192.168.1.99:12345".parse().unwrap(), &candidates),
            lan
        );
        assert_eq!(
            resolve_receive_destination("100.64.5.6:12345".parse().unwrap(), &candidates),
            ts
        );
        // External/NAT peer falls back to primary non-loopback candidate
        assert_eq!(
            resolve_receive_destination("203.0.113.10:12345".parse().unwrap(), &candidates),
            lan
        );
    }

    #[test]
    fn rtp_media_time_scales_between_ms_and_48khz_without_drift() {
        let ts_ms: u32 = 12_340;
        let mt = MediaTime::new((ts_ms as u64).saturating_mul(48), Frequency::FORTY_EIGHT_KHZ);
        assert_eq!(mt.rebase(Frequency::MILLIS).numer() as u32, ts_ms);
    }
}
