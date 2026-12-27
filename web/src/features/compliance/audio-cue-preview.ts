import type { CompliancePolicySnapshot } from './compliance-api';

const MORSE_AI_SEGMENTS: ReadonlyArray<{ tone: boolean; units: number }> = [
  { tone: true, units: 1 },
  { tone: false, units: 1 },
  { tone: true, units: 3 },
  { tone: false, units: 3 },
  { tone: true, units: 1 },
  { tone: false, units: 1 },
  { tone: true, units: 1 },
];

/**
 * Plays a short Web Audio API preview of the TC260 §8.2b "AI" Morse rhythm cue
 * (default 800Hz, unit t=120ms, smooth 5ms fades) for onboarding & Settings preview.
 */
export async function playAigcMorseCueSample(
  policy: CompliancePolicySnapshot,
  signal?: AbortSignal,
): Promise<void> {
  if (typeof window === 'undefined' || signal?.aborted) return;
  const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;

  const ctx = new AudioCtx();
  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
  } catch {
    void ctx.close().catch(() => {});
    return;
  }
  if (signal?.aborted) {
    void ctx.close().catch(() => {});
    return;
  }

  const freq = Math.max(600, Math.min(1000, policy.voice.audioCueFrequencyHz || 800));
  const unitSec = Math.max(0.1, Math.min(0.15, (policy.voice.audioCueUnitMs || 120) / 1000));
  const fadeSec = 0.005;
  const peakGain = 0.16;

  let cursor = ctx.currentTime + 0.02;
  for (const segment of MORSE_AI_SEGMENTS) {
    const duration = segment.units * unitSec;
    if (segment.tone) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, cursor);

      gain.gain.setValueAtTime(0.0001, cursor);
      gain.gain.linearRampToValueAtTime(peakGain, cursor + fadeSec);
      gain.gain.setValueAtTime(peakGain, Math.max(cursor + fadeSec, cursor + duration - fadeSec));
      gain.gain.linearRampToValueAtTime(0.0001, cursor + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(cursor);
      osc.stop(cursor + duration + 0.005);
    }
    cursor += duration;
  }

  const totalMs = Math.ceil((cursor - ctx.currentTime + 0.05) * 1000);
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      void ctx.close().catch(() => {});
      resolve();
    };
    const timer = window.setTimeout(finish, totalMs);
    signal?.addEventListener('abort', finish, { once: true });
  });
}
