// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messages } from '@/i18n/messages';
import { useVoicePreferencesStore } from '@/stores/voice-preferences-store';

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  preflight: vi.fn(),
  capture: vi.fn(),
  fetchStatus: vi.fn(),
}));
vi.mock('@/features/voice/realtime/voice-session-client', () => ({
  VoiceSessionClient: { connect: mocks.connect, preflight: mocks.preflight },
}));
vi.mock('@xopcai/composer-core/pcm-wav-recorder', () => ({
  PcmFrameCapture: { start: mocks.capture },
  PcmStreamEncoder: class { push() { return new ArrayBuffer(2); } },
}));
vi.mock('../voice-config-api', async (original) => ({
  ...(await original<typeof import('../voice-config-api')>()),
  fetchRealtimeVoiceStatus: mocks.fetchStatus,
}));

import {
  VoiceDiagnostics,
  assessEchoLeak,
  computeTimeDomainRms,
  resolveTransportReadiness,
} from '../voice-diagnostics';

class FakeDiagnosticAudioContext {
  currentTime = 0;
  state = 'running';
  destination = {};
  oscillators: Array<{
    type: string;
    frequency: { value: number };
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }> = [];
  setSinkId = vi.fn(async (_deviceId: string) => undefined);
  resume = vi.fn(async () => undefined);
  close = vi.fn(async () => { this.state = 'closed'; });
  analyserSampleValue = 0.01;
  private analyserReadCount = 0;

