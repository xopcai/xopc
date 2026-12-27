// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messages, type ChatMessages } from '@/i18n/messages';
import { acquireMicrophoneLease, releaseMicrophoneLease } from '@/features/voice/microphone-lease';
import { useVoicePreferencesStore } from '@/stores/voice-preferences-store';

const mocks = vi.hoisted(() => ({
  refine: vi.fn(async (_url: string, options: RequestInit) => ({ payload: { text: JSON.parse(options.body as string).text } })),
  cachedRoute: vi.fn<() => { mode: 'recorded' | 'streaming' | 'unavailable'; provider?: string; refinementEnabled?: boolean } | null>(() => null),
  fetchRoute: vi.fn(async (): Promise<{ mode: 'recorded' | 'streaming' | 'unavailable'; provider?: string; refinementEnabled?: boolean }> => ({
    mode: 'streaming',
    refinementEnabled: false,
  })),
  invalidateRoute: vi.fn(),
  transcribe: vi.fn(),
  recordedStart: vi.fn(),
  recordedStop: vi.fn(),
  recordedCancel: vi.fn(),
  connect: vi.fn(),
  preflight: vi.fn(async () => []),
  startCapture: vi.fn(),
  prepareContext: vi.fn(),
  prepareCancel: vi.fn(),
  notify: vi.fn(),
}));

vi.mock('@/features/chat/composer/voice-transcribe-api', () => ({
  fetchDictationRouteCached: mocks.fetchRoute,
  getCachedDictationRoute: mocks.cachedRoute,
  invalidateDictationRouteCache: mocks.invalidateRoute,
  transcribeVoiceBlob: mocks.transcribe,
}));
vi.mock('@/lib/fetch', () => ({ fetchJson: mocks.refine }));
vi.mock('@/features/voice/realtime/voice-session-client', () => ({
  VoiceSessionClient: { connect: mocks.connect, preflight: mocks.preflight },
}));
vi.mock('@/features/chat/composer/composer-notifications', () => ({
  showComposerNotification: mocks.notify,
}));
vi.mock('@xopcai/composer-core/pcm-wav-recorder', () => ({
  preparePcmAudioContext: mocks.prepareContext,
  PcmFrameCapture: { start: mocks.startCapture },
  PcmWavRecorder: { start: mocks.recordedStart },
  PcmStreamEncoder: class {
    push(samples: Float32Array) { return new ArrayBuffer(samples.length * 2); }
    flush() { return new ArrayBuffer(2); }
  },
}));

import { useVoiceDictation, type UseVoiceDictationReturn } from '../use-voice-dictation';

const chat = {
  ...messages('en').chat,
  voiceMicDenied: 'Microphone unavailable',
  voiceMicUnavailable: 'Microphone device unavailable',
  voiceRecorderFailed: 'Recorder failed',
  voiceSttNotConfigured: 'No streaming STT',
  voiceTranscribeFailed: 'Transcription failed',
  voiceTranscribeEmpty: 'No speech detected',
} satisfies ChatMessages;

