pub mod codec;
pub mod eou;
pub mod frame;
pub mod jitter;

use anyhow::Result;

pub use codec::{
    AudioCodec, EncodedAudioFrame, FirResampler, OpusConfig, PcmPassThroughCodec,
    create_audio_codec, soft_knee_limit_pcm,
};
pub use eou::{RecentTurn, SemanticEouEngine, SemanticEouRequest, SemanticEouResponse};
pub use frame::{
    AudioCodecId, FrameKind, VoiceV4Frame, XOP4_FLAG_BARGE_IN_MARKER, XOP4_FLAG_DTX,
    XOP4_FLAG_END, XOP4_FLAG_HAS_FEC, XOP4_FLAG_START, XOP4_HEADER_BYTES, XOP4_MAGIC,
    XOP4_MAX_DATAGRAM_BYTES, XOP4_MAX_FRAME_BYTES, XOP4_VERSION, is_xop4_frame,
};
pub use jitter::{AdaptiveJitterBuffer, PlaybackPollResult, PlaybackPollState, VoiceMediaStats};

/// Full-duplex voice media pipeline combining uplink encoding (resampling + Opus/PCM)
/// and downlink playout (AdaptiveJitterBuffer + FEC/PLC + 15ms barge-in fade-out).
pub struct VoiceMediaPipeline {
    connection_epoch: u16,
    uplink_codec: Box<dyn AudioCodec>,
    downlink_codec: Box<dyn AudioCodec>,
    downlink_encoder: Box<dyn AudioCodec>,
    uplink_resampler: FirResampler,
    uplink_seq: u32,
    jitter: AdaptiveJitterBuffer,
    output_gain: f32,
}

impl VoiceMediaPipeline {
    pub fn new(
        connection_epoch: u16,
        codec: AudioCodecId,
        capture_sample_rate: u32,
        uplink_sample_rate: u32,
        downlink_sample_rate: u32,
        opus_config: Option<&OpusConfig>,
    ) -> Result<Self> {
        let uplink_codec = create_audio_codec(codec, uplink_sample_rate, opus_config, true)?;
        let downlink_codec = create_audio_codec(codec, downlink_sample_rate, opus_config, false)?;
        let mut downlink_enc_cfg = opus_config.cloned().unwrap_or_default();
        downlink_enc_cfg.sample_rate = downlink_sample_rate;
        downlink_enc_cfg.dtx = false;
        let downlink_encoder = create_audio_codec(
            codec,
            downlink_sample_rate,
            Some(&downlink_enc_cfg),
            false,
        )?;
        let uplink_resampler = FirResampler::new(capture_sample_rate, uplink_sample_rate)?;
        Ok(Self {
            connection_epoch,
            uplink_codec,
            downlink_codec,
            downlink_encoder,
            uplink_resampler,
            uplink_seq: 0,
            jitter: AdaptiveJitterBuffer::new(connection_epoch),
            output_gain: 1.0,
        })
    }

    pub fn update_epoch(&mut self, next_epoch: u16) {
        self.connection_epoch = next_epoch;
        self.uplink_seq = 0;
        self.jitter.update_epoch(next_epoch);
    }

    pub fn set_rtt_ms(&mut self, rtt_ms: f64) {
        self.jitter.set_rtt_ms(rtt_ms);
    }

    /// Encodes a 20ms capture PCM16 frame into an `XOP4` binary frame.
    /// Returns `(encoded_bytes, dtx_suppressed)`.
    pub fn encode_uplink_20ms(
        &mut self,
        stream_id: u32,
        pcm_in: &[i16],
        extra_flags: u8,
        timestamp_ms: u32,
    ) -> Result<(Vec<u8>, bool)> {
        let resampled = self.uplink_resampler.push_i16(pcm_in);
        let expected = self.uplink_codec.frame_samples_20ms();
        let frame_pcm = if resampled.len() == expected {
            resampled
        } else {
            let mut padded = vec![0i16; expected];
            let copy_len = resampled.len().min(expected);
            padded[..copy_len].copy_from_slice(&resampled[..copy_len]);
            padded
        };

        let encoded = self.uplink_codec.encode_20ms(&frame_pcm)?;
        self.uplink_seq = self.uplink_seq.saturating_add(1).max(1);
        let mut flags = extra_flags;
        if encoded.dtx_suppressed {
            flags |= XOP4_FLAG_DTX;
        }
        if encoded.has_fec {
            flags |= XOP4_FLAG_HAS_FEC;
        }
        let frame = VoiceV4Frame {
            kind: FrameKind::Uplink,
            codec: self.uplink_codec.codec_id(),
            flags,
            connection_epoch: self.connection_epoch,
            duration_ms: 20,
            stream_id,
            seq: self.uplink_seq,
            timestamp_ms,
            payload: encoded.payload,
        };
        Ok((frame.encode()?, encoded.dtx_suppressed))
    }

