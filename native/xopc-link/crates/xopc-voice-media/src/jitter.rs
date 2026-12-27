use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::{
    codec::AudioCodec,
    frame::{VoiceV4Frame, XOP4_FLAG_DTX, XOP4_FLAG_HAS_FEC},
};

const FRAME_DURATION_MS: u32 = 20;
const MIN_TARGET_JITTER_MS: u32 = 20;
const MAX_TARGET_JITTER_MS: u32 = 160;
const MAX_CONSECUTIVE_PLC_FRAMES: u32 = 5; // 100 ms max concealment before decaying to silence
const MAX_BUFFERED_FRAMES: usize = 64; // 1.28 s safety ceiling

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u8)]
pub enum PlaybackPollState {
    Silence = 0,
    Audio = 1,
    PlcConcealed = 2,
    FadingOut = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlaybackPollResult {
    pub state: PlaybackPollState,
    pub stream_id: u32,
    pub played_ms: u32,
    pub samples_written: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceMediaStats {
    pub rtt_ms: f64,
    pub jitter_ms: f64,
    pub packet_loss_pct: f64,
    pub plc_rate_pct: f64,
    pub target_jitter_ms: u32,
    pub queued_frames: usize,
    pub underrun_count: u64,
    pub fec_recovered_count: u64,
    pub plc_frames: u64,
    pub frames_played: u64,
    pub level: String,
}

struct QueuedFrame {
    frame: VoiceV4Frame,
}

/// NetEQ-inspired adaptive jitter buffer with RFC 3550 jitter estimation,
/// dynamic 20–160 ms target depth, In-Band FEC recovery, Opus PLC concealment,
/// smooth overlap-add catch-up time-scaling, and 15 ms cosine barge-in fade-out.
pub struct AdaptiveJitterBuffer {
    connection_epoch: u16,
    queue: BTreeMap<u32, QueuedFrame>,
    active_stream_id: u32,
    next_play_seq: Option<u32>,
    priming: bool,
    target_jitter_ms: u32,
    jitter_estimate_ms: f64,
    rtt_ms: f64,
    last_arrival_ms: Option<u64>,
    last_frame_ts_ms: Option<u32>,
    last_arrival_stream_id: u32,
    consecutive_plc: u32,
    played_ms_for_stream: u32,

    // Counters for quality & SLA reporting
    packets_received: u64,
    packets_expected_total: u64,
    highest_seq_seen: Option<u32>,
    frames_played: u64,
    plc_frames: u64,
    fec_recovered_count: u64,
    underrun_count: u64,

    // Pop-free barge-in fade-out state
    fade_samples_remaining: usize,
    fade_samples_total: usize,
    fade_offset: usize,
    fade_start_sample: f32,
    last_output_tail: Vec<i16>,
}

impl AdaptiveJitterBuffer {
    pub fn new(connection_epoch: u16) -> Self {
        Self {
            connection_epoch,
            queue: BTreeMap::new(),
            active_stream_id: 0,
            next_play_seq: None,
            priming: true,
            target_jitter_ms: 40,
            jitter_estimate_ms: 0.0,
            rtt_ms: 0.0,
            last_arrival_ms: None,
            last_frame_ts_ms: None,
            last_arrival_stream_id: 0,
            consecutive_plc: 0,
            played_ms_for_stream: 0,
            packets_received: 0,
            packets_expected_total: 0,
            highest_seq_seen: None,
            frames_played: 0,
            plc_frames: 0,
            fec_recovered_count: 0,
            underrun_count: 0,
            fade_samples_remaining: 0,
            fade_samples_total: 0,
            fade_offset: 0,
            fade_start_sample: 0.0,
            last_output_tail: Vec::new(),
        }
    }

    pub fn update_epoch(&mut self, next_epoch: u16) {
        self.connection_epoch = next_epoch;
        self.queue.clear();
        self.next_play_seq = None;
        self.highest_seq_seen = None;
        self.priming = true;
        self.consecutive_plc = 0;
        self.packets_received = 0;
        self.packets_expected_total = 0;
        self.last_arrival_ms = None;
        self.last_frame_ts_ms = None;
        self.last_arrival_stream_id = 0;
        self.active_stream_id = 0;
        self.played_ms_for_stream = 0;
    }

    pub fn set_rtt_ms(&mut self, rtt_ms: f64) {
        if rtt_ms.is_finite() && rtt_ms >= 0.0 {
            self.rtt_ms = rtt_ms;
            self.recompute_target_depth();
        }
    }

    fn update_arrival_stats(&mut self, frame: &VoiceV4Frame, arrival_ms: u64) {
        let stream_changed =
            self.last_arrival_stream_id != 0 && frame.stream_id != self.last_arrival_stream_id;
        let large_gap = self
            .last_arrival_ms
            .is_some_and(|prev_arr| arrival_ms.abs_diff(prev_arr) > 1_000)
            || self
                .last_frame_ts_ms
                .is_some_and(|prev_ts| frame.timestamp_ms.abs_diff(prev_ts) > 1_000);
        if stream_changed || large_gap {
            self.last_arrival_ms = None;
            self.last_frame_ts_ms = None;
        }

        // RFC 3550 EWMA jitter estimation
        if let (Some(prev_arr), Some(prev_ts)) = (self.last_arrival_ms, self.last_frame_ts_ms) {
            let transit_diff = (arrival_ms as i64 - prev_arr as i64)
                - (frame.timestamp_ms as i64 - prev_ts as i64);
            let d = transit_diff.unsigned_abs() as f64;
            self.jitter_estimate_ms += (d - self.jitter_estimate_ms) / 16.0;
        }
        self.last_arrival_ms = Some(arrival_ms);
        self.last_frame_ts_ms = Some(frame.timestamp_ms);
        self.last_arrival_stream_id = frame.stream_id;

        // Track sequence & packet loss window
        self.packets_received = self.packets_received.saturating_add(1);
        match self.highest_seq_seen {
            None => {
                self.highest_seq_seen = Some(frame.seq);
                self.packets_expected_total = 1;
            }
            Some(prev_high) if frame.seq > prev_high => {
                self.packets_expected_total = self
                    .packets_expected_total
                    .saturating_add((frame.seq - prev_high) as u64);
                self.highest_seq_seen = Some(frame.seq);
            }
            Some(_) => {}
        }
        self.recompute_target_depth();
    }

    /// Records jitter and packet-loss telemetry for an arriving frame without queueing it for playback.
    pub fn record_arrival(&mut self, frame: &VoiceV4Frame, arrival_ms: u64) -> bool {
        if frame.connection_epoch != self.connection_epoch {
            return false;
        }
        self.update_arrival_stats(frame, arrival_ms);
        if frame.stream_id != self.active_stream_id {
            self.active_stream_id = frame.stream_id;
            self.played_ms_for_stream = 0;
        }
        true
    }

    pub fn push_frame(&mut self, frame: VoiceV4Frame, arrival_ms: u64) -> bool {
        if frame.connection_epoch != self.connection_epoch {
            return false;
        }
        self.update_arrival_stats(&frame, arrival_ms);

        // Drop stale frames already behind playout cursor
        if let Some(next_seq) = self.next_play_seq
            && frame.seq < next_seq
        {
            return false;
        }

        // Switch active stream cleanly if a new response stream begins
        if frame.stream_id != self.active_stream_id {
            if self.active_stream_id == 0 || self.queue.is_empty() {
                self.active_stream_id = frame.stream_id;
                self.played_ms_for_stream = 0;
            }
        }

        if self.queue.len() >= MAX_BUFFERED_FRAMES {
            // Evict oldest frame to bound memory & latency
            if let Some(first_key) = self.queue.keys().next().copied() {
                self.queue.remove(&first_key);
                if self.next_play_seq.is_some_and(|seq| seq <= first_key) {
                    self.next_play_seq = Some(first_key.saturating_add(1));
                }
            }
        }
        self.queue.insert(frame.seq, QueuedFrame { frame });
        true
    }

    fn recompute_target_depth(&mut self) {
        // Target = ceil(2.5 * jitter) snapped to 20ms multiples, expanded slightly under loss.
        let loss_pct = self.packet_loss_pct();
        let loss_margin = if loss_pct >= 2.0 { 20.0 } else { 0.0 };
        let raw = (self.jitter_estimate_ms * 2.5 + 20.0 + loss_margin).ceil() as u32;
        let snapped = ((raw + FRAME_DURATION_MS - 1) / FRAME_DURATION_MS) * FRAME_DURATION_MS;
        self.target_jitter_ms = snapped.clamp(MIN_TARGET_JITTER_MS, MAX_TARGET_JITTER_MS);
    }

    fn target_frames(&self) -> usize {
        (self.target_jitter_ms / FRAME_DURATION_MS).max(1) as usize
    }

    pub fn barge_in_fade(&mut self, stream_id: u32, fade_ms: u16, sample_rate: u32) -> u32 {
        let played = if stream_id == 0 || stream_id == self.active_stream_id {
            self.played_ms_for_stream
        } else {
            0
        };
        self.queue.clear();
        self.next_play_seq = None;
        self.priming = true;
        self.consecutive_plc = 0;

        let fade_samples = ((sample_rate as usize) * (fade_ms.min(100) as usize)) / 1_000;
        self.fade_samples_total = fade_samples;
        self.fade_samples_remaining = fade_samples;
        self.fade_offset = 0;
        self.fade_start_sample = self.last_output_tail.last().copied().unwrap_or(0) as f32;
        played
    }

    pub fn poll_playback(
        &mut self,
        codec: &mut dyn AudioCodec,
        out_pcm: &mut [i16],
    ) -> PlaybackPollResult {
        let frame_samples = codec.frame_samples_20ms().min(out_pcm.len());

        // 1. Complete any active cosine barge-in fade-out first (zero clicks!)
        if self.fade_samples_remaining > 0 {
            let n = frame_samples.min(self.fade_samples_remaining);
            let total = self.fade_samples_total.max(1) as f32;
            for i in 0..n {
                let idx = self.fade_offset + i;
                let progress = ((idx + 1) as f32 / total).min(1.0);
                let gain = 0.5 * (1.0 + (std::f32::consts::PI * progress).cos());
                out_pcm[i] = (self.fade_start_sample * gain).clamp(-32_768.0, 32_767.0) as i16;
            }
            for sample in &mut out_pcm[n..frame_samples] {
                *sample = 0;
            }
            self.fade_offset = self.fade_offset.saturating_add(n);
            self.fade_samples_remaining = self.fade_samples_remaining.saturating_sub(n);
            if self.fade_samples_remaining == 0 {
                self.fade_offset = 0;
                self.fade_start_sample = 0.0;
            }
            self.save_tail(&out_pcm[..frame_samples]);
            return PlaybackPollResult {
                state: PlaybackPollState::FadingOut,
                stream_id: self.active_stream_id,
                played_ms: self.played_ms_for_stream,
                samples_written: frame_samples,
            };
        }

        // 2. Priming phase: wait until we accumulate target_frames before starting playout
        if self.priming {
            if self.queue.len() < self.target_frames() {
                out_pcm[..frame_samples].fill(0);
                return PlaybackPollResult {
                    state: PlaybackPollState::Silence,
                    stream_id: self.active_stream_id,
                    played_ms: self.played_ms_for_stream,
                    samples_written: frame_samples,
                };
            }
            self.priming = false;
            self.next_play_seq = self.queue.keys().next().copied();
        }

        let Some(expected_seq) = self.next_play_seq else {
            out_pcm[..frame_samples].fill(0);
            return PlaybackPollResult {
                state: PlaybackPollState::Silence,
                stream_id: self.active_stream_id,
                played_ms: self.played_ms_for_stream,
                samples_written: frame_samples,
            };
        };

        // 3. Exact next frame available -> decode (with optional WSOLA-lite catch-up if backlogged)
        if let Some(entry) = self.queue.remove(&expected_seq) {
            self.next_play_seq = Some(expected_seq.saturating_add(1));
            self.consecutive_plc = 0;
            if entry.frame.stream_id != self.active_stream_id {
                self.active_stream_id = entry.frame.stream_id;
                self.played_ms_for_stream = 0;
            }
            let written = if (entry.frame.flags & XOP4_FLAG_DTX) != 0 && entry.frame.payload.is_empty() {
                out_pcm[..frame_samples].fill(0);
                frame_samples
            } else {
                codec
                    .decode_20ms(&entry.frame.payload, &mut out_pcm[..frame_samples])
                    .unwrap_or_else(|_| {
                        out_pcm[..frame_samples].fill(0);
                        frame_samples
                    })
            };

            // Smooth catch-up: if buffer backlog exceeds target + 3 frames (60ms), blend next frame via overlap-add
            if self.queue.len() > self.target_frames() + 3
                && let Some(next_entry) = self.queue.remove(&expected_seq.saturating_add(1))
            {
                self.next_play_seq = Some(expected_seq.saturating_add(2));
                let mut next_pcm = vec![0i16; frame_samples];
                if codec
                    .decode_20ms(&next_entry.frame.payload, &mut next_pcm)
                    .is_ok()
                {
                    let half = written / 2;
                    for i in half..written {
                        let w = (i - half) as f32 / (written - half).max(1) as f32;
                        let blended =
                            out_pcm[i] as f32 * (1.0 - w) + next_pcm[i] as f32 * w;
                        out_pcm[i] = blended.clamp(-32_768.0, 32_767.0) as i16;
                    }
                    self.played_ms_for_stream =
                        self.played_ms_for_stream.saturating_add(FRAME_DURATION_MS);
                }
            }

            self.frames_played = self.frames_played.saturating_add(1);
            self.played_ms_for_stream =
                self.played_ms_for_stream.saturating_add(FRAME_DURATION_MS);
            self.save_tail(&out_pcm[..written]);
            return PlaybackPollResult {
                state: PlaybackPollState::Audio,
                stream_id: self.active_stream_id,
                played_ms: self.played_ms_for_stream,
                samples_written: written,
            };
        }

        // 4. Frame missing: try In-Band FEC from `expected_seq + 1` if queued
        let next_seq = expected_seq.saturating_add(1);
        if let Some(lookahead) = self.queue.get(&next_seq)
            && (lookahead.frame.flags & XOP4_FLAG_HAS_FEC) != 0
            && !lookahead.frame.payload.is_empty()
            && let Ok(written) =
                codec.decode_fec_20ms(&lookahead.frame.payload, &mut out_pcm[..frame_samples])
        {
            self.next_play_seq = Some(next_seq);
            self.consecutive_plc = 0;
            self.fec_recovered_count = self.fec_recovered_count.saturating_add(1);
            self.frames_played = self.frames_played.saturating_add(1);
            self.played_ms_for_stream =
                self.played_ms_for_stream.saturating_add(FRAME_DURATION_MS);
            self.save_tail(&out_pcm[..written]);
            return PlaybackPollResult {
                state: PlaybackPollState::Audio,
                stream_id: self.active_stream_id,
                played_ms: self.played_ms_for_stream,
                samples_written: written,
            };
        }

        // 5. No FEC available: apply Opus PLC up to 5 consecutive frames (100ms), else clean silence/re-prime
        if self.consecutive_plc < MAX_CONSECUTIVE_PLC_FRAMES && (!self.queue.is_empty() || self.frames_played > 0) {
            self.consecutive_plc += 1;
            self.plc_frames = self.plc_frames.saturating_add(1);
            self.frames_played = self.frames_played.saturating_add(1);
            if !self.queue.is_empty() {
                // Only advance seq when later packets are already queued (true packet loss vs stream pause)
                self.next_play_seq = Some(expected_seq.saturating_add(1));
            } else if self.consecutive_plc == MAX_CONSECUTIVE_PLC_FRAMES {
                self.underrun_count = self.underrun_count.saturating_add(1);
                self.priming = true;
                self.next_play_seq = None;
            }
            let written = codec
                .decode_plc_20ms(&mut out_pcm[..frame_samples])
                .unwrap_or_else(|_| {
                    out_pcm[..frame_samples].fill(0);
                    frame_samples
                });
            // Gentle attenuation on consecutive PLC frames
            let atten = 1.0 - (self.consecutive_plc.saturating_sub(1) as f32 * 0.16);
            for sample in &mut out_pcm[..written] {
                *sample = (*sample as f32 * atten.max(0.15)) as i16;
            }
            self.save_tail(&out_pcm[..written]);
            return PlaybackPollResult {
                state: PlaybackPollState::PlcConcealed,
                stream_id: self.active_stream_id,
                played_ms: self.played_ms_for_stream,
                samples_written: written,
            };
        }

        // Re-prime once stream goes silent
        self.priming = true;
        self.next_play_seq = None;
        out_pcm[..frame_samples].fill(0);
        PlaybackPollResult {
            state: PlaybackPollState::Silence,
            stream_id: self.active_stream_id,
            played_ms: self.played_ms_for_stream,
            samples_written: frame_samples,
        }
    }

    fn save_tail(&mut self, pcm: &[i16]) {
        self.last_output_tail.resize(pcm.len(), 0);
        self.last_output_tail.copy_from_slice(pcm);
    }

    pub fn packet_loss_pct(&self) -> f64 {
        if self.packets_expected_total == 0 {
            return 0.0;
        }
        let lost = self
            .packets_expected_total
            .saturating_sub(self.packets_received);
        ((lost as f64 / self.packets_expected_total as f64) * 100.0).clamp(0.0, 100.0)
    }

    pub fn plc_rate_pct(&self) -> f64 {
        if self.frames_played == 0 {
            return 0.0;
        }
        ((self.plc_frames as f64 / self.frames_played as f64) * 100.0).clamp(0.0, 100.0)
    }

    pub fn stats(&self) -> VoiceMediaStats {
        let loss_pct = self.packet_loss_pct();
        let plc_pct = self.plc_rate_pct();
        let level = if loss_pct >= 5.0 || self.jitter_estimate_ms >= 80.0 || self.rtt_ms >= 350.0 {
            "poor"
        } else if loss_pct >= 1.5 || self.jitter_estimate_ms >= 35.0 || self.rtt_ms >= 160.0 {
            "fair"
        } else {
            "good"
        };
        VoiceMediaStats {
            rtt_ms: (self.rtt_ms * 10.0).round() / 10.0,
            jitter_ms: (self.jitter_estimate_ms * 10.0).round() / 10.0,
            packet_loss_pct: (loss_pct * 100.0).round() / 100.0,
            plc_rate_pct: (plc_pct * 100.0).round() / 100.0,
            target_jitter_ms: self.target_jitter_ms,
            queued_frames: self.queue.len(),
            underrun_count: self.underrun_count,
            fec_recovered_count: self.fec_recovered_count,
            plc_frames: self.plc_frames,
            frames_played: self.frames_played,
            level: level.to_string(),
        }
    }
}
