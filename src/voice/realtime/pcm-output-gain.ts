const OUTPUT_GAIN = 1.5;
const SOFT_KNEE_THRESHOLD = 24_000;
const PCM_MAX = 32_767;
const SOFT_KNEE_HEADROOM = PCM_MAX - SOFT_KNEE_THRESHOLD;

function softLimitSample(amplified: number): number {
  const abs = Math.abs(amplified);
  if (abs <= SOFT_KNEE_THRESHOLD) return Math.round(amplified);
  const limited = SOFT_KNEE_THRESHOLD + SOFT_KNEE_HEADROOM * Math.tanh((abs - SOFT_KNEE_THRESHOLD) / SOFT_KNEE_HEADROOM);
  return Math.max(-32_768, Math.min(PCM_MAX, Math.round(Math.sign(amplified) * limited)));
}

/** Raise conversational PCM output with soft-knee peak limiting to avoid harsh clipping. */
export function applyVoiceOutputGain(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength % 2 !== 0) throw new Error('Voice output must contain aligned PCM samples');
  const output = new Uint8Array(bytes.byteLength);
  const inputView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const outputView = new DataView(output.buffer);
  for (let offset = 0; offset < bytes.byteLength; offset += 2) {
    outputView.setInt16(offset, softLimitSample(inputView.getInt16(offset, true) * OUTPUT_GAIN), true);
  }
  return output;
}
