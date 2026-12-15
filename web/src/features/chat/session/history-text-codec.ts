import { deflateSync, inflateSync } from 'fflate';

// Preserve UTF-16 offsets, including BOMs and isolated surrogate halves at segment boundaries.
export function packHistoryText(text: string) {
  const units = new Uint16Array(text.length);
  for (let i = 0; i < units.length; i++) units[i] = text.charCodeAt(i);
  const bytes = deflateSync(new Uint8Array(units.buffer), { level: 1 });
  const originalSize = /[\u0100-\uffff]/.test(text) ? units.byteLength : text.length;
  return bytes.length < originalSize * 0.9 ? bytes : null;
}

export function unpackHistoryText(bytes: Uint8Array, length: number) {
  const units = new Uint16Array(length);
  inflateSync(bytes, { out: new Uint8Array(units.buffer) });
  try {
    const encoding = new Uint8Array(new Uint16Array([1]).buffer)[0] ? 'utf-16le' : 'utf-16be';
    return new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(units);
  } catch {
    // TextDecoder rejects unpaired surrogates. Keep the exact original code units.
  }
  let text = '';
  for (let i = 0; i < length; i += 8192) text += String.fromCharCode(...units.subarray(i, i + 8192));
  return text;
}