    /// Encodes a full 20ms downlink PCM16 frame (e.g., 480 samples @ 24 kHz) into an `XOP4`
    /// `FrameKind::Downlink` frame without truncation or resampling distortion, preserving
    /// `stream_id`, `flags`, `seq`, `connection_epoch`, and `timestamp_ms`.
    pub fn encode_downlink_20ms(
        &mut self,
        stream_id: u32,
        pcm_samples: &[i16],
        flags: u8,
        seq: u32,
        timestamp_ms: u32,
    ) -> Result<Vec<u8>> {
        let expected = self.downlink_encoder.frame_samples_20ms();
        let encoded = if pcm_samples.len() == expected {
            self.downlink_encoder.encode_20ms(pcm_samples)?
        } else {
            let mut padded = vec![0i16; expected];
            let copy_len = pcm_samples.len().min(expected);
            padded[..copy_len].copy_from_slice(&pcm_samples[..copy_len]);
            self.downlink_encoder.encode_20ms(&padded)?
        };
        let mut out_flags = flags;
        if encoded.has_fec {
            out_flags |= XOP4_FLAG_HAS_FEC;
        }
        let frame = VoiceV4Frame {
            kind: FrameKind::Downlink,
            codec: self.downlink_encoder.codec_id(),
            flags: out_flags,
            connection_epoch: self.connection_epoch,
            duration_ms: 20,
            stream_id,
            seq: seq.max(1),
            timestamp_ms,
            payload: encoded.payload,
        };
        frame.encode()
    }

    /// Decodes an incoming `FrameKind::Uplink` XOP4 frame and records its arrival jitter and packet-loss stats.
    pub fn record_uplink_frame_bytes(&mut self, bytes: &[u8], now_ms: u64) -> Result<bool> {
        let frame = VoiceV4Frame::decode(bytes, Some(FrameKind::Uplink))?;
        let accepted = self.jitter.record_arrival(&frame, now_ms);
        if accepted {
            let loss_pct = self.jitter.packet_loss_pct().round() as u8;
            self.downlink_encoder.set_packet_loss_perc(loss_pct.max(3));
        }
        Ok(accepted)
    }

    pub fn push_downlink_bytes(&mut self, bytes: &[u8], arrival_ms: u64) -> Result<bool> {
        let frame = VoiceV4Frame::decode(bytes, Some(FrameKind::Downlink))?;
        let accepted = self.jitter.push_frame(frame, arrival_ms);
        let loss_pct = self.jitter.packet_loss_pct().round() as u8;
        self.uplink_codec.set_packet_loss_perc(loss_pct.max(3));
        Ok(accepted)
    }

    pub fn poll_playback_20ms(&mut self, out_pcm: &mut [i16]) -> PlaybackPollResult {
        let res = self.jitter.poll_playback(self.downlink_codec.as_mut(), out_pcm);
        if matches!(
            res.state,
            PlaybackPollState::Audio | PlaybackPollState::PlcConcealed
        ) && self.output_gain != 1.0
        {
            soft_knee_limit_pcm(&mut out_pcm[..res.samples_written], self.output_gain);
        }
        res
    }

    pub fn barge_in_fade(&mut self, stream_id: u32, fade_ms: u16) -> u32 {
        self.jitter
            .barge_in_fade(stream_id, fade_ms, self.downlink_codec.sample_rate())
    }

