import { util } from '@kit.ArkTS';
import {
  XopcVoiceAudioCodec,
  XopcVoiceAudioFrame,
  XopcVoiceClientPayload,
  XopcVoiceFrameKind,
  XopcVoiceServerEvent,
  XopcVoiceUplinkFrame,
  XopcVoiceV4Frame,
} from '../model/voice';

export const XOPC_VOICE_PROTOCOL_VERSION: number = 4;
export const XOPC_VOICE_WS_PATH: string = '/api/voice/realtime/v4/ws';
export const XOPC_VOICE_PROXY_WS_PATH: string = '/api/realtime/v1/ws?transport=voice-v4';
export const XOPC_VOICE_HEADER_BYTES: number = 24;
export const XOPC_VOICE_MAGIC: number = 0x584f5034; // "XOP4"
export const XOPC_VOICE_MAX_FRAME_BYTES: number = 64 * 1024;
export const XOPC_VOICE_MAX_CONTROL_EVENT_BYTES: number = 128 * 1024;

export const XOPC_VOICE_FRAME_KIND_UPLINK: number = 1;
export const XOPC_VOICE_FRAME_KIND_DOWNLINK: number = 2;
export const XOPC_VOICE_FRAME_KIND_UPLINK_PROBE: number = 3;
export const XOPC_VOICE_FRAME_KIND_DOWNLINK_FEEDBACK: number = 4;

export const XOPC_VOICE_CODEC_PCM_S16LE: number = 1;
export const XOPC_VOICE_CODEC_OPUS: number = 2;

export const XOPC_VOICE_FLAG_START: number = 1 << 0;
export const XOPC_VOICE_FLAG_END: number = 1 << 1;
export const XOPC_VOICE_FLAG_DTX: number = 1 << 2;
export const XOPC_VOICE_FLAG_HAS_FEC: number = 1 << 3;
export const XOPC_VOICE_FLAG_BARGE_IN_MARKER: number = 1 << 4;

const XOPC_VOICE_MAX_FLAGS_MASK: number =
  XOPC_VOICE_FLAG_START |
  XOPC_VOICE_FLAG_END |
  XOPC_VOICE_FLAG_DTX |
  XOPC_VOICE_FLAG_HAS_FEC |
  XOPC_VOICE_FLAG_BARGE_IN_MARKER;

function xopcVoiceText(value: string): Uint8Array {
  return new util.TextEncoder().encodeInto(value);
}

function frameKindToByte(kind: XopcVoiceFrameKind): number {
  if (kind === 'uplink') return XOPC_VOICE_FRAME_KIND_UPLINK;
  if (kind === 'downlink') return XOPC_VOICE_FRAME_KIND_DOWNLINK;
  if (kind === 'uplinkProbe') return XOPC_VOICE_FRAME_KIND_UPLINK_PROBE;
  if (kind === 'downlinkFeedback') return XOPC_VOICE_FRAME_KIND_DOWNLINK_FEEDBACK;
  return 0;
}

function byteToFrameKind(value: number): XopcVoiceFrameKind | undefined {
  if (value === XOPC_VOICE_FRAME_KIND_UPLINK) return 'uplink';
  if (value === XOPC_VOICE_FRAME_KIND_DOWNLINK) return 'downlink';
  if (value === XOPC_VOICE_FRAME_KIND_UPLINK_PROBE) return 'uplinkProbe';
  if (value === XOPC_VOICE_FRAME_KIND_DOWNLINK_FEEDBACK) return 'downlinkFeedback';
  return undefined;
}

function codecToByte(codec: XopcVoiceAudioCodec): number {
  if (codec === 'pcm_s16le') return XOPC_VOICE_CODEC_PCM_S16LE;
  if (codec === 'opus') return XOPC_VOICE_CODEC_OPUS;
  return 0;
}

function byteToCodec(value: number): XopcVoiceAudioCodec | undefined {
  if (value === XOPC_VOICE_CODEC_PCM_S16LE) return 'pcm_s16le';
  if (value === XOPC_VOICE_CODEC_OPUS) return 'opus';
  return undefined;
}

export function xopcVoiceUuid(): string {
  return util.generateRandomUUID();
}

export function xopcVoiceClientMessage(
  type: string,
  payload: XopcVoiceClientPayload,
): string {
  return JSON.stringify({
    protocolVersion: XOPC_VOICE_PROTOCOL_VERSION,
    messageId: xopcVoiceUuid(),
    type,
    sentAt: Date.now(),
    payload,
  });
}

export function xopcParseVoiceEvent(raw: string): XopcVoiceServerEvent {
  if (xopcVoiceText(raw).byteLength > XOPC_VOICE_MAX_CONTROL_EVENT_BYTES) {
    throw new Error('PROTOCOL_ERROR');
  }
  const event = JSON.parse(raw) as XopcVoiceServerEvent;
  if (
    event.protocolVersion !== XOPC_VOICE_PROTOCOL_VERSION ||
    !event.sessionId ||
    !event.eventId ||
    !Number.isSafeInteger(event.seq) ||
    event.seq < 1 ||
    !event.type ||
    !event.payload
  ) {
    throw new Error('PROTOCOL_ERROR');
  }
  return event;
}

export function xopcIsVoiceV4Frame(value: ArrayBuffer | Uint8Array): boolean {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  if (bytes.byteLength < 5) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, false) === XOPC_VOICE_MAGIC && view.getUint8(4) === XOPC_VOICE_PROTOCOL_VERSION;
}

/**
 * Encodes an XOP4 24-byte big-endian binary frame matching packages/realtime-protocol/src/voice-frame-v4.ts.
 */
