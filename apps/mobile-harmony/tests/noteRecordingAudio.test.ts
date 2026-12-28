import { describe, expect, it } from 'vitest';
import {
  NOTE_RECORDING_CODEC_PCM_S16LE,
  NOTE_RECORDING_MAX_DURATION_MS,
  NOTE_RECORDING_TRACK_MIX,
  xopcAudioLevel,
  xopcEncodeLiveAudioFrame,
  xopcFormatCaptureTime,
  xopcPcm16Wav,
  xopcPcmDurationMs,
} from '../entry/src/main/ets/common/noteRecordingAudio.ets';

describe('note recording audio helpers', () => {
  it('wraps 16 kHz mono PCM16 chunks in a valid standalone WAV header', () => {
    const pcm = new Uint8Array([1, 2, 3, 4]);
    const wav = xopcPcm16Wav([pcm.slice(0, 2), pcm.slice(2)]);
    const view = new DataView(wav.buffer);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(40);
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe('WAVE');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(4);
    expect(Array.from(wav.slice(44))).toEqual([1, 2, 3, 4]);
  });

  it('encodes binary live stream audio frames matching the Gateway wire layout', () => {
    const pcm = new Uint8Array([10, 20, 30, 40]);
    const buf = xopcEncodeLiveAudioFrame(NOTE_RECORDING_TRACK_MIX, 1250.5, pcm);
    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);
    expect(bytes.byteLength).toBe(14);
    expect(bytes[0]).toBe(NOTE_RECORDING_TRACK_MIX);
    expect(bytes[1]).toBe(NOTE_RECORDING_CODEC_PCM_S16LE);
    expect(view.getFloat64(2, true)).toBe(1250.5);
    expect(Array.from(bytes.slice(10))).toEqual([10, 20, 30, 40]);
  });

  it('computes duration, formatted time, and bounded audio levels', () => {
    expect(xopcPcmDurationMs(32000)).toBe(1000);
    expect(xopcPcmDurationMs(-100)).toBe(0);
    expect(xopcFormatCaptureTime(65000)).toBe('01:05');
    expect(xopcFormatCaptureTime(3600000)).toBe('01:00:00');
    expect(xopcFormatCaptureTime((2 * 3600 + 15 * 60 + 9) * 1000)).toBe('02:15:09');
    expect(xopcFormatCaptureTime(-5000)).toBe('00:00');
    expect(NOTE_RECORDING_MAX_DURATION_MS).toBeGreaterThanOrEqual(4 * 60 * 60 * 1000);
    expect(xopcAudioLevel(new Uint8Array())).toBe(0);
    const loud = new Uint8Array(160);
    const view = new DataView(loud.buffer);
    for (let index = 0; index < 80; index++) view.setInt16(index * 2, 20000, true);
    expect(xopcAudioLevel(loud)).toBe(1);
  });
});
