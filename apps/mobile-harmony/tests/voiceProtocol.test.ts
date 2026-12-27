import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  decodeVoiceV4Frame,
  encodeVoiceV4Frame,
} from '../../../packages/realtime-protocol/src/voice-frame-v4';
import { voiceClientMessageV4Schema } from '../../../packages/realtime-protocol/src/voice-v4';

beforeAll(() => {
  vi.doMock('@kit.ArkTS', () => ({
    util: {
      generateRandomUUID: () => '00000000-0000-4000-8000-000000000000',
      TextEncoder: class {
        encodeInto(value: string): Uint8Array {
          return new TextEncoder().encode(value);
        }
      },
      TextDecoder: class {
        decodeToString(value: Uint8Array): string {
          return new TextDecoder('utf-8', { fatal: true }).decode(value);
        }
      },
    },
  }));
});

describe('Harmony voice protocol v4', () => {
  it('exposes v4-only protocol constants and endpoints', async () => {
    const protocol = await import('../entry/src/main/ets/common/voiceProtocol.ets');
    expect(protocol.XOPC_VOICE_PROTOCOL_VERSION).toBe(4);
    expect(protocol.XOPC_VOICE_WS_PATH).toBe('/api/voice/realtime/v4/ws');
    expect(protocol.XOPC_VOICE_PROXY_WS_PATH).toBe('/api/realtime/v1/ws?transport=voice-v4');
    expect(protocol.XOPC_VOICE_HEADER_BYTES).toBe(24);
    expect(protocol.XOPC_VOICE_MAGIC).toBe(0x584f5034);
  });

  it('encodes and decodes XOP4 24-byte frames byte-for-byte compatible with realtime-protocol', async () => {
    const protocol = await import('../entry/src/main/ets/common/voiceProtocol.ets');
    const pcmPayload = new Uint8Array(640);
    for (let i = 0; i < pcmPayload.length; i++) pcmPayload[i] = i & 0xff;

    const harmonyEncoded = new Uint8Array(
      protocol.xopcEncodeVoiceUplink({
        connectionEpoch: 2,
        streamId: 17,
        seq: 3,
        timestampMs: 40,
        start: true,
        end: false,
        audio: pcmPayload,
      }),
    );

    const sharedEncoded = encodeVoiceV4Frame({
      kind: 'uplink',
      codec: 'pcm_s16le',
      connectionEpoch: 2,
      durationMs: 20,
      streamId: 17,
      seq: 3,
      timestampMs: 40,
      flags: protocol.XOPC_VOICE_FLAG_START,
      payload: pcmPayload,
    });

    expect(harmonyEncoded.byteLength).toBe(24 + 640);
    expect(Array.from(harmonyEncoded)).toEqual(Array.from(sharedEncoded));
    expect(protocol.xopcIsVoiceV4Frame(harmonyEncoded)).toBe(true);

    const decodedByShared = decodeVoiceV4Frame(harmonyEncoded, 'uplink');
    expect(decodedByShared).toMatchObject({
      kind: 'uplink',
      codec: 'pcm_s16le',
      connectionEpoch: 2,
      durationMs: 20,
      streamId: 17,
      seq: 3,
      timestampMs: 40,
      flags: 1,
    });
    expect(Array.from(decodedByShared.payload)).toEqual(Array.from(pcmPayload));
  });

  it('roundtrips downlink PCM and Opus (including DTX zero-payload) XOP4 frames', async () => {
    const protocol = await import('../entry/src/main/ets/common/voiceProtocol.ets');
    const downlinkBytes = encodeVoiceV4Frame({
      kind: 'downlink',
      codec: 'pcm_s16le',
      connectionEpoch: 5,
      durationMs: 20,
      streamId: 9,
      seq: 12,
      timestampMs: 240,
      flags: protocol.XOPC_VOICE_FLAG_HAS_FEC,
      payload: new Uint8Array(960).fill(7),
    });

    const decoded = protocol.xopcDecodeVoiceAudio(downlinkBytes.buffer.slice(downlinkBytes.byteOffset, downlinkBytes.byteOffset + downlinkBytes.byteLength));
    expect(decoded.connectionEpoch).toBe(5);
    expect(decoded.streamId).toBe(9);
    expect(decoded.codec).toBe('pcm_s16le');
    expect(decoded.flags).toBe(protocol.XOPC_VOICE_FLAG_HAS_FEC);
    expect(decoded.seq).toBe(12);
    expect(decoded.mediaTimestampMs).toBe(240);
    expect(decoded.durationMs).toBe(20);
    expect(decoded.audio.byteLength).toBe(960);

    const opusDtx = protocol.xopcEncodeVoiceV4Frame({
      kind: 'uplink',
      codec: 'opus',
      connectionEpoch: 3,
      durationMs: 20,
      streamId: 4,
      seq: 8,
      timestampMs: 160,
      flags: protocol.XOPC_VOICE_FLAG_DTX,
      payload: new Uint8Array(0),
    });
    const decodedDtx = protocol.xopcDecodeVoiceV4Frame(opusDtx, 'uplink');
    expect(decodedDtx.codec).toBe('opus');
    expect(decodedDtx.payload.byteLength).toBe(0);
    expect(decodedDtx.flags).toBe(protocol.XOPC_VOICE_FLAG_DTX);
  });

  it('rejects malformed frames and retired XOP3 frames', async () => {
    const protocol = await import('../entry/src/main/ets/common/voiceProtocol.ets');
    expect(() => protocol.xopcDecodeVoiceAudio(new ArrayBuffer(23))).toThrow('INVALID_VOICE_FRAME');
    expect(() => protocol.xopcDecodeVoiceAudio(new ArrayBuffer(24))).toThrow('INVALID_VOICE_FRAME');

    // Retired XOP3 magic (0x584f5033)
    const v3Bytes = new Uint8Array(64);
    const v3View = new DataView(v3Bytes.buffer);
    v3View.setUint32(0, 0x584f5033, false);
    v3View.setUint8(4, 3);
    expect(protocol.xopcIsVoiceV4Frame(v3Bytes)).toBe(false);
    expect(() => protocol.xopcDecodeVoiceAudio(v3Bytes.buffer)).toThrow('INVALID_VOICE_FRAME');

    // Odd PCM byte length
    expect(() =>
      protocol.xopcEncodeVoiceUplink({
        connectionEpoch: 1,
        streamId: 1,
        seq: 1,
        timestampMs: 0,
        audio: new Uint8Array(3),
      }),
    ).toThrow('INVALID_VOICE_FRAME');

    // Non-DTX empty Opus frame rejected
    expect(() =>
      protocol.xopcEncodeVoiceV4Frame({
        kind: 'uplink',
        codec: 'opus',
        connectionEpoch: 1,
        durationMs: 20,
        streamId: 1,
        seq: 1,
        timestampMs: 0,
        flags: 0,
        payload: new Uint8Array(0),
      }),
    ).toThrow('INVALID_VOICE_FRAME');
  });

  it('emits v4-only client messages and rejects v3 server events', async () => {
    const protocol = await import('../entry/src/main/ets/common/voiceProtocol.ets');
    const serialized = protocol.xopcVoiceClientMessage('approval.decision', {
      requestId: 'req-1',
      decision: 'approve',
      source: 'tap',
    });
    const parsed = JSON.parse(serialized) as Record<string, unknown>;
    expect(parsed.protocolVersion).toBe(4);
    expect(parsed.type).toBe('approval.decision');
    expect(parsed.payload).toEqual({
      requestId: 'req-1',
      decision: 'approve',
      source: 'tap',
    });

    const v3Event = JSON.stringify({
      protocolVersion: 3,
      eventId: 'ev-1',
      seq: 1,
      type: 'session.ready',
      sentAt: Date.now(),
      sessionId: 'sess-1',
      payload: {},
    });
    expect(() => protocol.xopcParseVoiceEvent(v3Event)).toThrow('PROTOCOL_ERROR');

    const v4Event = JSON.stringify({
      protocolVersion: 4,
      eventId: 'ev-2',
      seq: 2,
      type: 'agent.artifact',
      sentAt: Date.now(),
      sessionId: 'sess-1',
      payload: {
        taskId: 'task-1',
        artifactId: 'art-1',
        kind: 'summary',
        title: 'Build report',
        preview: 'All checks passed',
      },
    });
    expect(protocol.xopcParseVoiceEvent(v4Event).type).toBe('agent.artifact');
  });

  it('serializes media.transport.fallback (websocket-pcm, <=160-char reason) and barge_in.local valid against voice-v4 schema', async () => {
    const protocol = await import('../entry/src/main/ets/common/voiceProtocol.ets');
    const fallbackMsg = JSON.parse(
      protocol.xopcVoiceClientMessage('media.transport.fallback', {
        from: 'quic-opus',
        to: 'websocket-pcm',
        reason: 'OHAUDIO_RENDERER_START_FAILED'.padEnd(160, '_'),
      }),
    );
    expect(voiceClientMessageV4Schema.safeParse(fallbackMsg).success).toBe(true);

    const bargeInMsg = JSON.parse(
      protocol.xopcVoiceClientMessage('barge_in.local', {
        responseId: 'resp-1',
        playedDurationMs: 240,
        detectedAtMs: Date.now(),
      }),
    );
    expect(voiceClientMessageV4Schema.safeParse(bargeInMsg).success).toBe(true);
  });

  it('surfaces held call status and unhold action in VoiceCallView with EN/ZH resources and design tokens only', () => {
    const viewSource = readFileSync(new URL('../entry/src/main/ets/view/VoiceCallView.ets', import.meta.url), 'utf8');
    const baseStrings = JSON.parse(
      readFileSync(new URL('../entry/src/main/resources/base/element/string.json', import.meta.url), 'utf8'),
    ) as { string: Array<{ name: string; value: string }> };
    const zhStrings = JSON.parse(
      readFileSync(new URL('../entry/src/main/resources/zh_CN/element/string.json', import.meta.url), 'utf8'),
    ) as { string: Array<{ name: string; value: string }> };

    expect(viewSource).toContain('this.call.held');
    expect(viewSource).toContain("app.string.voice_call_held");
    expect(viewSource).toContain("app.string.voice_call_held_hint");
    expect(viewSource).toContain("app.string.voice_call_unhold");
    expect(viewSource).toContain('this.call.setHeld(false)');
    // Enforce zero raw hex colors, borders, shadows, or dividers in VoiceCallView
    expect(viewSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(viewSource).not.toMatch(/\.border\s*\(|\.shadow\s*\(|Divider\s*\(/);

    const baseMap = new Map(baseStrings.string.map((entry) => [entry.name, entry.value]));
    const zhMap = new Map(zhStrings.string.map((entry) => [entry.name, entry.value]));
    for (const key of ['voice_call_held', 'voice_call_held_hint', 'voice_call_unhold']) {
      expect(baseMap.get(key)).toBeTruthy();
      expect(zhMap.get(key)).toBeTruthy();
    }
  });
});
