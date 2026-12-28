export const NOTE_RECORDING_SAMPLE_RATE: number = 16000;
export const NOTE_RECORDING_BYTES_PER_MS: number = 32;
export const NOTE_RECORDING_TRACK_MIX: number = 0;
export const NOTE_RECORDING_CODEC_PCM_S16LE: number = 1;
/** Max single-clip recording duration: 4 hours (~57.6 MB at 32 kbps AAC-LC). */
export const NOTE_RECORDING_MAX_DURATION_MS: number = 4 * 60 * 60 * 1000;
export const NOTE_RECORDING_AAC_BIT_RATE: number = 32000;
/** Fallback uncompressed WAV ceiling (~2h 11m at 16 kHz PCM16 mono, under 256 MiB gateway cap). */
export const NOTE_RECORDING_MAX_WAV_PCM_BYTES: number = 240 * 1024 * 1024;

/** Builds a 44-byte RIFF/WAVE header for 16 kHz mono signed 16-bit PCM. */
export function xopcWavHeader(pcmSize: number): Uint8Array {
  const safeSize = Math.max(0, Math.min(0x7fffffff - 36, Math.floor(pcmSize)));
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  xopcAscii(header, 0, 'RIFF');
  view.setUint32(4, 36 + safeSize, true);
  xopcAscii(header, 8, 'WAVE');
  xopcAscii(header, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, NOTE_RECORDING_SAMPLE_RATE, true);
  view.setUint32(28, NOTE_RECORDING_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  xopcAscii(header, 36, 'data');
  view.setUint32(40, safeSize, true);
  return header;
}

/** Converts 16 kHz mono signed 16-bit PCM into a standalone WAV file. */
export function xopcPcm16Wav(parts: Uint8Array[]): Uint8Array {
  let pcmSize = 0;
  parts.forEach((part: Uint8Array): void => { pcmSize += part.byteLength; });
  const wav = new Uint8Array(44 + pcmSize);
  wav.set(xopcWavHeader(pcmSize), 0);
  let offset = 44;
  parts.forEach((part: Uint8Array): void => { wav.set(part, offset); offset += part.byteLength; });
  return wav;
}

function xopcAscii(target: Uint8Array, offset: number, value: string): void {
  for (let index = 0; index < value.length; index++) target[offset + index] = value.charCodeAt(index);
}

/** Encodes a binary audio frame for the live note recording WebSocket protocol. */
export function xopcEncodeLiveAudioFrame(track: number, audioOffsetMs: number, pcm: Uint8Array): ArrayBuffer {
  const frame = new Uint8Array(10 + pcm.byteLength);
  const view = new DataView(frame.buffer);
  frame[0] = track & 0xff;
  frame[1] = NOTE_RECORDING_CODEC_PCM_S16LE;
  view.setFloat64(2, Math.max(0, audioOffsetMs), true);
  frame.set(pcm, 10);
  return frame.buffer;
}

export function xopcPcmDurationMs(byteLength: number): number {
  return Math.floor(Math.max(0, byteLength) / NOTE_RECORDING_BYTES_PER_MS);
}

export function xopcAudioLevel(bytes: Uint8Array): number {
  if (bytes.byteLength < 2) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = Math.floor(bytes.byteLength / 2);
  const stride = Math.max(1, Math.floor(samples / 80));
  let total = 0;
  let count = 0;
  for (let index = 0; index < samples; index += stride) {
    total += Math.abs(view.getInt16(index * 2, true));
    count++;
  }
  return count ? Math.min(1, total / count / 9000) : 0;
}

export function xopcFormatCaptureTime(milliseconds: number): string {
  const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60).toString().padStart(2, '0');
  const seconds = (totalSeconds % 60).toString().padStart(2, '0');
  if (hours > 0) {
    return hours.toString().padStart(2, '0') + ':' + minutes + ':' + seconds;
  }
  return minutes + ':' + seconds;
}
