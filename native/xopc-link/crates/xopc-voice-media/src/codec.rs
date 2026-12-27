use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

use crate::frame::AudioCodecId;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpusConfig {
    #[serde(default = "default_sample_rate")]
    pub sample_rate: u32,
    #[serde(default = "default_channels")]
    pub channels: u8,
    #[serde(default = "default_uplink_bitrate")]
    pub uplink_bitrate_bps: u32,
    #[serde(default = "default_downlink_bitrate")]
    pub downlink_bitrate_bps: u32,
    #[serde(default = "default_true")]
    pub dtx: bool,
    #[serde(default = "default_true")]
    pub inband_fec: bool,
}

fn default_sample_rate() -> u32 {
    24_000
}
fn default_channels() -> u8 {
    1
}
fn default_uplink_bitrate() -> u32 {
    24_000
}
fn default_downlink_bitrate() -> u32 {
    32_000
}
fn default_true() -> bool {
    true
}

impl Default for OpusConfig {
    fn default() -> Self {
        Self {
            sample_rate: 24_000,
            channels: 1,
            uplink_bitrate_bps: 24_000,
            downlink_bitrate_bps: 32_000,
            dtx: true,
            inband_fec: true,
        }
    }
}

#[derive(Debug, Clone)]
pub struct EncodedAudioFrame {
    pub payload: Vec<u8>,
    pub dtx_suppressed: bool,
    pub has_fec: bool,
}

pub trait AudioCodec: Send {
    fn codec_id(&self) -> AudioCodecId;
    fn sample_rate(&self) -> u32;
    fn frame_samples_20ms(&self) -> usize {
        (self.sample_rate() as usize) / 50
    }
    fn encode_20ms(&mut self, pcm: &[i16]) -> Result<EncodedAudioFrame>;
    fn decode_20ms(&mut self, payload: &[u8], out_pcm: &mut [i16]) -> Result<usize>;
    fn decode_fec_20ms(&mut self, next_payload: &[u8], out_pcm: &mut [i16]) -> Result<usize>;
    fn decode_plc_20ms(&mut self, out_pcm: &mut [i16]) -> Result<usize>;
    fn set_packet_loss_perc(&mut self, loss_pct: u8);
}

/// Lossless PCM16 pass-through codec (used for `pcm_s16le` frames and fallback testing).
pub struct PcmPassThroughCodec {
    sample_rate: u32,
    last_frame: Vec<i16>,
}

impl PcmPassThroughCodec {
    pub fn new(sample_rate: u32) -> Self {
        let frame_len = (sample_rate as usize) / 50;
        Self {
            sample_rate,
            last_frame: vec![0; frame_len],
        }
    }
}

impl AudioCodec for PcmPassThroughCodec {
    fn codec_id(&self) -> AudioCodecId {
        AudioCodecId::PcmS16Le
    }

    fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    fn encode_20ms(&mut self, pcm: &[i16]) -> Result<EncodedAudioFrame> {
        let expected = self.frame_samples_20ms();
        if pcm.len() != expected {
            bail!("expected {expected} PCM samples for 20ms, got {}", pcm.len());
        }
        let mut payload = Vec::with_capacity(pcm.len() * 2);
        for &sample in pcm {
            payload.extend_from_slice(&sample.to_le_bytes());
        }
        Ok(EncodedAudioFrame {
            payload,
            dtx_suppressed: false,
            has_fec: false,
        })
    }

    fn decode_20ms(&mut self, payload: &[u8], out_pcm: &mut [i16]) -> Result<usize> {
        let samples = payload.len() / 2;
        if payload.len() % 2 != 0 || out_pcm.len() < samples {
            bail!("invalid PCM16 payload or output buffer too small");
        }
        for (i, chunk) in payload.chunks_exact(2).enumerate() {
            out_pcm[i] = i16::from_le_bytes([chunk[0], chunk[1]]);
        }
        self.last_frame.resize(samples, 0);
        self.last_frame.copy_from_slice(&out_pcm[..samples]);
        Ok(samples)
    }

    fn decode_fec_20ms(&mut self, _next_payload: &[u8], out_pcm: &mut [i16]) -> Result<usize> {
        self.decode_plc_20ms(out_pcm)
    }

    fn decode_plc_20ms(&mut self, out_pcm: &mut [i16]) -> Result<usize> {
        let len = self.frame_samples_20ms().min(out_pcm.len());
        // Smooth decay of last frame to avoid abrupt zero-crossing click on loss.
        for i in 0..len {
            let decay = 0.65_f32 * (1.0 - (i as f32 / len as f32) * 0.4);
            let sample = (self.last_frame.get(i).copied().unwrap_or(0) as f32 * decay) as i16;
            out_pcm[i] = sample;
            if i < self.last_frame.len() {
                self.last_frame[i] = sample;
            }
        }
        Ok(len)
    }

    fn set_packet_loss_perc(&mut self, _loss_pct: u8) {}
}