    pub fn stats(&self) -> VoiceMediaStats {
        self.jitter.stats()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xop4_frame_roundtrip_matches_protocol_v4() {
        let frame = VoiceV4Frame {
            kind: FrameKind::Downlink,
            codec: AudioCodecId::Opus,
            flags: XOP4_FLAG_START | XOP4_FLAG_HAS_FEC,
            connection_epoch: 7,
            duration_ms: 20,
            stream_id: 42,
            seq: 101,
            timestamp_ms: 2_020,
            payload: vec![0xfc, 0x11, 0x22, 0x33],
        };
        let bytes = frame.encode().unwrap();
        assert_eq!(bytes.len(), XOP4_HEADER_BYTES + 4);
        assert!(is_xop4_frame(&bytes));
        let decoded = VoiceV4Frame::decode(&bytes, Some(FrameKind::Downlink)).unwrap();
        assert_eq!(decoded, frame);
    }

    #[test]
    fn jitter_buffer_handles_3pct_loss_and_80ms_jitter_with_low_underrun() {
        let codec_id = if cfg!(feature = "libopus") {
            AudioCodecId::Opus
        } else {
            AudioCodecId::PcmS16Le
        };
        let opus_cfg = OpusConfig {
            sample_rate: 24_000,
            channels: 1,
            uplink_bitrate_bps: 24_000,
            downlink_bitrate_bps: 32_000,
            dtx: false,
            inband_fec: true,
        };
        let mut sender = create_audio_codec(codec_id, 24_000, Some(&opus_cfg), false).unwrap();
        let mut receiver = create_audio_codec(codec_id, 24_000, Some(&opus_cfg), false).unwrap();
        let mut jb = AdaptiveJitterBuffer::new(1);

        // Simulate 10 seconds (500 x 20ms frames) with 3% periodic loss and oscillating 40-80ms jitter
        let mut out = vec![0i16; 480];
        let mut played_audio = 0u32;
        let mut total_payload_bytes = 0usize;

        for seq in 1..=500u32 {
            let pcm: Vec<i16> = (0..480)
                .map(|i| {
                    let t = ((seq as usize * 480 + i) as f32) / 24_000.0;
                    (0.45 * (2.0 * std::f32::consts::PI * 440.0 * t).sin() * 32_767.0) as i16
                })
                .collect();
            let enc = sender.encode_20ms(&pcm).unwrap();
            total_payload_bytes += enc.payload.len();

            // Drop 3% of packets (every 33rd packet)
            if seq % 33 != 0 {
                let jitter_offset = match seq % 5 {
                    0 => 65,
                    1 => 10,
                    2 => 45,
                    3 => 5,
                    _ => 25,
                };
                let frame = VoiceV4Frame {
                    kind: FrameKind::Downlink,
                    codec: codec_id,
                    flags: if enc.has_fec { XOP4_FLAG_HAS_FEC } else { 0 },
                    connection_epoch: 1,
                    duration_ms: 20,
                    stream_id: 1,
                    seq,
                    timestamp_ms: seq * 20,
                    payload: enc.payload,
                };
                jb.push_frame(frame, seq as u64 * 20 + jitter_offset);
            }

            let poll = jb.poll_playback(receiver.as_mut(), &mut out);
            if matches!(poll.state, PlaybackPollState::Audio | PlaybackPollState::PlcConcealed) {
                played_audio += 1;
            }
        }

        let stats = jb.stats();
        assert!(played_audio > 450, "expected continuous playout, got {played_audio}");
        assert_eq!(stats.underrun_count, 0, "expected zero underruns under 3% loss + jitter");
        if codec_id == AudioCodecId::Opus {
            let kbps = (total_payload_bytes as f64 * 8.0) / 10_000.0;
            assert!(kbps < 45.0, "expected Opus bitrate < 45 kbps, got {kbps:.1} kbps");
            assert!(stats.fec_recovered_count > 0, "expected Opus In-Band FEC recoveries");
        }
    }

    #[test]
    fn barge_in_fade_ramps_smoothly_to_zero_and_returns_played_ms() {
        let mut jb = AdaptiveJitterBuffer::new(1);
        let mut codec = PcmPassThroughCodec::new(24_000);
        let pcm = vec![16_000i16; 480];
        let enc = codec.encode_20ms(&pcm).unwrap();
        for seq in 1..=5u32 {
            jb.push_frame(
                VoiceV4Frame {
                    kind: FrameKind::Downlink,
                    codec: AudioCodecId::PcmS16Le,
                    flags: 0,
                    connection_epoch: 1,
                    duration_ms: 20,
                    stream_id: 9,
                    seq,
                    timestamp_ms: seq * 20,
                    payload: enc.payload.clone(),
                },
                seq as u64 * 20,
            );
        }
        let mut out = vec![0i16; 480];
        let first = jb.poll_playback(&mut codec, &mut out);
        assert_eq!(first.state, PlaybackPollState::Audio);
        let played_ms = jb.barge_in_fade(9, 15, 24_000);
        assert_eq!(played_ms, 20);

        let faded = jb.poll_playback(&mut codec, &mut out);
        assert_eq!(faded.state, PlaybackPollState::FadingOut);
        assert!(out[0].abs() > out[300].abs());
        assert_eq!(out[479], 0);
    }

    #[test]
    fn semantic_eou_engine_classifies_backchannels_and_continuations() {
        let mut eou = SemanticEouEngine::new(None);
        let bc = eou.evaluate(&SemanticEouRequest {
            text: "嗯，继续".into(),
            silence_duration_ms: 120,
            speech_duration_ms: Some(300),
            is_assistant_speaking: true,
            vad_mode: None,
            recent_turns: vec![],
        });
        assert!(bc.p_backchannel >= 0.85);

        let stop = eou.evaluate(&SemanticEouRequest {
            text: "停一下，不对".into(),
            silence_duration_ms: 120,
            speech_duration_ms: Some(400),
            is_assistant_speaking: true,
            vad_mode: None,
            recent_turns: vec![],
        });
        assert!(stop.p_end_of_turn >= 0.85);
        assert!(stop.p_backchannel < 0.1);
    }

    #[test]
    fn semantic_eou_english_suffix_requires_word_boundaries() {
        let mut eou = SemanticEouEngine::new(None);
        for sentence in [
            "I understand.",
            "Fix the error.",
            "Close the door.",
            "I think that also.",
            "Play the album.",
        ] {
            let res = eou.evaluate(&SemanticEouRequest {
                text: sentence.into(),
                silence_duration_ms: 150,
                speech_duration_ms: Some(600),
                is_assistant_speaking: false,
                vad_mode: Some("fast_semantic".into()),
                recent_turns: vec![],
            });
            assert!(
                res.p_end_of_turn >= 0.80,
                "expected high p_end_of_turn for {sentence:?}, got {}",
                res.p_end_of_turn
            );
        }

        // True trailing continuation cues must still return low p_end_of_turn
        for cue in ["I think so", "Wait and", "Because", "Check this or"] {
            let res = eou.evaluate(&SemanticEouRequest {
                text: cue.into(),
                silence_duration_ms: 150,
                speech_duration_ms: Some(400),
                is_assistant_speaking: false,
                vad_mode: Some("fast_semantic".into()),
                recent_turns: vec![],
            });
            assert!(
                res.p_end_of_turn <= 0.25,
                "expected continuation p_end_of_turn <= 0.25 for {cue:?}, got {}",
                res.p_end_of_turn
            );
        }
    }

    #[test]
    fn encode_downlink_20ms_preserves_24khz_frame_metadata_and_duration() {
        let codec_id = if cfg!(feature = "libopus") {
            AudioCodecId::Opus
        } else {
            AudioCodecId::PcmS16Le
        };
        let opus_cfg = OpusConfig {
            sample_rate: 24_000,
            channels: 1,
            uplink_bitrate_bps: 24_000,
            downlink_bitrate_bps: 32_000,
            dtx: true, // downlink encoder must disable DTX even when config sets dtx=true
            inband_fec: true,
        };
        let mut sender = VoiceMediaPipeline::new(
            7,
            codec_id,
            16_000,
            16_000,
            24_000,
            Some(&opus_cfg),
        )
        .unwrap();
        let mut receiver = VoiceMediaPipeline::new(
            7,
            codec_id,
            16_000,
            16_000,
            24_000,
            Some(&opus_cfg),
        )
        .unwrap();

        // Feed 4 frames of 480 samples @ 24 kHz (full 20ms) including a silent frame to ensure no DTX drop.
        for seq in 1..=4u32 {
            let pcm: Vec<i16> = if seq == 2 {
                vec![0i16; 480]
            } else {
                (0..480)
                    .map(|i| {
                        let t = ((seq as usize * 480 + i) as f32) / 24_000.0;
                        (0.5 * (2.0 * std::f32::consts::PI * 440.0 * t).sin() * 32_767.0) as i16
                    })
                    .collect()
            };
            let flags = if seq == 1 { XOP4_FLAG_START } else { 0 };
            let encoded = sender
                .encode_downlink_20ms(42, &pcm, flags, seq, seq * 20)
                .unwrap();
            let decoded = VoiceV4Frame::decode(&encoded, Some(FrameKind::Downlink)).unwrap();
            assert_eq!(decoded.kind, FrameKind::Downlink);
            assert_eq!(decoded.connection_epoch, 7);
            assert_eq!(decoded.stream_id, 42);
            assert_eq!(decoded.seq, seq);
            assert_eq!(decoded.timestamp_ms, seq * 20);
            assert_eq!(decoded.flags & XOP4_FLAG_START, flags);
            assert_eq!(decoded.flags & XOP4_FLAG_DTX, 0, "downlink encoder must not DTX-suppress");
            assert!(!decoded.payload.is_empty());

            assert!(receiver.push_downlink_bytes(&encoded, seq as u64 * 20).unwrap());
        }

        // Verify receiver decodes full 480 samples @ 24 kHz
        let mut out = vec![0i16; 480];
        let mut got_audio = false;
        for _ in 0..4 {
            let poll = receiver.poll_playback_20ms(&mut out);
            if poll.state == PlaybackPollState::Audio {
                assert_eq!(poll.samples_written, 480);
                assert_eq!(poll.stream_id, 42);
                got_audio = true;
            }
        }
        assert!(got_audio);
    }

    #[cfg(feature = "libopus")]
    #[test]
    fn libopus_rejects_non_mono_channel_count() {
        let stereo_cfg = OpusConfig {
            channels: 2,
            ..OpusConfig::default()
        };
        let err = create_audio_codec(AudioCodecId::Opus, 24_000, Some(&stereo_cfg), false)
            .err()
            .expect("stereo Opus must be rejected");
        assert!(err.to_string().contains("mono"));

        let zero_cfg = OpusConfig {
            channels: 0,
            ..OpusConfig::default()
        };
        assert!(create_audio_codec(AudioCodecId::Opus, 24_000, Some(&zero_cfg), true).is_err());
    }

    #[test]
    fn record_uplink_frame_bytes_tracks_jitter_and_loss_without_queueing() {
        let mut pipe = VoiceMediaPipeline::new(
            1,
            AudioCodecId::PcmS16Le,
            16_000,
            16_000,
            24_000,
            None,
        )
        .unwrap();

        let make_uplink = |seq: u32, ts: u32| {
            VoiceV4Frame {
                kind: FrameKind::Uplink,
                codec: AudioCodecId::PcmS16Le,
                flags: 0,
                connection_epoch: 1,
                duration_ms: 20,
                stream_id: 1,
                seq,
                timestamp_ms: ts,
                payload: vec![0u8; 640],
            }
            .encode()
            .unwrap()
        };

        assert!(pipe.record_uplink_frame_bytes(&make_uplink(1, 20), 1000).unwrap());
        // Skip seq 2 to simulate 1 lost packet and add 40ms arrival jitter
        assert!(pipe.record_uplink_frame_bytes(&make_uplink(3, 60), 1080).unwrap());

        let stats = pipe.stats();
        assert_eq!(stats.queued_frames, 0);
        assert!(stats.packet_loss_pct > 30.0, "expected ~33% loss, got {}", stats.packet_loss_pct);
        assert!(stats.jitter_ms > 0.0, "expected non-zero jitter, got {}", stats.jitter_ms);

        // Downlink frames must be rejected by record_uplink_frame_bytes
        let down = VoiceV4Frame {
            kind: FrameKind::Downlink,
            codec: AudioCodecId::PcmS16Le,
            flags: 0,
            connection_epoch: 1,
            duration_ms: 20,
            stream_id: 1,
            seq: 1,
            timestamp_ms: 20,
            payload: vec![0u8; 960],
        }
        .encode()
        .unwrap();
        assert!(pipe.record_uplink_frame_bytes(&down, 1100).is_err());
    }

    #[test]
    fn jitter_buffer_fade_out_decays_from_tail_end_across_multiple_frames_and_resets_on_epoch_and_gaps() {
        let mut jb = AdaptiveJitterBuffer::new(1);
        let mut codec = PcmPassThroughCodec::new(24_000);
        // Ramp from 0 up to 20_000 so sample[0] != sample[479]
        let pcm: Vec<i16> = (0..480).map(|i| ((i as f32 / 479.0) * 20_000.0) as i16).collect();
        let enc = codec.encode_20ms(&pcm).unwrap();
        for seq in 1..=3u32 {
            jb.push_frame(
                VoiceV4Frame {
                    kind: FrameKind::Downlink,
                    codec: AudioCodecId::PcmS16Le,
                    flags: 0,
                    connection_epoch: 1,
                    duration_ms: 20,
                    stream_id: 5,
                    seq,
                    timestamp_ms: seq * 20,
                    payload: enc.payload.clone(),
                },
                seq as u64 * 20,
            );
        }

        let mut out1 = vec![0i16; 480];
        let p1 = jb.poll_playback(&mut codec, &mut out1);
        assert_eq!(p1.state, PlaybackPollState::Audio);
        assert_eq!(out1[479], 20_000);

        // 40ms fade spans 2 x 20ms frames (960 samples @ 24 kHz)
        let played_ms = jb.barge_in_fade(5, 40, 24_000);
        assert_eq!(played_ms, 20);

        let mut fade1 = vec![0i16; 480];
        let r1 = jb.poll_playback(&mut codec, &mut fade1);
        assert_eq!(r1.state, PlaybackPollState::FadingOut);
        // Must start smoothly near tail end (20_000), NOT from out1[0] (0)!
        assert!(fade1[0] > 19_500, "expected fade to start near 20000, got {}", fade1[0]);
        assert!(fade1[479] < 11_000 && fade1[479] > 9_000, "expected ~midpoint at 20ms, got {}", fade1[479]);

        let mut fade2 = vec![0i16; 480];
        let r2 = jb.poll_playback(&mut codec, &mut fade2);
        assert_eq!(r2.state, PlaybackPollState::FadingOut);
        // Must continue smoothly from fade1[479] down to 0 without repeating!
        assert!(fade2[0] <= fade1[479], "fade2[0]={} must continue below fade1[479]={}", fade2[0], fade1[479]);
        assert_eq!(fade2[479], 0);

        // Gap > 1000 ms must not spike jitter
        jb.update_epoch(2);
        assert_eq!(jb.stats().packet_loss_pct, 0.0);
        jb.push_frame(
            VoiceV4Frame {
                kind: FrameKind::Downlink,
                codec: AudioCodecId::PcmS16Le,
                flags: 0,
                connection_epoch: 2,
                duration_ms: 20,
                stream_id: 10,
                seq: 1,
                timestamp_ms: 20,
                payload: enc.payload.clone(),
            },
            1_000,
        );
        // 5-second pause between turns should reset jitter baseline instead of creating a huge spike
        jb.push_frame(
            VoiceV4Frame {
                kind: FrameKind::Downlink,
                codec: AudioCodecId::PcmS16Le,
                flags: 0,
                connection_epoch: 2,
                duration_ms: 20,
                stream_id: 10,
                seq: 2,
                timestamp_ms: 40,
                payload: enc.payload,
            },
            6_000,
        );
        assert_eq!(jb.stats().jitter_ms, 0.0);
    }
}