export function xopcEncodeVoiceV4Frame(frame: XopcVoiceV4Frame): ArrayBuffer {
  const kindByte = frameKindToByte(frame.kind);
  const codecByte = codecToByte(frame.codec);
  const flags = frame.flags ?? 0;
  const isControlProbe = frame.kind === 'uplinkProbe' || frame.kind === 'downlinkFeedback';
  const isDtx = (flags & XOPC_VOICE_FLAG_DTX) !== 0;

  if (
    !kindByte ||
    !codecByte ||
    !Number.isInteger(flags) ||
    flags < 0 ||
    (flags & ~XOPC_VOICE_MAX_FLAGS_MASK) !== 0 ||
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
    XOPC_VOICE_HEADER_BYTES + frame.payload.byteLength > XOPC_VOICE_MAX_FRAME_BYTES
  ) {
    throw new Error('INVALID_VOICE_FRAME');
  }

  if (!isControlProbe) {
    if (frame.codec === 'pcm_s16le') {
      if (frame.payload.byteLength === 0 || frame.payload.byteLength % 2 !== 0) {
        throw new Error('INVALID_VOICE_FRAME');
      }
    } else if (!isDtx && frame.payload.byteLength === 0) {
      throw new Error('INVALID_VOICE_FRAME');
    }
  }

  const out = new Uint8Array(XOPC_VOICE_HEADER_BYTES + frame.payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, XOPC_VOICE_MAGIC, false);
  view.setUint8(4, XOPC_VOICE_PROTOCOL_VERSION);
  view.setUint8(5, kindByte);
  view.setUint8(6, codecByte);
  view.setUint8(7, flags);
  view.setUint16(8, frame.connectionEpoch, false);
  view.setUint16(10, frame.durationMs, false);
  view.setUint32(12, frame.streamId, false);
  view.setUint32(16, frame.seq, false);
  view.setUint32(20, frame.timestampMs, false);
  out.set(frame.payload, XOPC_VOICE_HEADER_BYTES);
  return out.buffer;
}

/**
 * Decodes an XOP4 24-byte big-endian binary frame matching packages/realtime-protocol/src/voice-frame-v4.ts.
 */
export function xopcDecodeVoiceV4Frame(
  value: ArrayBuffer,
  expectedKind?: XopcVoiceFrameKind,
): XopcVoiceV4Frame {
  const bytes = new Uint8Array(value);
  if (bytes.byteLength < XOPC_VOICE_HEADER_BYTES || bytes.byteLength > XOPC_VOICE_MAX_FRAME_BYTES) {
    throw new Error('INVALID_VOICE_FRAME');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, false);
  const version = view.getUint8(4);
  const kind = byteToFrameKind(view.getUint8(5));
  const codec = byteToCodec(view.getUint8(6));
  const flags = view.getUint8(7);
  const connectionEpoch = view.getUint16(8, false);
  const durationMs = view.getUint16(10, false);
  const streamId = view.getUint32(12, false);
  const seq = view.getUint32(16, false);
  const timestampMs = view.getUint32(20, false);

  if (
    magic !== XOPC_VOICE_MAGIC ||
    version !== XOPC_VOICE_PROTOCOL_VERSION ||
    !kind ||
    (expectedKind !== undefined && kind !== expectedKind) ||
    !codec ||
    (flags & ~XOPC_VOICE_MAX_FLAGS_MASK) !== 0 ||
    connectionEpoch === 0 ||
    durationMs !== 20 ||
    streamId === 0 ||
    seq === 0
  ) {
    throw new Error('INVALID_VOICE_FRAME');
  }

  const payload = bytes.slice(XOPC_VOICE_HEADER_BYTES);
  const isControlProbe = kind === 'uplinkProbe' || kind === 'downlinkFeedback';
  const isDtx = (flags & XOPC_VOICE_FLAG_DTX) !== 0;

  if (!isControlProbe) {
    if (codec === 'pcm_s16le') {
      if (payload.byteLength === 0 || payload.byteLength % 2 !== 0) {
        throw new Error('INVALID_VOICE_FRAME');
      }
    } else if (!isDtx && payload.byteLength === 0) {
      throw new Error('INVALID_VOICE_FRAME');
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

export function xopcEncodeVoiceUplink(frame: XopcVoiceUplinkFrame): ArrayBuffer {
  let flags = frame.flags ?? 0;
  if (frame.start) flags |= XOPC_VOICE_FLAG_START;
  if (frame.end) flags |= XOPC_VOICE_FLAG_END;
  if (frame.dtx) flags |= XOPC_VOICE_FLAG_DTX;
  if (frame.hasFec) flags |= XOPC_VOICE_FLAG_HAS_FEC;
  if (frame.bargeInMarker) flags |= XOPC_VOICE_FLAG_BARGE_IN_MARKER;
  return xopcEncodeVoiceV4Frame({
    kind: 'uplink',
    codec: frame.codec ?? 'pcm_s16le',
    connectionEpoch: frame.connectionEpoch,
    durationMs: 20,
    streamId: frame.streamId,
    seq: frame.seq,
    timestampMs: Math.max(0, Math.round(frame.timestampMs)),
    flags,
    payload: frame.audio,
  });
}

export function xopcDecodeVoiceAudio(value: ArrayBuffer): XopcVoiceAudioFrame {
  const frame = xopcDecodeVoiceV4Frame(value, 'downlink');
  return {
    connectionEpoch: frame.connectionEpoch,
    streamId: frame.streamId,
    responseId: '',
    codec: frame.codec,
    flags: frame.flags ?? 0,
    seq: frame.seq,
    mediaTimestampMs: frame.timestampMs,
    durationMs: 20,
    audio: frame.payload,
  };
}
