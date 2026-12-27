use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};

pub const XOP4_HEADER_BYTES: usize = 24;
pub const XOP4_MAGIC: u32 = 0x584f_5034; // "XOP4"
pub const XOP4_VERSION: u8 = 4;
pub const XOP4_MAX_FRAME_BYTES: usize = 64 * 1024;
pub const XOP4_MAX_DATAGRAM_BYTES: usize = 1_200;

pub const XOP4_FLAG_START: u8 = 1 << 0;
pub const XOP4_FLAG_END: u8 = 1 << 1;
pub const XOP4_FLAG_DTX: u8 = 1 << 2;
pub const XOP4_FLAG_HAS_FEC: u8 = 1 << 3;
pub const XOP4_FLAG_BARGE_IN_MARKER: u8 = 1 << 4;
const XOP4_MAX_FLAGS_MASK: u8 =
    XOP4_FLAG_START | XOP4_FLAG_END | XOP4_FLAG_DTX | XOP4_FLAG_HAS_FEC | XOP4_FLAG_BARGE_IN_MARKER;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u8)]
pub enum FrameKind {
    Uplink = 1,
    Downlink = 2,
    UplinkProbe = 3,
    DownlinkFeedback = 4,
}

impl FrameKind {
    pub fn from_byte(b: u8) -> Option<Self> {
        match b {
            1 => Some(Self::Uplink),
            2 => Some(Self::Downlink),
            3 => Some(Self::UplinkProbe),
            4 => Some(Self::DownlinkFeedback),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[repr(u8)]
pub enum AudioCodecId {
    PcmS16Le = 1,
    Opus = 2,
}

impl AudioCodecId {
    pub fn from_byte(b: u8) -> Option<Self> {
        match b {
            1 => Some(Self::PcmS16Le),
            2 => Some(Self::Opus),
            _ => None,
        }
    }
}

/// Compact 24-byte `XOP4` media frame matching `packages/realtime-protocol/src/voice-frame-v4.ts`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VoiceV4Frame {
    pub kind: FrameKind,
    pub codec: AudioCodecId,
    pub flags: u8,
    pub connection_epoch: u16,
    pub duration_ms: u16,
    pub stream_id: u32,
    pub seq: u32,
    pub timestamp_ms: u32,
    pub payload: Vec<u8>,
}

impl VoiceV4Frame {
    pub fn encode(&self) -> Result<Vec<u8>> {
        let is_control_probe = matches!(
            self.kind,
            FrameKind::UplinkProbe | FrameKind::DownlinkFeedback
        );
        let is_dtx = (self.flags & XOP4_FLAG_DTX) != 0;

        if (self.flags & !XOP4_MAX_FLAGS_MASK) != 0
            || self.connection_epoch == 0
            || self.duration_ms != 20
            || self.stream_id == 0
            || self.seq == 0
            || XOP4_HEADER_BYTES + self.payload.len() > XOP4_MAX_FRAME_BYTES
        {
            bail!("invalid XOP4 voice media header");
        }

        if !is_control_probe {
            match self.codec {
                AudioCodecId::PcmS16Le => {
                    if self.payload.is_empty() || self.payload.len() % 2 != 0 {
                        bail!("invalid XOP4 PCM payload length");
                    }
                }
                AudioCodecId::Opus => {
                    if !is_dtx && self.payload.is_empty() {
                        bail!("invalid XOP4 Opus payload length");
                    }
                }
            }
        }

        let mut out = Vec::with_capacity(XOP4_HEADER_BYTES + self.payload.len());
        out.extend_from_slice(&XOP4_MAGIC.to_be_bytes());
        out.push(XOP4_VERSION);
        out.push(self.kind as u8);
        out.push(self.codec as u8);
        out.push(self.flags);
        out.extend_from_slice(&self.connection_epoch.to_be_bytes());
        out.extend_from_slice(&self.duration_ms.to_be_bytes());
        out.extend_from_slice(&self.stream_id.to_be_bytes());
        out.extend_from_slice(&self.seq.to_be_bytes());
        out.extend_from_slice(&self.timestamp_ms.to_be_bytes());
        out.extend_from_slice(&self.payload);
        Ok(out)
    }

    pub fn decode(bytes: &[u8], expected_kind: Option<FrameKind>) -> Result<Self> {
        if bytes.len() < XOP4_HEADER_BYTES || bytes.len() > XOP4_MAX_FRAME_BYTES {
            bail!("invalid XOP4 voice media frame length");
        }
        let magic = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let version = bytes[4];
        let kind = FrameKind::from_byte(bytes[5]);
        let codec = AudioCodecId::from_byte(bytes[6]);
        let flags = bytes[7];
        let connection_epoch = u16::from_be_bytes([bytes[8], bytes[9]]);
        let duration_ms = u16::from_be_bytes([bytes[10], bytes[11]]);
        let stream_id = u32::from_be_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
        let seq = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let timestamp_ms = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);

        let (Some(kind), Some(codec)) = (kind, codec) else {
            bail!("invalid XOP4 kind or codec");
        };
        if magic != XOP4_MAGIC
            || version != XOP4_VERSION
            || expected_kind.is_some_and(|exp| exp != kind)
            || (flags & !XOP4_MAX_FLAGS_MASK) != 0
            || connection_epoch == 0
            || duration_ms != 20
            || stream_id == 0
            || seq == 0
        {
            bail!("invalid XOP4 voice media header");
        }

        let payload = bytes[XOP4_HEADER_BYTES..].to_vec();
        let is_control_probe = matches!(kind, FrameKind::UplinkProbe | FrameKind::DownlinkFeedback);
        let is_dtx = (flags & XOP4_FLAG_DTX) != 0;

        if !is_control_probe {
            match codec {
                AudioCodecId::PcmS16Le => {
                    if payload.is_empty() || payload.len() % 2 != 0 {
                        bail!("invalid XOP4 PCM payload length");
                    }
                }
                AudioCodecId::Opus => {
                    if !is_dtx && payload.is_empty() {
                        bail!("invalid XOP4 Opus payload length");
                    }
                }
            }
        }

        Ok(Self {
            kind,
            codec,
            flags,
            connection_epoch,
            duration_ms,
            stream_id,
            seq,
            timestamp_ms,
            payload,
        })
    }
}

pub fn is_xop4_frame(bytes: &[u8]) -> bool {
    bytes.len() >= 5
        && u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) == XOP4_MAGIC
        && bytes[4] == XOP4_VERSION
}