  createGain() {
    return {
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
  }

  createOscillator() {
    const osc = {
      type: 'sine',
      frequency: { value: 0 },
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    this.oscillators.push(osc);
    return osc;
  }

  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }

  createAnalyser() {
    return {
      fftSize: 1024,
      disconnect: vi.fn(),
      getFloatTimeDomainData: (arr: Float32Array) => {
        this.analyserReadCount += 1;
        // First 3 reads are baseline (quiet), subsequent reads return configured probe amplitude.
        const amp = this.analyserReadCount <= 3 ? 0.004 : this.analyserSampleValue;
        arr.fill(amp);
      },
    };
  }
}

describe('voice diagnostics pure helpers', () => {
  it('computes RMS and classifies echo leak ratings cleanly', () => {
    expect(computeTimeDomainRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
    expect(computeTimeDomainRms(new Float32Array())).toBe(0);

    expect(assessEchoLeak({ baselineRms: 0.005, probeRms: 0.015, echoCancellation: true }).rating).toBe('good');
    expect(assessEchoLeak({ baselineRms: 0.005, probeRms: 0.08, echoCancellation: true }).rating).toBe('warning');
    expect(assessEchoLeak({ baselineRms: 0.005, probeRms: 0.01, echoCancellation: false }).rating).toBe('warning');
    expect(assessEchoLeak({ baselineRms: 0.005, probeRms: 0.18, echoCancellation: true }).rating).toBe('check_headset');
  });

  it('resolves preferred media transport from gateway capabilities and browser WebRTC support', () => {
    const base = {
      enabled: true,
      omni: { provider: 'alibaba', model: 'omni', managed: false },
      stt: { provider: 'alibaba', model: 'stt', managed: false },
      capabilities: {
        dictation: { available: true },
        natural: { available: true },
        languages: ['zh', 'en'] as Array<'zh' | 'en'>,
        bargeIn: true,
        mediaTransports: ['webrtc-opus', 'websocket-pcm'] as Array<'webrtc-opus' | 'websocket-pcm'>,
        protocolVersions: [4, 3],
      },
    };
    expect(resolveTransportReadiness(base, true)).toEqual({
      preferredTransport: 'webrtc-opus',
      browserSupportsWebRtc: true,
      gatewaySupportsWebRtc: true,
      protocolVersion: 4,
    });
    expect(resolveTransportReadiness(base, false).preferredTransport).toBe('websocket-pcm');
  });
});

describe('voice diagnostics lifecycle', () => {
  let root: ReturnType<typeof createRoot>;
  let container: HTMLDivElement;
  let unmounted: boolean;
  let onEvent: (event: { type: string; payload: { text: string } }) => void;
  let audioCtx: FakeDiagnosticAudioContext;
  const trackStop = vi.fn();
  const trackGetSettings = vi.fn(() => ({ echoCancellation: true }));
  const captureCancel = vi.fn();
  const clientStop = vi.fn();
  const v = messages('en').voiceSettings;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    unmounted = false;
    useVoicePreferencesStore.setState({ microphoneId: '', speakerId: '' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    audioCtx = new FakeDiagnosticAudioContext();
    vi.stubGlobal('AudioContext', class { constructor() { return audioCtx; } });
    trackGetSettings.mockReturnValue({ echoCancellation: true });
    const fakeTrack = { stop: trackStop, getSettings: trackGetSettings };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [fakeTrack],
          getAudioTracks: () => [fakeTrack],
        })),
      },
    });
    mocks.connect.mockImplementation(async (options) => {
      onEvent = options.onEvent;
      return { session: { inputFormat: { sampleRate: 16000 } }, stop: clientStop, sendAudio: vi.fn() };
    });
    mocks.preflight.mockResolvedValue([]);
    mocks.capture.mockResolvedValue({ sampleRate: 48000, cancel: captureCancel });
    mocks.fetchStatus.mockResolvedValue({
      enabled: true,
      omni: { provider: 'alibaba', model: 'qwen-omni', managed: false },
      stt: { provider: 'alibaba', model: 'qwen-asr', managed: false },
      capabilities: {
        dictation: { available: true },
        natural: { available: true },
        languages: ['zh', 'en'],
        bargeIn: true,
        mediaTransports: ['websocket-pcm'],
        protocolVersions: [4, 3],
      },
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (!unmounted) await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    useVoicePreferencesStore.setState({ microphoneId: '', speakerId: '' });
  });

  async function render(disabled = false) {
    await act(async () => root.render(createElement(VoiceDiagnostics, { v, canListen: true, disabled })));
  }

  async function click(label: string) {
    const button = [...container.querySelectorAll('button')].find((entry) => entry.textContent === label);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  }

  it('does not request a microphone on mount', async () => {
    await render();
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it('tests dictation without a chat session', async () => {
    await render();
    await click(v.setup.testInput);
    expect(container.textContent).toContain(v.setup.speakNow);
    await act(async () => onEvent({ type: 'input.transcript.final', payload: { text: 'Hello' } }));
    expect(trackStop).toHaveBeenCalled();
    expect(captureCancel).toHaveBeenCalled();
    expect(clientStop).toHaveBeenCalled();
    expect(container.textContent).toContain(v.setup.inputPassed);
    expect(container.textContent).toContain('Hello');
    expect(mocks.connect.mock.calls[0][0]).not.toHaveProperty('conversationId');
  });

  it('releases microphone permission granted after unmount', async () => {
    let grant!: (stream: MediaStream) => void;
    vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValue(new Promise((resolve) => { grant = resolve; }));
    await render();
    await click(v.setup.testInput);
    await act(async () => root.unmount());
    unmounted = true;
    await act(async () => grant({ getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream));
    expect(trackStop).toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it('disables tests while configuration is unsaved', async () => {
    await render(true);
    await click(v.setup.testInput);
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it('plays a 440Hz -> 660Hz speaker test chime routed via setSinkId and closes AudioContext', async () => {
    vi.useFakeTimers();
    useVoicePreferencesStore.setState({ speakerId: 'spk-headset' });
    await render();
    await click(v.diagnostics.speakerTestButton);
    expect(container.textContent).toContain(v.diagnostics.speakerPlaying);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(audioCtx.setSinkId).toHaveBeenCalledWith('spk-headset');
    expect(audioCtx.oscillators.map((osc) => osc.frequency.value)).toEqual([440, 660]);
    expect(audioCtx.close).toHaveBeenCalled();
    expect(container.textContent).toContain(v.diagnostics.speakerPassedDevice);
  });

  it('runs acoustic echo leak check, assesses rating, and releases mic & audio context', async () => {
    vi.useFakeTimers();
    audioCtx.analyserSampleValue = 0.018;
    await render();
    await click(v.diagnostics.aecTestButton);
    expect(container.textContent).toContain(v.diagnostics.aecRunning);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });

    expect(audioCtx.oscillators.map((osc) => osc.frequency.value)).toEqual([520]);
    expect(trackStop).toHaveBeenCalled();
    expect(audioCtx.close).toHaveBeenCalled();
    expect(container.querySelector('[data-aec-rating]')?.getAttribute('data-aec-rating')).toBe('good');
    expect(container.textContent).toContain(v.diagnostics.aecGood);
  });

  it('runs realtime voice readiness & latency probe and reports transport + RTT', async () => {
    await render();
    await click(v.diagnostics.probeButton);

    expect(mocks.fetchStatus).toHaveBeenCalledOnce();
    expect(mocks.preflight).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'conversation' }));
    expect(container.textContent).toContain(v.diagnostics.probeReady);
    expect(container.querySelector('[data-probe-transport]')?.getAttribute('data-probe-transport')).toBe('websocket-pcm');
    expect(container.querySelector('[data-probe-preflight]')?.getAttribute('data-probe-preflight')).toBe('ok');
    expect(container.textContent).toContain(v.diagnostics.probePreflightPassed);
    expect(container.textContent).toContain('ms');
    expect(container.textContent).toContain('v4');
  });

  it('reports failed preflight in readiness probe UI and stops leaked tracks when AEC check aborts mid-getUserMedia', async () => {
    mocks.preflight.mockRejectedValueOnce(new Error('Provider auth failed'));
    await render();
    await click(v.diagnostics.probeButton);
    expect(container.querySelector('[data-probe-preflight]')?.getAttribute('data-probe-preflight')).toBe('failed');
    expect(container.textContent).toContain(v.diagnostics.probePreflightFailed);
    expect(container.textContent).toContain(v.diagnostics.probePartial);

    let resolveLateStream!: (stream: MediaStream) => void;
    vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValueOnce(new Promise((resolve) => { resolveLateStream = resolve; }));
    const leakedStop = vi.fn();
    await click(v.diagnostics.aecTestButton);
    await click(v.tts.test.stop);
    await act(async () => resolveLateStream({
      getTracks: () => [{ stop: leakedStop }],
      getAudioTracks: () => [{ stop: leakedStop, getSettings: () => ({ echoCancellation: true }) }],
    } as unknown as MediaStream));
    expect(leakedStop).toHaveBeenCalled();
  });
});
