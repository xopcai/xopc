import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PcmPlayer, REALTIME_VOICE_OUTPUT_GAIN } from '../pcm-player';

function createSource() {
  return { buffer: null, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null };
}

interface FakeAudioParam {
  value: number;
  cancelScheduledValues?: ReturnType<typeof vi.fn>;
  setTargetAtTime?: ReturnType<typeof vi.fn>;
  setValueAtTime?: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime?: ReturnType<typeof vi.fn>;
}

interface FakeAudioNode {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface FakeGainNode extends FakeAudioNode {
  gain: FakeAudioParam & Required<Pick<FakeAudioParam, 'cancelScheduledValues' | 'setTargetAtTime' | 'setValueAtTime'>>;
}

interface FakeCompressorNode extends FakeAudioNode {
  threshold: FakeAudioParam;
  knee: FakeAudioParam;
  ratio: FakeAudioParam;
  attack: FakeAudioParam;
  release: FakeAudioParam;
}

class FakeAudioContext {
  currentTime = 0;
  state = 'running';
  destination = {};
  sources: ReturnType<typeof createSource>[] = [];
  gains: FakeGainNode[] = [];
  compressors: FakeCompressorNode[] = [];
  oscillators: Array<{ frequency: { value: number }; type: string; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; onended: (() => void) | null }> = [];
  createGain(): FakeGainNode {
    const gain = { connect: vi.fn(), disconnect: vi.fn(), gain: {
      value: 1, cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(),
    } };
    this.gains.push(gain);
    return gain;
  }
  createDynamicsCompressor(): FakeCompressorNode {
    const compressor = {
      connect: vi.fn(), disconnect: vi.fn(),
      threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 },
      attack: { value: 0 }, release: { value: 0 },
    };
    this.compressors.push(compressor);
    return compressor;
  }
  createBuffer(_channels: number, samples: number, rate: number) {
    return { duration: samples / rate, copyToChannel: vi.fn() };
  }
  createBufferSource() {
    const source = createSource();
    this.sources.push(source);
    return source;
  }
  createOscillator() {
    const oscillator = { frequency: { value: 0 }, type: 'sine', connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null };
    this.oscillators.push(oscillator);
    return oscillator;
  }
  async resume() {}
  async close() { this.state = 'closed'; }
}