#[cfg(feature = "libopus")]
pub struct LibOpusCodec {
    sample_rate: u32,
    encoder: audiopus::coder::Encoder,
    decoder: audiopus::coder::Decoder,
    dtx: bool,
    inband_fec: bool,
    scratch: Vec<u8>,
}

#[cfg(feature = "libopus")]
impl LibOpusCodec {
    pub fn new(config: &OpusConfig, uplink: bool) -> Result<Self> {
        use audiopus::{Application, Bitrate, Channels, SampleRate, coder};

        let sr = match config.sample_rate {
            16_000 => SampleRate::Hz16000,
            24_000 => SampleRate::Hz24000,
            48_000 => SampleRate::Hz48000,
            other => bail!("unsupported Opus sample rate: {other}"),
        };
        if config.channels != 1 {
            bail!(
                "unsupported Opus channel count: {} (Voice v4 is strictly mono)",
                config.channels
            );
        }
        let channels = Channels::Mono;

        let mut encoder = coder::Encoder::new(sr, channels, Application::Voip)
            .context("failed to initialize libopus encoder")?;
        let bitrate = if uplink {
            config.uplink_bitrate_bps
        } else {
            config.downlink_bitrate_bps
        };
        encoder
            .set_bitrate(Bitrate::BitsPerSecond(bitrate.clamp(12_000, 64_000) as i32))
            .context("failed to set Opus bitrate")?;
        encoder
            .set_inband_fec(config.inband_fec)
            .context("failed to configure Opus in-band FEC")?;
        encoder
            .set_packet_loss_perc(if config.inband_fec { 5 } else { 0 })
            .context("failed to set initial Opus packet loss percentage")?;

        let decoder = coder::Decoder::new(sr, channels)
            .context("failed to initialize libopus decoder")?;

        Ok(Self {
            sample_rate: config.sample_rate,
            encoder,
            decoder,
            dtx: config.dtx,
            inband_fec: config.inband_fec,
            scratch: vec![0u8; 1_200],
        })
    }
}

#[cfg(feature = "libopus")]
impl AudioCodec for LibOpusCodec {
    fn codec_id(&self) -> AudioCodecId {
        AudioCodecId::Opus
    }

    fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    fn encode_20ms(&mut self, pcm: &[i16]) -> Result<EncodedAudioFrame> {
        let expected = self.frame_samples_20ms();
        if pcm.len() != expected {
            bail!("expected {expected} PCM samples for 20ms, got {}", pcm.len());
        }
        // Simple energy-based DTX gate when silence persists (keeps ~1-2 byte TOC frame or DTX flag).
        if self.dtx {
            let energy: f64 = pcm.iter().map(|&s| (s as f64 / 32_768.0).powi(2)).sum();
            let rms = (energy / pcm.len() as f64).sqrt();
            if rms < 0.0008 {
                return Ok(EncodedAudioFrame {
                    payload: Vec::new(),
                    dtx_suppressed: true,
                    has_fec: false,
                });
            }
        }
        let encoded_len = self
            .encoder
            .encode(pcm, &mut self.scratch)
            .context("libopus encode failed")?;
        Ok(EncodedAudioFrame {
            payload: self.scratch[..encoded_len].to_vec(),
            dtx_suppressed: encoded_len <= 2 && self.dtx,
            has_fec: self.inband_fec,
        })
    }

    fn decode_20ms(&mut self, payload: &[u8], out_pcm: &mut [i16]) -> Result<usize> {
        use audiopus::{MutSignals, packet::Packet};
        let packet = Packet::try_from(payload).context("invalid Opus packet")?;
        let signals = MutSignals::try_from(out_pcm).context("invalid PCM output slice")?;
        self.decoder
            .decode(Some(packet), signals, false)
            .context("libopus decode failed")
    }

    fn decode_fec_20ms(&mut self, next_payload: &[u8], out_pcm: &mut [i16]) -> Result<usize> {
        use audiopus::{MutSignals, packet::Packet};
        let packet = Packet::try_from(next_payload).context("invalid Opus FEC packet")?;
        let signals = MutSignals::try_from(out_pcm).context("invalid PCM output slice")?;
        self.decoder
            .decode(Some(packet), signals, true)
            .context("libopus FEC decode failed")
    }

    fn decode_plc_20ms(&mut self, out_pcm: &mut [i16]) -> Result<usize> {
        use audiopus::MutSignals;
        let signals = MutSignals::try_from(out_pcm).context("invalid PCM output slice")?;
        self.decoder
            .decode(None, signals, false)
            .context("libopus PLC decode failed")
    }

    fn set_packet_loss_perc(&mut self, loss_pct: u8) {
        let clamped = loss_pct.min(30);
        let _ = self.encoder.set_packet_loss_perc(clamped);
    }
}