describe('useVoiceDictation', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let voice: UseVoiceDictationReturn;
  let onEvent: (event: any) => void;
  let onClose: (reason: string) => void;
  let onSamples: (samples: Float32Array) => void;
  const sendAudio = vi.fn();
  const commit = vi.fn();
  const stop = vi.fn();
  const track = { enabled: true, stop: vi.fn(), getSettings: vi.fn<() => MediaTrackSettings>() };
  const cancelCapture = vi.fn();
  const stopCapture = vi.fn(async () => undefined);

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    useVoicePreferencesStore.setState({ microphoneId: '' });
    mocks.cachedRoute.mockReturnValue(null);
    mocks.fetchRoute.mockResolvedValue({ mode: 'streaming', refinementEnabled: false });
    mocks.recordedStop.mockResolvedValue(new Blob(['audio'], { type: 'audio/wav' }));
    mocks.recordedStart.mockResolvedValue({ stop: mocks.recordedStop, cancel: mocks.recordedCancel });
    mocks.transcribe.mockResolvedValue({ text: 'recorded words', refinementAvailable: false });
    mocks.prepareContext.mockReturnValue({ ready: Promise.resolve({}), cancel: mocks.prepareCancel });
    track.enabled = true;
    track.getSettings.mockReturnValue({});
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => stream) },
    });
    mocks.connect.mockImplementation(async (options) => {
      onEvent = options.onEvent;
      onClose = options.onClose;
      return {
        session: {
          inputMode: 'server_vad',
          bargeIn: true,
          inputFormat: { sampleRate: 16_000 },
          limits: { maxSessionMs: 600_000 },
        },
        sendAudio,
        commit,
        stop,
      };
    });
    mocks.startCapture.mockImplementation(async (_stream, options) => {
      onSamples = options.onSamples;
      options.onSamples(new Float32Array([0, 0.25, -0.25]));
      return { sampleRate: 48_000, cancel: cancelCapture, stop: stopCapture };
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    delete window.electronAPI;
    useVoicePreferencesStore.setState({ microphoneId: '' });
    vi.useRealTimers();
  });

  function render(onTranscript = vi.fn()) {
    function Harness() {
      voice = useVoiceDictation({ disabled: false, chat, onTranscript });
      return null;
    }
    act(() => root.render(<Harness />));
    return onTranscript;
  }

  it('skips preflight and /refine when refinement is disabled', async () => {
    const onTranscript = render();
    await act(async () => voice.startVoiceInput());
    expect(voice.phase).toBe('recording');
    expect(mocks.preflight).not.toHaveBeenCalled();
    expect(sendAudio).toHaveBeenCalled();

    act(() => onEvent({ type: 'input.transcript.delta', payload: { utteranceId: 'u1', revision: 1, text: 'live' } }));
    expect(voice.partialTranscript).toBe('live');
    act(() => onEvent({ type: 'input.transcript.final', payload: { utteranceId: 'u1', revision: 2, text: 'recognized text' } }));
    expect(onTranscript).not.toHaveBeenCalled();

    act(() => voice.confirmVoiceInput());
    await act(async () => Promise.resolve());
    expect(commit).toHaveBeenCalledOnce();
    await act(async () => onClose('input_committed'));
    expect(mocks.refine).not.toHaveBeenCalled();
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('recognized text');
    expect(voice.phase).toBe('idle');
  });

  it('uses cached dictation route without re-fetching /api/status', async () => {
    mocks.cachedRoute.mockReturnValue({ mode: 'streaming', provider: 'xopc-cloud', refinementEnabled: false });
    render();
    await act(async () => voice.startVoiceInput());
    expect(mocks.fetchRoute).not.toHaveBeenCalled();
    expect(mocks.preflight).not.toHaveBeenCalled();
    expect(voice.phase).toBe('recording');
  });

  it('enters recording immediately while streaming WS is still connecting, buffers PCM, and flushes on ready', async () => {
    let resolveConnect!: (client: unknown) => void;
    mocks.connect.mockImplementationOnce((options) => {
      onEvent = options.onEvent;
      onClose = options.onClose;
      return new Promise((resolve) => { resolveConnect = resolve; });
    });
    render();
    await act(async () => voice.startVoiceInput());
    // Recording is already active before upstream WS finishes connecting!
    expect(voice.phase).toBe('recording');
    expect(sendAudio).not.toHaveBeenCalled();
    // User starts speaking before WS connects — frames are buffered locally.
    act(() => onSamples(new Float32Array([0.1, 0.2, 0.3, 0.4])));
    expect(sendAudio).not.toHaveBeenCalled();

    await act(async () => {
      resolveConnect({
        session: { inputFormat: { sampleRate: 16_000 }, limits: { maxSessionMs: 600_000 } },
        sendAudio,
        commit,
        stop,
      });
    });
    // Both initial frame and spoken frame flushed immediately once connected.
    expect(sendAudio).toHaveBeenCalledTimes(2);
  });

  it('flushes buffered frames and commits when user confirms before WS finishes connecting', async () => {
    let resolveConnect!: (client: unknown) => void;
    mocks.connect.mockImplementationOnce((options) => {
      onEvent = options.onEvent;
      onClose = options.onClose;
      return new Promise((resolve) => { resolveConnect = resolve; });
    });
    const onTranscript = render();
    await act(async () => voice.startVoiceInput());
    expect(voice.phase).toBe('recording');
    act(() => onSamples(new Float32Array([0.3, -0.3])));
    act(() => voice.confirmVoiceInput());
    await act(async () => Promise.resolve());
    expect(voice.phase).toBe('transcribing');
    expect(commit).not.toHaveBeenCalled();

    await act(async () => {
      resolveConnect({
        session: { inputFormat: { sampleRate: 16_000 }, limits: { maxSessionMs: 600_000 } },
        sendAudio,
        commit,
        stop,
      });
    });
    expect(sendAudio).toHaveBeenCalled();
    expect(commit).toHaveBeenCalledOnce();
    act(() => onEvent({ type: 'input.transcript.final', payload: { utteranceId: 'u1', revision: 1, text: 'fast phrase' } }));
    await act(async () => onClose('input_committed'));
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('fast phrase');
  });

  it('cleans up capture and invalidates route cache if parallel WS connection fails', async () => {
    let rejectConnect!: (err: Error) => void;
    mocks.connect.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectConnect = reject; }));
    render();
    await act(async () => voice.startVoiceInput());
    expect(voice.phase).toBe('recording');

    const unavailable = Object.assign(new Error('No streaming STT'), {
      body: { error: { code: 'PROVIDER_UNAVAILABLE' } },
    });
    await act(async () => rejectConnect(unavailable));
    expect(voice.phase).toBe('error');
    expect(voice.settingsRequired).toBe(true);
    expect(mocks.invalidateRoute).toHaveBeenCalledOnce();
    expect(cancelCapture).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalled();
  });

  it('applies configured refinement once when refinementEnabled is true', async () => {
    mocks.fetchRoute.mockResolvedValueOnce({ mode: 'streaming', refinementEnabled: true });
    mocks.refine.mockResolvedValueOnce({ payload: { text: 'First. Second.' } });
    const onTranscript = render();
    await act(async () => voice.startVoiceInput());
    for (const id of ['first', 'second']) {
      act(() => onEvent({ type: 'input.transcript.final', payload: { utteranceId: id, revision: 1, text: id } }));
    }
    await act(async () => voice.confirmVoiceInput());
    await act(async () => { onClose('input_committed'); onClose('input_committed'); });
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith('First. Second.');
    expect(mocks.refine).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ body: JSON.stringify({ text: 'first second' }) }),
    );
  });

  it('uses configured recorded STT without creating a streaming session or redundant /refine', async () => {
    mocks.fetchRoute.mockResolvedValueOnce({ mode: 'recorded', provider: 'qwen-token-plan-cn', refinementEnabled: false });
    const transcript = render();
    await act(async () => voice.startVoiceInput());
    expect(voice.recordedDictation).toBe(true);
    expect(mocks.preflight).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
    await act(async () => voice.confirmVoiceInput());
    expect(mocks.transcribe).toHaveBeenCalledWith(expect.any(Blob), 'audio/wav', expect.any(AbortSignal), 'qwen-token-plan-cn');
    expect(mocks.refine).not.toHaveBeenCalled();
    expect(transcript).toHaveBeenCalledExactlyOnceWith('recorded words');
    expect(voice.phase).toBe('idle');
  });

  it('retains recorded audio on failure and retries without recapture', async () => {
    mocks.fetchRoute.mockResolvedValueOnce({ mode: 'recorded', refinementEnabled: false });
    mocks.transcribe.mockRejectedValueOnce(new Error('401 invalid key'));
    const transcript = render();
    await act(async () => voice.startVoiceInput());
    await act(async () => voice.confirmVoiceInput());
    expect(voice.phase).toBe('error');
    expect(transcript).not.toHaveBeenCalled();
    await act(async () => voice.retryVoiceInput());
    expect(mocks.recordedStart).toHaveBeenCalledOnce();
    expect(mocks.recordedStop).toHaveBeenCalledOnce();
    expect(mocks.transcribe).toHaveBeenCalledTimes(2);
    expect(transcript).toHaveBeenCalledExactlyOnceWith('recorded words');
  });

  it('discards late recorded transcription after cancellation', async () => {
    mocks.fetchRoute.mockResolvedValueOnce({ mode: 'recorded' });
    let done!: (value: { text: string; refinementAvailable: boolean }) => void;
    mocks.transcribe.mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
    const transcript = render();
    await act(async () => voice.startVoiceInput());
    await act(async () => voice.confirmVoiceInput());
    act(() => voice.cancelVoiceInput());
    await act(async () => done({ text: 'discarded', refinementAvailable: false }));
    expect(transcript).not.toHaveBeenCalled();
    expect(voice.phase).toBe('idle');
  });

  it('rejects unavailable route before requesting the microphone', async () => {
    mocks.fetchRoute.mockResolvedValueOnce({ mode: 'unavailable' });
    render();
    await act(async () => voice.startVoiceInput());
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(voice.phase).toBe('error');
    expect(voice.settingsRequired).toBe(true);
  });

  it('does not fall back to another service when route discovery fails', async () => {
    mocks.fetchRoute.mockRejectedValueOnce(new Error('offline'));
    render();
    await act(async () => voice.startVoiceInput());
    expect(voice.phase).toBe('error');
    expect(mocks.recordedStart).not.toHaveBeenCalled();
  });

  it('falls back to default microphone and clears stale microphoneId when saved device is unplugged', async () => {
    useVoicePreferencesStore.setState({ microphoneId: 'unplugged-usb-mic' });
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(new DOMException('Device not found', 'OverconstrainedError'))
      .mockResolvedValueOnce(stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    render();
    await act(async () => voice.startVoiceInput());
    expect(voice.phase).toBe('recording');
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(getUserMedia.mock.calls[0][0].audio).toMatchObject({ deviceId: { exact: 'unplugged-usb-mic' } });
    expect(getUserMedia.mock.calls[1][0].audio).not.toHaveProperty('deviceId');
    expect(useVoicePreferencesStore.getState().microphoneId).toBe('');
  });

  it('recovers finalized text after disconnect and ignores refinement after cancellation', async () => {
    mocks.fetchRoute.mockResolvedValueOnce({ mode: 'streaming', refinementEnabled: true });
    let finish!: (value: { payload: { text: string } }) => void;
    mocks.refine.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const onTranscript = render();
    await act(async () => voice.startVoiceInput());
    act(() => onEvent({ type: 'input.transcript.final', payload: { utteranceId: 'a', revision: 1, text: 'keep me' } }));
    act(() => onClose('disconnected'));
    expect(voice.finalTranscript).toBe('keep me');
    act(() => voice.confirmVoiceInput());
    expect(mocks.refine).toHaveBeenCalled();
    act(() => voice.cancelVoiceInput());
    await act(async () => finish({ payload: { text: 'polished' } }));
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it('does not commit a new capture when an old dictation stop finishes late', async () => {
    let finish!: () => void;
    stopCapture.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(undefined); }));
    render();
    await act(async () => voice.startVoiceInput());
    act(() => voice.confirmVoiceInput());
    act(() => voice.cancelVoiceInput());
    await act(async () => voice.startVoiceInput());
    await act(async () => finish());
    expect(commit).not.toHaveBeenCalled();
    expect(voice.phase).toBe('recording');
  });

  it('times out device startup and stops a stream that arrives after retry', async () => {
    vi.useFakeTimers();
    let grant!: (stream: MediaStream) => void;
    vi.mocked(navigator.mediaDevices.getUserMedia).mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    render();
    let pending!: Promise<void>;
    await act(async () => { pending = voice.startVoiceInput(); });
    expect(voice.phase).toBe('starting');
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); await pending; });
    expect(voice.error).toBe(chat.voiceMicrophoneTimeout);
    expect(voice.failureKind).toBe('device');
    expect(mocks.prepareCancel).toHaveBeenCalled();
    await act(async () => voice.startVoiceInput());
    const lateStop = vi.fn();
    await act(async () => grant({ getTracks: () => [{ stop: lateStop }] } as unknown as MediaStream));
    expect(lateStop).toHaveBeenCalledOnce();
    expect(voice.phase).toBe('recording');
  });

  it('settles cancellation even if getUserMedia never completes', async () => {
    vi.mocked(navigator.mediaDevices.getUserMedia).mockImplementationOnce(() => new Promise(() => {}));
    render();
    let pending!: Promise<void>;
    await act(async () => { pending = voice.startVoiceInput(); });
    await act(async () => { voice.cancelVoiceInput(); await pending; });
    expect(voice.phase).toBe('idle');
    expect(voice.error).toBeNull();
    expect(mocks.prepareCancel).toHaveBeenCalled();
  });

  it('releases the microphone lease once capture stops on disconnect error or transcribing', async () => {
    render();
    await act(async () => voice.startVoiceInput());
    const otherOwner = Symbol('other');
    expect(acquireMicrophoneLease(otherOwner)).toBe(false);

    act(() => onEvent({ type: 'input.transcript.final', payload: { utteranceId: 'a', revision: 1, text: 'saved' } }));
    act(() => onClose('disconnected'));
    expect(voice.phase).toBe('error');
    // Mic is stopped while error recovery bar stays visible; lease must not remain locked.
    expect(acquireMicrophoneLease(otherOwner)).toBe(true);
    releaseMicrophoneLease(otherOwner);
  });
});
