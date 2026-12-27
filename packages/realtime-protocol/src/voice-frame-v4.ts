export const VOICE_V4_FRAME_HEADER_BYTES = 24 as const;
const MAGIC = 0x584f5034; // "XOP4"
const VERSION = 4;
const MAX_FRAME_BYTES = 64 * 1024;
export const VOICE_V4_MAX_DATAGRAM_BYTES = 1_200 as const;

export const VOICE_V4_FRAME_KIND = {
  uplink: 1,
  downlink: 2,
  uplinkProbe: 3,
  downlinkFeedback: 4,
} as const;

export type VoiceV4FrameKind = keyof typeof VOICE_V4_FRAME_KIND;

export const VOICE_V4_FRAME_CODEC = {
  pcm_s16le: 1,
  opus: 2,
} as const;

export type VoiceV4FrameCodec = keyof typeof VOICE_V4_FRAME_CODEC;

export const VOICE_V4_FRAME_FLAGS = {
  start: 1 << 0,
  end: 1 << 1,
  dtx: 1 << 2,
  hasFec: 1 << 3,
  bargeInMarker: 1 << 4,
} as const;

const MAX_FLAGS_MASK =
  VOICE_V4_FRAME_FLAGS.start |
  VOICE_V4_FRAME_FLAGS.end |
  VOICE_V4_FRAME_FLAGS.dtx |
  VOICE_V4_FRAME_FLAGS.hasFec |
  VOICE_V4_FRAME_FLAGS.bargeInMarker;

const KIND_FROM_BYTE: Record<number, VoiceV4FrameKind> = {
  1: 'uplink',
  2: 'downlink',
  3: 'uplinkProbe',
  4: 'downlinkFeedback',
};

const CODEC_FROM_BYTE: Record<number, VoiceV4FrameCodec> = {
  1: 'pcm_s16le',
  2: 'opus',
};

export interface VoiceV4AudioFrame {
  kind: VoiceV4FrameKind;
  codec: VoiceV4FrameCodec;
  connectionEpoch: number;
  durationMs: 20;
  streamId: number;
  seq: number;
  timestampMs: number;
  flags?: number;
  payload: Uint8Array;
}

export function encodeVoiceV4Frame(frame: VoiceV4AudioFrame): Uint8Array {
  const kindByte = VOICE_V4_FRAME_KIND[frame.kind];
  const codecByte = VOICE_V4_FRAME_CODEC[frame.codec];
  const flags = frame.flags ?? 0;
  const isControlProbe = frame.kind === 'uplinkProbe' || frame.kind === 'downlinkFeedback';
  const isDtx = (flags & VOICE_V4_FRAME_FLAGS.dtx) !== 0;

  if (
    !kindByte ||
    !codecByte ||
    !Number.isInteger(flags) ||
    flags < 0 ||
    (flags & ~MAX_FLAGS_MASK) !== 0 ||
    !Number.isInteger(frame.connectionEpoch) ||
    frame.connectionEpoch < 1 ||
    frame.connectionEpoch > 0xffff ||
    frame.durationMs !== 20 ||
    !Number.isInteger(frame.streamId) ||
    frame.streamId < 1 ||
    frame.streamId > 0xffffffff ||
    !Number.isInteger(frame.seq) ||
    frame.seq < 1 ||
    frame.seq > 0xffffffff ||
    !Number.isInteger(frame.timestampMs) ||
    frame.timestampMs < 0 ||
    frame.timestampMs > 0xffffffff ||
    VOICE_V4_FRAME_HEADER_BYTES + frame.payload.byteLength > MAX_FRAME_BYTES
  ) {
    throw new Error('Invalid XOP4 voice media frame');
  }

  if (!isControlProbe) {
    if (frame.codec === 'pcm_s16le') {
      if (frame.payload.byteLength === 0 || frame.payload.byteLength % 2 !== 0) {
        throw new Error('Invalid XOP4 PCM payload length');
      }
    } else if (!isDtx && frame.payload.byteLength === 0) {
      throw new Error('Invalid XOP4 Opus payload length');
    }
  }

  const out = new Uint8Array(VOICE_V4_FRAME_HEADER_BYTES + frame.payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, false);
  view.setUint8(4, VERSION);
  view.setUint8(5, kindByte);
  view.setUint8(6, codecByte);
  view.setUint8(7, flags);
  view.setUint16(8, frame.connectionEpoch, false);
  view.setUint16(10, frame.durationMs, false);
  view.setUint32(12, frame.streamId, false);
  view.setUint32(16, frame.seq, false);
  view.setUint32(20, frame.timestampMs, false);
  out.set(frame.payload, VOICE_V4_FRAME_HEADER_BYTES);
  return out;
}

export function decodeVoiceV4Frame(
  bytes: Uint8Array,
  expectedKind?: VoiceV4FrameKind,
): VoiceV4AudioFrame {
  if (bytes.byteLength < VOICE_V4_FRAME_HEADER_BYTES || bytes.byteLength > MAX_FRAME_BYTES) {
    throw new Error('Invalid XOP4 voice media frame length');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, false);
  const version = view.getUint8(4);
  const kind = KIND_FROM_BYTE[view.getUint8(5)];
  const codec = CODEC_FROM_BYTE[view.getUint8(6)];
  const flags = view.getUint8(7);
  const connectionEpoch = view.getUint16(8, false);
  const durationMs = view.getUint16(10, false);
  const streamId = view.getUint32(12, false);
  const seq = view.getUint32(16, false);
  const timestampMs = view.getUint32(20, false);

  if (
    magic !== MAGIC ||
    version !== VERSION ||
    !kind ||
    (expectedKind && kind !== expectedKind) ||
    !codec ||
    (flags & ~MAX_FLAGS_MASK) !== 0 ||
    connectionEpoch === 0 ||
    durationMs !== 20 ||
    streamId === 0 ||
    seq === 0
  ) {
    throw new Error('Invalid XOP4 voice media header');
  }

  const payload = bytes.slice(VOICE_V4_FRAME_HEADER_BYTES);
  const isControlProbe = kind === 'uplinkProbe' || kind === 'downlinkFeedback';
  const isDtx = (flags & VOICE_V4_FRAME_FLAGS.dtx) !== 0;

  if (!isControlProbe) {
    if (codec === 'pcm_s16le') {
      if (payload.byteLength === 0 || payload.byteLength % 2 !== 0) {
        throw new Error('Invalid XOP4 PCM payload length');
      }
    } else if (!isDtx && payload.byteLength === 0) {
      throw new Error('Invalid XOP4 Opus payload length');
    }
  }

  return {
    kind,
    codec,
    connectionEpoch,
    durationMs: 20,
    streamId,
    seq,
    timestampMs,
    flags,
    payload,
  };
}

export function isVoiceV4Frame(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 5) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, false) === MAGIC && view.getUint8(4) === VERSION;
}