describe('PcmPlayer', () => {
  let context: FakeAudioContext;
  beforeEach(() => {
    context = new FakeAudioContext();
    vi.stubGlobal('AudioContext', class { constructor() { return context; } });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('starts a soft delayed ringback and stops it before another pulse', async () => {
    vi.useFakeTimers();
    const player = new PcmPlayer();
    player.startRingback();
    vi.advanceTimersByTime(499);
    expect(context.oscillators).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(context.oscillators.map((oscillator) => oscillator.frequency.value)).toEqual([392, 494]);
    vi.advanceTimersByTime(3_000);
    expect(context.oscillators).toHaveLength(4);
    player.stopRingback();
    expect(context.gains[1].gain.setTargetAtTime).toHaveBeenLastCalledWith(0, context.currentTime, 0.025);
    vi.advanceTimersByTime(3_000);
    expect(context.oscillators).toHaveLength(4);
    await player.close();
  });

  it('stays silent when the call connects before the ringback delay', async () => {
    vi.useFakeTimers();
    const player = new PcmPlayer();
    player.startRingback();
    player.stopRingback();
    vi.advanceTimersByTime(3_000);
    expect(context.oscillators).toHaveLength(0);
    await player.close();
  });

  it('reports the scheduled start delay including jitter pre-roll and buffered audio', () => {
    const player = new PcmPlayer();
    const played = vi.fn();
    expect(player.enqueue(new ArrayBuffer(960), played)).toBeCloseTo(48);
    expect(player.enqueue(new ArrayBuffer(960), played)).toBeCloseTo(68);
    player.clear();
    expect(player.enqueue(new ArrayBuffer(960), played)).toBeCloseTo(48);
  });

  it('respects custom sampleRate when scheduling PCM chunks', () => {
    const player = new PcmPlayer();
    const played = vi.fn();
    // 16_000 Hz * 2 bytes/sample * 0.5s = 16_000 bytes
    expect(player.enqueue(new ArrayBuffer(16_000), played, 16_000)).toBeCloseTo(48);
    expect(player.enqueue(new ArrayBuffer(16_000), played, 16_000)).toBeCloseTo(548);
  });

  it('keeps a fast audio burst and acknowledges only completed playback', () => {
    const player = new PcmPlayer();
    const played = vi.fn();
    for (let i = 0; i < 4; i += 1) player.enqueue(new ArrayBuffer(48_000), played);
    expect(context.sources).toHaveLength(4);
    expect(context.sources[3].start).toHaveBeenCalledWith(3.048);
    expect(played).not.toHaveBeenCalled();
    expect(player.hasPendingAudio).toBe(true);
    context.sources.forEach((source) => source.onended?.());
    expect(played).toHaveBeenCalledTimes(4);
    expect(player.hasPendingAudio).toBe(false);
  });

  it('uses unity output gain through a protective peak limiter and preserves relative ducking', () => {
    const player = new PcmPlayer();
    const gain = context.gains[0];
    const limiter = context.compressors[0];
    expect(REALTIME_VOICE_OUTPUT_GAIN).toBe(1.0);
    expect(gain.gain.value).toBe(REALTIME_VOICE_OUTPUT_GAIN);
    expect(gain.connect).toHaveBeenCalledWith(limiter);
    expect(limiter.connect).toHaveBeenCalledWith(context.destination);
    expect(limiter.threshold.value).toBe(-6);
    player.duck(true);
    expect(gain.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      REALTIME_VOICE_OUTPUT_GAIN * 0.15,
      context.currentTime,
      0.015,
    );
    player.duck(false);
    expect(gain.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      REALTIME_VOICE_OUTPUT_GAIN,
      context.currentTime,
      0.015,
    );
  });

  it('restores unconfirmed local ducking and hands off to confirmed speech', () => {
    vi.useFakeTimers();
    const player = new PcmPlayer();
    const gain = context.gains[0].gain;
    player.enqueue(new ArrayBuffer(48_000), vi.fn());
    player.duckForVoiceOnset();
    expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(REALTIME_VOICE_OUTPUT_GAIN * 0.55, 0, 0.015);
    vi.advanceTimersByTime(280);
    expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(REALTIME_VOICE_OUTPUT_GAIN, 0, 0.015);
    player.duckForVoiceOnset();
    player.duck(true);
    vi.advanceTimersByTime(280);
    expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(REALTIME_VOICE_OUTPUT_GAIN * 0.15, 0, 0.015);
    player.clear();
    expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(REALTIME_VOICE_OUTPUT_GAIN, 0, 0.015);
  });

  it('does not acknowledge audio discarded by clear or close', async () => {
    const player = new PcmPlayer();
    const played = vi.fn();
    player.enqueue(new ArrayBuffer(48_000), played);
    const staleEnded = context.sources[0].onended;
    player.clear();
    staleEnded?.();
    expect(player.hasPendingAudio).toBe(false);
    expect(played).not.toHaveBeenCalled();
    expect(context.sources[0].stop).toHaveBeenCalledOnce();
    player.enqueue(new ArrayBuffer(48_000), played);
    await player.close();
    expect(context.state).toBe('closed');
    expect(played).not.toHaveBeenCalled();
  });

  it('recovers smoothly with pre-roll lead after a real queue underrun', () => {
    const player = new PcmPlayer();
    player.enqueue(new ArrayBuffer(48_000), vi.fn());
    context.sources[0].onended?.();
    context.currentTime = 1.5;
    player.enqueue(new ArrayBuffer(48_000), vi.fn());
    expect(context.sources[1].start).toHaveBeenCalledWith(1.535);
  });

  it('restores initial 48ms pre-roll on the next turn after resetTurn()', () => {
    const player = new PcmPlayer();
    player.enqueue(new ArrayBuffer(48_000), vi.fn());
    // While audio is still playing, resetTurn() is a no-op so active playback is undisturbed.
    player.resetTurn();
    context.sources[0].onended?.();
    player.resetTurn();
    context.currentTime = 1.5;
    player.enqueue(new ArrayBuffer(48_000), vi.fn());
    expect(context.sources[1].start).toHaveBeenCalledWith(1.548);
  });

  it('stops and disconnects fading sources when clear() or close() interrupts fadeOutAndClear()', async () => {
    vi.useFakeTimers();
    const player = new PcmPlayer();
    player.enqueue(new ArrayBuffer(48_000), vi.fn());
    const source1 = context.sources[0];
    player.fadeOutAndClear(20);
    expect(source1.stop).not.toHaveBeenCalled();

    // Interrupting mid-fade via clear() must immediately stop & disconnect fading source1
    player.clear();
    expect(source1.stop).toHaveBeenCalledOnce();
    expect(source1.disconnect).toHaveBeenCalledOnce();

    // Calling fadeOutAndClear() twice stops the first batch immediately
    player.enqueue(new ArrayBuffer(48_000), vi.fn());
    const source2 = context.sources[1];
    player.fadeOutAndClear(20);
    player.enqueue(new ArrayBuffer(48_000), vi.fn());
    const source3 = context.sources[2];
    player.fadeOutAndClear(20);
    expect(source2.stop).toHaveBeenCalledOnce();
    expect(source2.disconnect).toHaveBeenCalledOnce();
    expect(source3.stop).not.toHaveBeenCalled();

    await player.close();
    expect(source3.stop).toHaveBeenCalledOnce();
    expect(source3.disconnect).toHaveBeenCalledOnce();
  });
});