pub fn create_audio_codec(
    codec: AudioCodecId,
    sample_rate: u32,
    opus_config: Option<&OpusConfig>,
    uplink: bool,
) -> Result<Box<dyn AudioCodec>> {
    match codec {
        AudioCodecId::PcmS16Le => Ok(Box::new(PcmPassThroughCodec::new(sample_rate))),
        AudioCodecId::Opus => {
            #[cfg(feature = "libopus")]
            {
                let mut cfg = opus_config.cloned().unwrap_or_default();
                cfg.sample_rate = sample_rate;
                Ok(Box::new(LibOpusCodec::new(&cfg, uplink)?))
            }
            #[cfg(not(feature = "libopus"))]
            {
                let _ = (opus_config, uplink);
                bail!("libopus feature is not enabled in this build of xopc-voice-media")
            }
        }
    }
}

/// Causal 15-tap Hamming-windowed sinc FIR anti-aliasing resampler (e.g., 48 kHz <-> 24/16 kHz).
pub struct FirResampler {
    source_rate: u32,
    target_rate: u32,
    kernel: Option<Vec<f32>>,
    fir_tail: Vec<f32>,
    pending: Vec<f32>,
    position: f64,
}

impl FirResampler {
    pub fn new(source_rate: u32, target_rate: u32) -> Result<Self> {
        if source_rate == 0 || target_rate == 0 {
            bail!("resampler sample rates must be positive");
        }
        let (kernel, fir_tail) = if source_rate > target_rate {
            const TAPS: usize = 15;
            let cutoff = (0.45 * (target_rate as f64 / source_rate as f64)).min(0.45);
            let center = (TAPS - 1) as f64 / 2.0;
            let mut k = vec![0.0_f32; TAPS];
            let mut sum = 0.0_f64;
            for (i, slot) in k.iter_mut().enumerate() {
                let n = i as f64 - center;
                let sinc = if n == 0.0 {
                    2.0 * cutoff
                } else {
                    (2.0 * std::f64::consts::PI * cutoff * n).sin() / (std::f64::consts::PI * n)
                };
                let hamming =
                    0.54 - 0.46 * (2.0 * std::f64::consts::PI * i as f64 / (TAPS - 1) as f64).cos();
                let v = sinc * hamming;
                *slot = v as f32;
                sum += v;
            }
            if sum > 0.0 {
                for slot in &mut k {
                    *slot = (*slot as f64 / sum) as f32;
                }
            }
            (Some(k), vec![0.0_f32; TAPS - 1])
        } else {
            (None, Vec::new())
        };

        Ok(Self {
            source_rate,
            target_rate,
            kernel,
            fir_tail,
            pending: Vec::new(),
            position: 0.0,
        })
    }

    pub fn push_i16(&mut self, input: &[i16]) -> Vec<i16> {
        if input.is_empty() {
            return Vec::new();
        }
        if self.source_rate == self.target_rate {
            return input.to_vec();
        }
        let mut floats: Vec<f32> = input.iter().map(|&s| s as f32 / 32_768.0).collect();
        if let Some(kernel) = &self.kernel {
            let tail_len = self.fir_tail.len();
            let mut extended = Vec::with_capacity(tail_len + floats.len());
            extended.extend_from_slice(&self.fir_tail);
            extended.extend_from_slice(&floats);
            let mut filtered = vec![0.0_f32; floats.len()];
            for i in 0..floats.len() {
                let mut acc = 0.0_f32;
                let base = i + tail_len;
                for (k, &coeff) in kernel.iter().enumerate() {
                    acc += extended[base - k] * coeff;
                }
                filtered[i] = acc;
            }
            self.fir_tail
                .copy_from_slice(&extended[extended.len() - tail_len..]);
            floats = filtered;
        }

        let mut combined = Vec::with_capacity(self.pending.len() + floats.len());
        combined.extend_from_slice(&self.pending);
        combined.extend_from_slice(&floats);

        let ratio = self.source_rate as f64 / self.target_rate as f64;
        let mut out = Vec::with_capacity((combined.len() as f64 / ratio) as usize + 1);
        while self.position + 1.0 < combined.len() as f64 {
            let left = self.position.floor() as usize;
            let frac = (self.position - left as f64) as f32;
            let sample = combined[left] * (1.0 - frac) + combined[left + 1] * frac;
            out.push((sample.clamp(-1.0, 1.0) * 32_767.0) as i16);
            self.position += ratio;
        }
        let consumed = (self.position.floor() as usize).min(combined.len().saturating_sub(1));
        self.pending = combined[consumed..].to_vec();
        self.position -= consumed as f64;
        out
    }
}

/// C1-continuous soft-knee tanh limiter preventing hard digital clipping.
pub fn soft_knee_limit_pcm(samples: &mut [i16], gain: f32) {
    const KNEE: f32 = 0.75;
    const HEADROOM: f32 = 1.0 - KNEE;
    for sample in samples.iter_mut() {
        let scaled = (*sample as f32 / 32_768.0) * gain;
        let abs_v = scaled.abs();
        let limited = if abs_v <= KNEE {
            scaled
        } else {
            let sign = scaled.signum();
            sign * (KNEE + HEADROOM * ((abs_v - KNEE) / HEADROOM).tanh())
        };
        *sample = (limited.clamp(-1.0, 1.0) * 32_767.0) as i16;
    }
}
