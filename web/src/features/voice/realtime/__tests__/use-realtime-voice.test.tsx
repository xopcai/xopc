// @vitest-environment jsdom

import { act } from 'react';
import { MemoryRouter } from 'react-router-dom';

import { messages } from '@/i18n/messages';
import { CapabilitySettingsSheet } from '@/features/settings/models-hub/capability-settings-sheet';
import { useLocaleStore } from '@/stores/locale-store';
import { useVoicePreferencesStore } from '@/stores/voice-preferences-store';
import { VoiceCallProvider, encodeImageAttachment } from '../voice-call-provider';
import { useVoiceCall, type VoiceCallContextValue } from '../voice-call-context';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatMessages } from '@/i18n/messages';

const mocks = vi.hoisted(() => ({
  refine: vi.fn(async (_url: string, options: RequestInit) => ({ payload: { text: JSON.parse(options.body as string).text } })),
  route: vi.fn(async (): Promise<{ mode: string; provider?: string }> => ({ mode: 'streaming' })),
  transcribe: vi.fn(),
  recordedStart: vi.fn(),
  recordedStop: vi.fn(),
  recordedCancel: vi.fn(),
  connect: vi.fn(),
  preflight: vi.fn(async () => {}),
  startCapture: vi.fn(),
  notify: vi.fn(),
  playerStart: vi.fn(async () => undefined),
  playerEnqueue: vi.fn(),
  playerResetTurn: vi.fn(),
  playerClear: vi.fn(),
  playerFadeOutAndClear: vi.fn(),
  playerDuck: vi.fn(),
  playerDuckForVoiceOnset: vi.fn(),
  playerSetMuted: vi.fn(),
  playerSetSinkId: vi.fn(async () => true),
  playerClose: vi.fn(async () => undefined),
  playerStartRingback: vi.fn(),
  playerStopRingback: vi.fn(),
  pendingAudio: false,
}));

vi.mock('@/features/chat/composer/voice-transcribe-api', () => ({ fetchDictationRoute: mocks.route, transcribeVoiceBlob: mocks.transcribe }));
vi.mock('@/lib/fetch', () => ({ fetchJson: mocks.refine }));
vi.mock('@/features/settings/models-hub/capabilities-settings-panel', () => ({ CapabilitiesSettingsPanel: () => null }));
vi.mock('@/features/voice/realtime/voice-session-client', () => ({
  VoiceSessionClient: { connect: mocks.connect, preflight: mocks.preflight },
}));
vi.mock('@/features/chat/composer/composer-notifications', () => ({
  showComposerNotification: mocks.notify,
}));
vi.mock('@/features/voice/realtime/pcm-player', () => ({
  PcmPlayer: class {
    get hasPendingAudio() { return mocks.pendingAudio; }
    start = mocks.playerStart;
    enqueue = mocks.playerEnqueue;
    resetTurn = mocks.playerResetTurn;
    clear = mocks.playerClear;
    fadeOutAndClear = mocks.playerFadeOutAndClear;
    duck = mocks.playerDuck;
    duckForVoiceOnset = mocks.playerDuckForVoiceOnset;
    setMuted = mocks.playerSetMuted;
    setSinkId = mocks.playerSetSinkId;
    close = mocks.playerClose;
    startRingback = mocks.playerStartRingback;
    stopRingback = mocks.playerStopRingback;
  },
}));
vi.mock('@xopcai/composer-core/pcm-wav-recorder', () => ({
  preparePcmAudioContext: () => ({ ready: Promise.resolve({}), cancel: vi.fn() }),
  PcmFrameCapture: { start: mocks.startCapture },
  PcmWavRecorder: { start: mocks.recordedStart },
  PcmStreamEncoder: class {
    push() { return new ArrayBuffer(4); }
    flush() { return new ArrayBuffer(2); }
  },
}));

import { useRealtimeVoice, type UseRealtimeVoiceReturn } from '../use-realtime-voice';

const chat = {
  ...messages('en').chat,
  voiceMicDenied: 'Microphone unavailable',
  voiceMicUnavailable: 'Microphone device unavailable',
  voiceRecorderFailed: 'Recorder failed',
  voiceSttNotConfigured: 'No streaming STT',
  voiceTranscribeFailed: 'Transcription failed',
  voiceTranscribeEmpty: 'No speech detected',
} satisfies ChatMessages;

describe('useRealtimeVoice', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let voice: UseRealtimeVoiceReturn;
  let onEvent: (event: any) => void;
  let onClose: (reason: string) => void;
  let onAudio: (audio: ArrayBuffer, responseId: string) => void;
  const sendAudio = vi.fn();
  const commit = vi.fn();
  const setInputMuted = vi.fn();
  const stop = vi.fn();
  const cancelResponse = vi.fn();
  const cancelTask = vi.fn();
  const acknowledgeAudio = vi.fn();
  const reportLocalBargeIn = vi.fn();
  const reportMetricsBatch = vi.fn();
  const submitApprovalDecision = vi.fn();
  const sendMultimodalAttachment = vi.fn();
  let onAudioLevel: (level: { level: number; speaking: boolean }) => void;
  let bargeIn = true;
  let bargeInMode: 'acoustic_instant' | 'transcript_guarded' = 'transcript_guarded';
  let onSamples: (samples: Float32Array) => void;
  const track = { enabled: true, stop: vi.fn(), getSettings: vi.fn<() => MediaTrackSettings>() };
  const cancelCapture = vi.fn();
  const stopCapture = vi.fn(async () => undefined);

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    mocks.pendingAudio = false;
    mocks.route.mockResolvedValue({ mode: 'streaming' });
    mocks.recordedStop.mockResolvedValue(new Blob(['audio'], { type: 'audio/wav' }));
    mocks.recordedStart.mockResolvedValue({ stop: mocks.recordedStop, cancel: mocks.recordedCancel });
    mocks.transcribe.mockResolvedValue({ text: 'recorded words' });
    bargeIn = true;
    bargeInMode = 'transcript_guarded';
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
      onAudio = options.onAudio;
      return {
        session: {
          inputMode: 'hybrid_eou',
          get bargeIn() {
            return { enabled: bargeIn, mode: bargeInMode, localFadeMs: 15 };
          },
          inputFormat: { sampleRate: 16_000 },
          limits: { maxSessionMs: 600_000 },
        },
        get bargeInEnabled() { return bargeIn; },
        get bargeInMode() { return bargeInMode; },
        localBargeInFadeMs: 15,
        sendAudio,
        setInputMuted,
        reportMetric: vi.fn(),
        reportMetricsBatch,
        reportLocalBargeIn,
        submitApprovalDecision,
        sendMultimodalAttachment,
        commit,
        stop,
        cancelResponse,
        cancelTask,
        acknowledgeAudio,
      };
    });
    mocks.startCapture.mockImplementation(async (_stream, options) => {
      onAudioLevel = options.onAudioLevel;
      onSamples = options.onSamples;
      options.onSamples(new Float32Array([0, 0.25, -0.25]));
      return { sampleRate: 48_000, cancel: cancelCapture, stop: stopCapture };
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  it('keeps a natural voice task cancellable after its originating response ends or is interrupted', async () => {
    render();
    await act(async () => voice.startVoiceConversation('conversation'));
    act(() => {
      onEvent({ type: 'response.created', payload: { responseId: 'r1' } });
      onEvent({ type: 'response.done', payload: { responseId: 'r1', audio: false } });
      onEvent({ type: 'task.created', payload: { responseId: 'r1', taskId: 'task-1' } });
    });
    expect(voice.activeTaskIds).toEqual(['task-1']);
    act(() => voice.interruptResponse());
    expect(cancelTask).not.toHaveBeenCalled();
    act(() => voice.cancelTask('task-1'));
    expect(cancelTask).toHaveBeenCalledExactlyOnceWith('task-1');
    act(() => onEvent({ type: 'task.done', payload: { taskId: 'task-1', status: 'cancelled' } }));
    expect(voice.activeTaskIds).toEqual([]);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    delete window.electronAPI;
    vi.useRealTimers();
  });

  function render(onTranscript = vi.fn()) {
    function Harness() {
      voice = useRealtimeVoice({ disabled: false, chat, onTranscript });
      return null;
    }
    act(() => root.render(<Harness />));
    return onTranscript;
  }

  it('reports session preflight failure before starting the recorder', async () => {
    mocks.preflight.mockRejectedValueOnce(Object.assign(new Error('No configured streaming speech-to-text provider is available'), {
      body: { error: { code: 'PROVIDER_UNAVAILABLE' } },
    }));
    render();
    await act(async () => voice.startVoiceConversation('same-session'));
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(mocks.startCapture).not.toHaveBeenCalled();
    expect(voice.phase).toBe('error');
    expect(voice.error).toBe('No streaming STT');
    expect(voice.settingsRequired).toBe(true);
  });

  it('keeps transient realtime failures retryable without directing to settings', async () => {
    mocks.connect.mockRejectedValueOnce(new Error('Realtime voice connection failed'));
    render();
    await act(async () => voice.startVoiceConversation('same-session'));
    expect(voice.phase).toBe('error');
    expect(voice.error).toBe('Realtime voice connection failed');
    expect(voice.settingsRequired).toBe(false);
  });

  it('streams assistant text and audio in conversation mode', async () => {
    render();
    await act(async () => voice.startVoiceConversation('agent:main:webchat:default:direct:voice'));

    expect(mocks.connect).toHaveBeenCalledWith(expect.objectContaining({
      purpose: 'conversation',
      conversationId: 'agent:main:webchat:default:direct:voice',
    }));
    expect(mocks.playerStart).toHaveBeenCalledTimes(2);
    expect(mocks.playerStartRingback).toHaveBeenCalledOnce();
    expect(mocks.playerStopRingback).toHaveBeenCalled();
    act(() => onEvent({ type: 'response.created', payload: { responseId: 'r1' } }));
    act(() => onEvent({ type: 'response.text.delta', payload: { responseId: 'r1', delta: '你好' } }));
    expect(voice.responsePhase).toBe('speaking');
    act(() => onAudio(new ArrayBuffer(4), 'r1'));
    expect(voice.responseText).toBe('你好');
    expect(mocks.playerEnqueue).toHaveBeenCalledOnce();
    mocks.playerClear.mockClear();
    act(() => onEvent({ type: 'input.speech_started', payload: { utteranceId: 'u1' } }));
    expect(mocks.playerClear).not.toHaveBeenCalled();
    act(() => onEvent({ type: 'response.cancelled', payload: { responseId: 'r1', reason: 'barge_in' } }));
    expect(mocks.playerClear).toHaveBeenCalledOnce();
  });

  it('rings only after microphone setup and stops when a pending call is ended', async () => {
    let releaseMedia!: () => void;
    let releaseConnect!: () => void;
    const mediaGate = new Promise<void>((resolve) => { releaseMedia = resolve; });
    const connectGate = new Promise<void>((resolve) => { releaseConnect = resolve; });
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockImplementationOnce(async () => {
      await mediaGate;
      return getUserMedia({ audio: true });
    });
    const connect = mocks.connect.getMockImplementation()!;
    mocks.connect.mockImplementationOnce(async (options) => {
      await connectGate;
      return connect(options);
    });
    render();
    let pending!: Promise<void>;
    await act(async () => {
      pending = voice.startVoiceConversation('voice-conversation');
      await Promise.resolve();
    });
    expect(voice.callConnectionStage).toBe('preparing');
    expect(mocks.playerStartRingback).not.toHaveBeenCalled();

    await act(async () => { releaseMedia(); await Promise.resolve(); });
    expect(voice.callConnectionStage).toBe('dialing');
    expect(mocks.playerStartRingback).toHaveBeenCalledOnce();
    act(() => voice.cancelVoiceInput());
    expect(mocks.playerStopRingback).toHaveBeenCalled();
    expect(voice.callConnectionStage).toBeNull();
    await act(async () => { releaseConnect(); await pending; });
    expect(voice.phase).toBe('idle');
  });

  it('ignores cancelled-response audio and text', async () => {
    render();
    await act(async () => voice.startVoiceConversation('agent:main:webchat:default:direct:voice'));
    expect(mocks.connect).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'conversation' }));
    act(() => onEvent({ type: 'response.created', payload: { responseId: 'r1' } }));
    act(() => voice.interruptResponse());
    act(() => onEvent({ type: 'response.created', payload: { responseId: 'r2' } }));
    act(() => onAudio(new ArrayBuffer(4), 'r1'));
    act(() => onEvent({ type: 'response.text.delta', payload: { responseId: 'r1', delta: 'late' } }));
    expect(voice.responseText).toBe('');
    expect(mocks.playerEnqueue).not.toHaveBeenCalled();
    act(() => voice.cancelVoiceInput());
    act(() => onEvent({ type: 'response.created', payload: { responseId: 'r3' } }));
    expect(voice.phase).toBe('idle');
    expect(voice.responsePhase).toBe('idle');
  });

  async function startResponse() {
    render();
    await act(async () => voice.startVoiceConversation('agent:main:webchat:default:direct:voice'));
    act(() => {
      onEvent({ type: 'response.created', payload: { responseId: 'r1' } });
      onEvent({ type: 'response.audio.started', payload: { responseId: 'r1' } });
      onAudio(new ArrayBuffer(24_000), 'r1');
    });
    mocks.pendingAudio = true;
    mocks.playerClear.mockClear();
    return mocks.playerEnqueue.mock.calls.at(-1)![1] as () => void;
  }

  it('keeps playback interruptible after server completion until audio drains', async () => {
    const played = await startResponse();
    act(() => {
      onEvent({ type: 'response.audio.done', payload: { responseId: 'r1' } });
      onEvent({ type: 'response.done', payload: { responseId: 'r1' } });
    });
    expect(voice.responsePhase).toBe('speaking');
    expect(acknowledgeAudio).not.toHaveBeenCalled();
    mocks.pendingAudio = false;
    mocks.route.mockResolvedValue({ mode: 'streaming' });
    mocks.recordedStop.mockResolvedValue(new Blob(['audio'], { type: 'audio/wav' }));
    mocks.recordedStart.mockResolvedValue({ stop: mocks.recordedStop, cancel: mocks.recordedCancel });
    mocks.transcribe.mockResolvedValue({ text: 'recorded words' });
    act(played);
    expect(acknowledgeAudio).toHaveBeenCalledWith('r1', 24_000, 24_000);
    expect(mocks.playerResetTurn).toHaveBeenCalledOnce();
    expect(voice.responsePhase).toBe('idle');
  });

  it('keeps the current audio when an unexpected reply arrives before playback drains', async () => {
    const played = await startResponse();
    act(() => {
      onEvent({ type: 'response.created', payload: { responseId: 'r2' } });
      onAudio(new ArrayBuffer(24_000), 'r2');
    });
    expect(cancelResponse).toHaveBeenCalledWith('r2');
    expect(mocks.playerClear).not.toHaveBeenCalled();
    expect(mocks.playerEnqueue).toHaveBeenCalledOnce();
    expect(voice.responsePhase).toBe('speaking');
    mocks.pendingAudio = false;
    mocks.route.mockResolvedValue({ mode: 'streaming' });
    mocks.recordedStop.mockResolvedValue(new Blob(['audio'], { type: 'audio/wav' }));
    mocks.recordedStart.mockResolvedValue({ stop: mocks.recordedStop, cancel: mocks.recordedCancel });
    mocks.transcribe.mockResolvedValue({ text: 'recorded words' });
    act(played);
    expect(acknowledgeAudio).toHaveBeenCalledWith('r1', 24_000, 24_000);
  });

  it('throttles audio playback acknowledgments to ~250ms, flushes on completion, and respects sampleRate', async () => {
    let now = 1_000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      render();
      await act(async () => voice.startVoiceConversation('agent:main:webchat:default:direct:voice'));
      mocks.pendingAudio = true;
      act(() => {
        onEvent({ type: 'response.created', payload: { responseId: 'r1' } });
        onEvent({
          type: 'response.audio.started',
          payload: { responseId: 'r1', format: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 } },
        });
        onAudio(new ArrayBuffer(640), 'r1');
        onAudio(new ArrayBuffer(640), 'r1');
        onAudio(new ArrayBuffer(640), 'r1');
        onAudio(new ArrayBuffer(640), 'r1');
      });
      expect(mocks.playerEnqueue).toHaveBeenCalledWith(expect.any(ArrayBuffer), expect.any(Function), 16_000);
      const playedCallbacks = mocks.playerEnqueue.mock.calls.map((call) => call[1] as () => void);
      // Within 250ms while audio is still queued: throttled.
      now = 1_040;
      act(playedCallbacks[0]);
      now = 1_120;
      act(playedCallbacks[1]);
      expect(acknowledgeAudio).not.toHaveBeenCalled();
      // Crossing 250ms: sends one batched ack with 16_000 sampleRate.
      now = 1_260;
      act(playedCallbacks[2]);
      expect(acknowledgeAudio).toHaveBeenCalledExactlyOnceWith('r1', 1_920, 16_000);
      // Last chunk / response completion flushes immediately even before another 250ms passes.
      now = 1_280;
      act(() => onEvent({ type: 'response.done', payload: { responseId: 'r1' } }));
      mocks.pendingAudio = false;
      act(playedCallbacks[3]);
      expect(acknowledgeAudio).toHaveBeenCalledTimes(2);
      expect(acknowledgeAudio).toHaveBeenLastCalledWith('r1', 2_560, 16_000);
      expect(mocks.playerResetTurn).toHaveBeenCalledOnce();
      expect(voice.responsePhase).toBe('idle');
    } finally {
      perfSpy.mockRestore();
    }
  });

  it('flushes response.audio.played immediately when the final buffered chunk drains before response.done arrives', async () => {
    let now = 1_000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      render();
      await act(async () => voice.startVoiceConversation('agent:main:webchat:default:direct:voice'));
      mocks.pendingAudio = true;
      act(() => {
        onEvent({ type: 'response.created', payload: { responseId: 'r1' } });
        onEvent({
          type: 'response.audio.started',
          payload: { responseId: 'r1', format: { encoding: 'pcm_s16le', sampleRate: 24_000, channels: 1 } },
        });
        onAudio(new ArrayBuffer(960), 'r1');
        onAudio(new ArrayBuffer(960), 'r1');
      });
      const playedCallbacks = mocks.playerEnqueue.mock.calls.map((call) => call[1] as () => void);
      // First chunk finishes within 250ms while another chunk is still queued: throttled.
      now = 1_020;
      act(playedCallbacks[0]);
      expect(acknowledgeAudio).not.toHaveBeenCalled();
      // Final chunk finishes (hasPendingAudio -> false) still within 250ms and BEFORE response.done arrives:
      // must flush immediately so backend playback.drain() unblocks before emitting response.done.
      now = 1_040;
      mocks.pendingAudio = false;
      act(playedCallbacks[1]);
      expect(acknowledgeAudio).toHaveBeenCalledExactlyOnceWith('r1', 1_920, 24_000);
      expect(mocks.playerResetTurn).not.toHaveBeenCalled();
      // Subsequent response.done completes the turn cleanly without duplicate ack and resets player turn.
      act(() => onEvent({ type: 'response.done', payload: { responseId: 'r1' } }));
      expect(acknowledgeAudio).toHaveBeenCalledTimes(1);
      expect(mocks.playerResetTurn).toHaveBeenCalledOnce();
      expect(voice.responsePhase).toBe('idle');
    } finally {
      perfSpy.mockRestore();
    }
  });

  it('flushes unacknowledged played bytes before cancelling when interruptResponse() is called', async () => {
    let now = 1_000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      render();
      await act(async () => voice.startVoiceConversation('agent:main:webchat:default:direct:voice'));
      mocks.pendingAudio = true;
      act(() => {
        onEvent({ type: 'response.created', payload: { responseId: 'r1' } });
        onEvent({
          type: 'response.audio.started',
          payload: { responseId: 'r1', format: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 } },
        });
        onAudio(new ArrayBuffer(640), 'r1');
        onAudio(new ArrayBuffer(640), 'r1');
      });
      const playedCallbacks = mocks.playerEnqueue.mock.calls.map((call) => call[1] as () => void);
      // Chunk 0 completes within the 250ms throttle window while chunk 1 is still pending.
      now = 1_040;
      act(playedCallbacks[0]);
      expect(acknowledgeAudio).not.toHaveBeenCalled();
      // User interrupts before the next throttle window: unacked bytes must flush before cancelResponse.
      act(() => voice.interruptResponse());
      expect(acknowledgeAudio).toHaveBeenCalledExactlyOnceWith('r1', 640, 16_000);
      expect(cancelResponse).toHaveBeenCalledExactlyOnceWith('r1');
      expect(acknowledgeAudio.mock.invocationCallOrder[0]).toBeLessThan(cancelResponse.mock.invocationCallOrder[0]);
    } finally {
      perfSpy.mockRestore();
    }
  });

  it('falls back to default microphone when a saved custom device is unplugged', async () => {
    useVoicePreferencesStore.setState({ microphoneId: 'unplugged-usb-mic' });
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(new DOMException('Device not found', 'OverconstrainedError'))
      .mockResolvedValueOnce(stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    try {
      render();
      await act(async () => voice.startVoiceConversation('same-session'));
      expect(voice.phase).toBe('recording');
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(getUserMedia.mock.calls[0][0].audio).toMatchObject({ deviceId: { exact: 'unplugged-usb-mic' } });
      expect(getUserMedia.mock.calls[1][0].audio).not.toHaveProperty('deviceId');
      expect(useVoicePreferencesStore.getState().microphoneId).toBe('');
    } finally {
      useVoicePreferencesStore.setState({ microphoneId: '' });
    }
  });

  it('retries failed Higgs test calls with the original testHiggsVoice', async () => {
    mocks.connect.mockRejectedValueOnce(new Error('Temporary Boson disconnect'));
    render();
    await act(async () => voice.startHiggsTest('chloe'));
    expect(voice.phase).toBe('error');
    await act(async () => voice.retryVoiceInput());
    expect(voice.phase).toBe('recording');
    expect(mocks.connect).toHaveBeenCalledTimes(2);
    expect(mocks.connect.mock.calls[1][0]).toMatchObject({ purpose: 'conversation', testHiggsVoice: 'chloe' });
  });

  it('stops tail playback immediately and ignores late audio after manual interruption', async () => {
    const played = await startResponse();
    act(() => onEvent({ type: 'response.done', payload: { responseId: 'r1' } }));
    act(() => voice.interruptResponse());
    expect(mocks.playerClear).toHaveBeenCalledOnce();
    expect(cancelResponse).toHaveBeenCalledWith('r1');
    expect(voice.responsePhase).toBe('idle');
    act(() => { played(); onAudio(new ArrayBuffer(24_000), 'r1'); });
    expect(acknowledgeAudio).not.toHaveBeenCalled();
    expect(mocks.playerEnqueue).toHaveBeenCalledOnce();
  });

  it('warns about discarded input while keeping the call and current playback active', async () => {
    await startResponse();
    act(() => onEvent({ type: 'session.error', payload: { code: 'INPUT_DROPPED', recoverable: true } }));
    expect(mocks.notify).toHaveBeenCalledWith('warning', messages('en').chat.voiceInputDropped);
    expect(mocks.playerClear).not.toHaveBeenCalled();
    expect(voice.responsePhase).toBe('speaking');
  });

  it('stops capture and playback on memory invalidation without exposing protocol text or restarting', async () => {
    await startResponse();
    act(() => onEvent({ type: 'session.error', payload: { code: 'CONTEXT_CHANGED', recoverable: false, message: 'Internal context revision changed' } }));
    expect(voice.error).toBe(messages('en').chat.voiceContextChanged);
    expect(voice.phase).toBe('error');
    expect(track.stop).toHaveBeenCalled();
    expect(cancelCapture).toHaveBeenCalled();
    expect(mocks.playerClose).toHaveBeenCalled();
    expect(stop).toHaveBeenCalledWith('surface_closed');
    expect(mocks.connect).toHaveBeenCalledOnce();
  });

  it.each([true, false])('only ducks confirmed speech with bargeIn=%s and waits for authoritative cancellation', async (enabled) => {
    await startResponse();
    bargeIn = enabled;
    mocks.playerDuck.mockClear();
    act(() => onAudioLevel({ level: 0.5, speaking: true }));
    expect(mocks.playerDuck).not.toHaveBeenCalled();
    act(() => {
      onAudioLevel({ level: 0.5, speaking: true });
      onEvent({ type: 'input.speech_started', payload: { utteranceId: 'u1' } });
    });
    expect(mocks.playerClear).not.toHaveBeenCalled();
    if (enabled) expect(mocks.playerDuck).toHaveBeenLastCalledWith(true);
    else expect(mocks.playerDuck).not.toHaveBeenCalled();
    expect(voice.audioLevel).toBe(1);
    act(() => onEvent({ type: 'input.speech_stopped', payload: { utteranceId: 'u1' } }));
    if (enabled) expect(mocks.playerDuck).toHaveBeenLastCalledWith(false);
    else expect(mocks.playerDuck).not.toHaveBeenCalled();
    act(() => voice.interruptResponse());
    expect(cancelResponse).toHaveBeenCalledWith('r1');
  });

  it.each([true, false])('allows reversible local ducking only with active echo cancellation=%s', async (echoCancellation) => {
    track.getSettings.mockReturnValue({ echoCancellation });
    await startResponse();
    expect(mocks.startCapture).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ frameDurationMs: 20 }));
    act(() => {
      onAudioLevel({ level: 0.05, speaking: true });
      onAudioLevel({ level: 0.05, speaking: true });
    });
    expect(mocks.playerDuckForVoiceOnset).not.toHaveBeenCalled();
    act(() => {
      onAudioLevel({ level: 0.05, speaking: true });
      onAudioLevel({ level: 0.05, speaking: true });
    });
    expect(mocks.playerDuckForVoiceOnset).toHaveBeenCalledTimes(echoCancellation ? 1 : 0);
    expect(mocks.playerClear).not.toHaveBeenCalled();
    expect(cancelResponse).not.toHaveBeenCalled();
  });

  it('finishes a response whose audio drained before the completion event', async () => {
    const played = await startResponse();
    mocks.pendingAudio = false;
    mocks.route.mockResolvedValue({ mode: 'streaming' });
    mocks.recordedStop.mockResolvedValue(new Blob(['audio'], { type: 'audio/wav' }));
    mocks.recordedStart.mockResolvedValue({ stop: mocks.recordedStop, cancel: mocks.recordedCancel });
    mocks.transcribe.mockResolvedValue({ text: 'recorded words' });
    act(played);
    act(() => onEvent({ type: 'response.done', payload: { responseId: 'r1' } }));
    expect(voice.responsePhase).toBe('idle');
  });

  it('stops capture when the realtime connection closes unexpectedly', async () => {
    render();
    await act(async () => voice.startVoiceConversation('same-session'));
    act(() => onClose('provider_error'));
    expect(cancelCapture).toHaveBeenCalled();
    expect(voice.phase).toBe('idle');
  });
  it('mutes capture and upload without muting assistant playback', async () => {
    render();
    await act(async () => voice.startVoiceConversation('same-session'));
    sendAudio.mockClear();
    act(() => voice.toggleMute());
    expect(track.enabled).toBe(false);
    expect(sendAudio).not.toHaveBeenCalled();
    expect(setInputMuted).toHaveBeenCalledWith(true);
    sendAudio.mockClear();
    act(() => onSamples(new Float32Array([0.8])));
    expect(sendAudio).not.toHaveBeenCalled();
    expect(mocks.playerSetMuted).not.toHaveBeenCalled();
    act(() => voice.toggleMute());
    expect(track.enabled).toBe(true);
    act(() => onSamples(new Float32Array([0.8])));
    expect(sendAudio).toHaveBeenCalledOnce();
  });

  it('applies persisted speaker output device on call start and mid-call change', async () => {
    useVoicePreferencesStore.setState({ speakerId: 'spk-initial' });
    try {
      render();
      await act(async () => voice.startVoiceConversation('same-session'));
      expect(mocks.playerSetSinkId).toHaveBeenCalledWith('spk-initial');
      mocks.playerSetSinkId.mockClear();
      await act(async () => {
        useVoicePreferencesStore.getState().setSpeakerId('spk-switched');
      });
      expect(mocks.playerSetSinkId).toHaveBeenCalledWith('spk-switched');
    } finally {
      act(() => {
        useVoicePreferencesStore.setState({ speakerId: '' });
      });
    }
  });

  it('reuses the same conversation key after ending and reconnecting', async () => {
    render();
    await act(async () => voice.startVoiceConversation('same-session'));
    act(() => voice.cancelVoiceInput());
    await act(async () => voice.startVoiceConversation('same-session'));
    expect(mocks.connect.mock.calls.map(([options]) => options.conversationId)).toEqual(['same-session', 'same-session']);
  });

  it('ignores permission completion after the user ends a pending call', async () => {
    let resolve!: (stream: MediaStream) => void;
    vi.mocked(navigator.mediaDevices.getUserMedia).mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    render();
    let pending!: Promise<void>;
    await act(async () => { pending = voice.startVoiceConversation('same-session'); });
    act(() => voice.cancelVoiceInput());
    await act(async () => { resolve({ getTracks: () => [track] } as unknown as MediaStream); await pending; });
    expect(track.stop).toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(voice.phase).toBe('idle');
  });

  it('discards capture buffers when initialization completes after cancellation', async () => {
    let resolve!: (value: unknown) => void;
    mocks.startCapture.mockImplementationOnce(async (_stream, options) => {
      options.onSamples(new Float32Array([0.8]));
      return new Promise((r) => { resolve = r; });
    });
    render();
    let pending!: Promise<void>;
    await act(async () => { pending = voice.startVoiceConversation('same-session'); });
    act(() => voice.cancelVoiceInput());
    await act(async () => { resolve({ sampleRate: 48_000, cancel: cancelCapture }); await pending; });
    expect(sendAudio).not.toHaveBeenCalled();
    expect(cancelCapture).toHaveBeenCalled();
  });

  it('times out a stalled preflight and releases capture ownership for retry', async () => {
    vi.useFakeTimers();
    mocks.preflight.mockImplementationOnce(() => new Promise(() => {}));
    render();
    let pending!: Promise<void>;
    await act(async () => { pending = voice.startVoiceConversation('same-session'); });
    expect(voice.phase).toBe('connecting');
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); await pending; });
    expect(voice.phase).toBe('error');
    expect(voice.failureKind).toBe('session');
    expect(voice.error).toBe(chat.voiceConnectionTimeout);
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    await act(async () => voice.retryVoiceInput());
    expect(voice.phase).toBe('recording');
  });

  it('times out device startup and stops a stream that arrives after retry', async () => {
    vi.useFakeTimers();
    let grant!: (stream: MediaStream) => void;
    vi.mocked(navigator.mediaDevices.getUserMedia).mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    render();
    let pending!: Promise<void>;
    await act(async () => { pending = voice.startVoiceConversation('same-session'); });
    expect(voice.phase).toBe('starting');
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); await pending; });
    expect(voice.error).toBe(chat.voiceMicrophoneTimeout);
    expect(voice.failureKind).toBe('device');
    expect(mocks.connect).not.toHaveBeenCalled();
    await act(async () => voice.startVoiceConversation('same-session'));
    const lateStop = vi.fn();
    await act(async () => grant({ getTracks: () => [{ stop: lateStop }] } as unknown as MediaStream));
    expect(lateStop).toHaveBeenCalledOnce();
    expect(voice.phase).toBe('recording');
  });

  it('bounds session creation and closes a client returned after timeout', async () => {
    vi.useFakeTimers();
    let connect!: (client: unknown) => void;
    mocks.connect.mockImplementationOnce(() => new Promise((resolve) => { connect = resolve; }));
    render();
    let pending!: Promise<void>;
    await act(async () => { pending = voice.startVoiceConversation('same-session'); });
    expect(voice.phase).toBe('connecting');
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); await pending; });
    expect(voice.error).toBe(chat.voiceConnectionTimeout);
    expect(track.stop).toHaveBeenCalled();
    const lateStop = vi.fn();
    await act(async () => connect({ stop: lateStop }));
    expect(lateStop).toHaveBeenCalledWith('surface_closed');
  });

  it('settles cancellation even if the microphone API never completes', async () => {
    vi.mocked(navigator.mediaDevices.getUserMedia).mockImplementationOnce(() => new Promise(() => {}));
    render();
    let pending!: Promise<void>;
    await act(async () => { pending = voice.startVoiceConversation('same-session'); });
    await act(async () => { voice.cancelVoiceInput(); await pending; });
    expect(voice.phase).toBe('idle');
    expect(voice.error).toBeNull();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it('releases the session and discards late recorder startup after timeout', async () => {
    vi.useFakeTimers();
    let start!: (capture: unknown) => void;
    mocks.startCapture.mockImplementationOnce(() => new Promise((resolve) => { start = resolve; }));
    render();
    let pending!: Promise<void>;
    await act(async () => { pending = voice.startVoiceConversation('same-session'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); await pending; });
    expect(voice.error).toBe(chat.voiceMicrophoneTimeout);
    expect(voice.failureKind).toBe('recorder');
    expect(track.stop).toHaveBeenCalled();
    expect(stop).toHaveBeenCalledWith('surface_closed');
    const cancel = vi.fn();
    await act(async () => start({ cancel }));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('rejects unavailable capabilities before asking for the microphone', async () => {
    mocks.preflight.mockRejectedValueOnce(new Error('Natural voice requires sign-in'));
    render();
    await act(async () => voice.startVoiceConversation('same-session'));
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(voice.error).toBe('Natural voice requires sign-in');
  });

  it('keeps the global call alive after the initiating page unmounts and reconnects to the same chat', async () => {
    useLocaleStore.setState({ language: 'en' });
    const labels = messages('en').chat;
    let call!: VoiceCallContextValue;
    function Page() { call = useVoiceCall(); return <p>Chat page</p>; }
    function App({ showPage }: { showPage: boolean }) {
      return <MemoryRouter><VoiceCallProvider>{showPage ? <Page /> : <p>Another page</p>}</VoiceCallProvider></MemoryRouter>;
    }
    const click = async (label: string) => {
      const button = [...document.querySelectorAll('button')].find((element) => element.textContent === label || element.getAttribute('aria-label') === label);
      expect(button).toBeDefined();
      await act(async () => button!.click());
    };
    act(() => root.render(<App showPage />));
    await act(async () => call.open({ conversationId: 'same-session', name: 'Ada' }));
    expect(call.active).toBe(true);
    expect(call.expanded).toBe(true);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    // Audio level updates drive the live waveform & pulse ring in the expanded call card.
    act(() => onAudioLevel({ level: 0.1, speaking: true }));
    expect(document.querySelector('[data-voice-waveform]')).not.toBeNull();
    expect(document.querySelector('[data-voice-level]')?.getAttribute('data-voice-level')).toBe('0.80');
    await act(async () => call.minimize());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const initialMiniCard = document.querySelector<HTMLElement>('[role="region"]')!;
    expect(initialMiniCard.textContent).toContain('Ada');
    const anchor = document.createElement('div');
    document.body.append(anchor);
    let anchorRect = { left: 600, top: 80, right: 952, bottom: 400 };
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => anchorRect as DOMRect);
    vi.spyOn(initialMiniCard, 'offsetWidth', 'get').mockReturnValue(240);
    vi.spyOn(initialMiniCard, 'offsetHeight', 'get').mockReturnValue(64);
    const observe = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe = observe; disconnect() {} });
    await act(async () => call.setMiniAnchor(anchor));
    expect(initialMiniCard.style.left).toBe('712px');
    expect(initialMiniCard.style.top).toBe('412px');
    anchorRect = { left: 20, top: 80, right: 372, bottom: 400 };
    act(() => window.dispatchEvent(new Event('resize')));
    expect(initialMiniCard.style.left).toBe('132px');
    expect(initialMiniCard.style.top).toBe('412px');
    expect(call.active).toBe(true);
    expect(stop).not.toHaveBeenCalled();
    await act(async () => call.setMiniAnchor(null));
    expect(initialMiniCard.style.left).toBe('');
    expect(initialMiniCard.style.top).toBe('');
    anchor.remove();
    vi.unstubAllGlobals();
    expect(initialMiniCard.className).toContain('top-[calc(5rem+env(safe-area-inset-top))]');
    await act(async () => initialMiniCard.querySelector<HTMLButtonElement>('button')!.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    act(() => {
      onEvent({ type: 'response.created', payload: { responseId: 'reply' } });
      onEvent({ type: 'response.audio.started', payload: { responseId: 'reply' } });
    });
    await click(labels.voiceResponseInterrupt);
    expect(cancelResponse).toHaveBeenCalledExactlyOnceWith('reply');
    expect(commit).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(track.enabled).toBe(true);
    expect(call.active).toBe(true);
    await act(async () => call.minimize());
    expect(call.active).toBe(true);
    expect(call.expanded).toBe(false);
    expect(stop).not.toHaveBeenCalled();
    await act(async () => call.open({ conversationId: 'same-session', name: 'Ada' }));
    expect(call.expanded).toBe(true);
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    await click(labels.callMinimize);
    act(() => root.render(<App showPage={false} />));
    expect(stop).not.toHaveBeenCalled();
    expect(track.stop).not.toHaveBeenCalled();
    const miniCard = document.querySelector<HTMLElement>('[role="region"]')!;
    expect(miniCard.textContent).toContain('Ada');
    vi.spyOn(miniCard, 'getBoundingClientRect').mockReturnValue({ left: 600, top: 500, width: 240, height: 64 } as DOMRect);
    const miniButton = miniCard.querySelector<HTMLButtonElement>('button')!;
    miniButton.setPointerCapture = vi.fn();
    const pointer = (type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      act(() => miniButton.dispatchEvent(event));
    };
    pointer('pointerdown', 620, 520);
    pointer('pointermove', 400, 300);
    pointer('pointerup', 400, 300);
    expect(miniCard.style.left).toBe('380px');
    expect(miniCard.style.top).toBe('280px');
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    document.body.append(anchor);
    await act(async () => { call.minimize(); call.setMiniAnchor(anchor); });
    expect(miniCard.style.top).not.toBe('280px');
    await act(async () => call.setMiniAnchor(null));
    expect(miniCard.style.left).toBe('380px');
    expect(miniCard.style.top).toBe('280px');
    expect(call.active).toBe(true);
    expect(stop).not.toHaveBeenCalled();
    anchor.remove();
    vi.unstubAllGlobals();
    await act(async () => miniButton.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(stop).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLButtonElement>('[role="region"] button')!.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await click(labels.callEnd);
    expect(stop).toHaveBeenCalledWith('user_finished');
    act(() => root.render(<App showPage />));
    await act(async () => call.open({ conversationId: 'same-session', name: 'Ada' }));
    expect(mocks.connect.mock.calls.map(([options]) => options.conversationId)).toEqual(['same-session', 'same-session']);
  });

  it('opens a Personal call below the header controls on the first click', async () => {
    let call!: VoiceCallContextValue;
    function Page() { call = useVoiceCall(); return <button type="button" id="personal-call-anchor">Call</button>; }
    act(() => root.render(<MemoryRouter initialEntries={['/assistant']}><VoiceCallProvider><Page /></VoiceCallProvider></MemoryRouter>));
    const anchor = document.getElementById('personal-call-anchor')!;
    let anchorRect = { right: 800, bottom: 48 };
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => anchorRect as DOMRect);
    await act(async () => call.open({ conversationId: 'same-session', name: 'Ada' }, { anchor, avatar: <span>Avatar</span> }));
    const card = document.querySelector<HTMLElement>('[data-personal-call-card]')!;
    expect(call.expanded).toBe(true);
    expect(card.textContent).toContain('Avatar');
    expect(card.style.right).toBe(`${window.innerWidth - 800}px`);
    expect(card.style.top).toBe('60px');
    anchorRect = { right: 700, bottom: 52 };
    act(() => window.dispatchEvent(new Event('resize')));
    expect(card.style.right).toBe(`${window.innerWidth - 700}px`);
    expect(card.style.top).toBe('64px');
    expect(mocks.connect).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite active call presentation when clicking Call on a different conversation', async () => {
    let call!: VoiceCallContextValue;
    function Page() {
      call = useVoiceCall();
      return (
        <>
          <button type="button" id="anchor-a">Call A</button>
          <button type="button" id="anchor-b">Call B</button>
          <button type="button" id="anchor-a-updated">Call A Updated</button>
        </>
      );
    }
    act(() => root.render(<MemoryRouter initialEntries={['/assistant']}><VoiceCallProvider><Page /></VoiceCallProvider></MemoryRouter>));
    const anchorA = document.getElementById('anchor-a')!;
    const anchorB = document.getElementById('anchor-b')!;
    const anchorAUpdated = document.getElementById('anchor-a-updated')!;
    vi.spyOn(anchorA, 'getBoundingClientRect').mockReturnValue({ right: 800, bottom: 48 } as DOMRect);
    vi.spyOn(anchorB, 'getBoundingClientRect').mockReturnValue({ right: 500, bottom: 120 } as DOMRect);
    vi.spyOn(anchorAUpdated, 'getBoundingClientRect').mockReturnValue({ right: 640, bottom: 72 } as DOMRect);

    await act(async () => call.open({ conversationId: 'conv-a', name: 'Ada' }, { anchor: anchorA, avatar: <span>Avatar A</span> }));
    const card = document.querySelector<HTMLElement>('[data-personal-call-card]')!;
    expect(card.textContent).toContain('Avatar A');
    expect(card.style.right).toBe(`${window.innerWidth - 800}px`);
    expect(card.style.top).toBe('60px');

    // Clicking Call on a different conversation while conv-a is active must keep conv-a's avatar and anchor.
    await act(async () => call.open({ conversationId: 'conv-b', name: 'Grace' }, { anchor: anchorB, avatar: <span>Avatar B</span> }));
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(card.textContent).toContain('Avatar A');
    expect(card.textContent).not.toContain('Avatar B');
    expect(card.style.right).toBe(`${window.innerWidth - 800}px`);
    expect(card.style.top).toBe('60px');

    // Calling open for a different conversation without presentation must also preserve conv-a's presentation.
    await act(async () => call.open({ conversationId: 'conv-b', name: 'Grace' }));
    expect(card.textContent).toContain('Avatar A');
    expect(card.style.right).toBe(`${window.innerWidth - 800}px`);

    // Re-opening the same conversation without presentation preserves existing presentation.
    await act(async () => call.minimize());
    await act(async () => call.open({ conversationId: 'conv-a', name: 'Ada' }));
    const reopenedCard = document.querySelector<HTMLElement>('[data-personal-call-card]')!;
    expect(reopenedCard.textContent).toContain('Avatar A');
    expect(reopenedCard.style.right).toBe(`${window.innerWidth - 800}px`);

    // Re-opening the same conversation WITH a new presentation updates it.
    await act(async () => call.open({ conversationId: 'conv-a', name: 'Ada' }, { anchor: anchorAUpdated, avatar: <span>Avatar A2</span> }));
    expect(reopenedCard.textContent).toContain('Avatar A2');
    expect(reopenedCard.style.right).toBe(`${window.innerWidth - 640}px`);
    expect(reopenedCard.style.top).toBe('84px');
  });

  it('opens realtime voice settings from a failed Personal call', async () => {
    useLocaleStore.setState({ language: 'en' });
    mocks.preflight.mockRejectedValueOnce(new Error('Voice service unavailable'));
    let call!: VoiceCallContextValue;
    function Page() {
      call = useVoiceCall();
      return <button type="button" id="personal-call-anchor">Call</button>;
    }
    await act(async () => root.render(<MemoryRouter initialEntries={['/assistant']}>
      <VoiceCallProvider><Page /><CapabilitySettingsSheet /></VoiceCallProvider>
    </MemoryRouter>));
    const anchor = document.getElementById('personal-call-anchor')!;
    await act(async () => call.open({ conversationId: 'same-session', name: 'Ada' }, { anchor, avatar: null }));
    const card = document.querySelector('[data-personal-call-card]')!;
    const settingsLink = card.querySelector('a')!;
    expect(settingsLink.textContent).toBe(chat.callSettings);
    await act(async () => { settingsLink.focus(); settingsLink.click(); });

    const settings = document.querySelector('[data-capability-settings-sheet][data-state="open"]');
    expect(settings?.querySelector('h2')?.textContent).toBe('Realtime conversation');
    expect(card.contains(settings)).toBe(false);
    expect(call.expanded).toBe(false);
  });

  it('keeps muted native calls connected after a recoverable reply failure', async () => {
    render();
    await act(async () => voice.startVoiceConversation('same-session'));
    act(() => voice.toggleMute());
    act(() => {
      onEvent({ type: 'response.created', payload: { responseId: 'slow' } });
      onEvent({ type: 'response.cancelled', payload: { responseId: 'slow', reason: 'client_cancelled' } });
      onEvent({ type: 'session.error', payload: { code: 'RESPONSE_FAILED', recoverable: true, message: 'Reply stopped' } });
    });
    expect(voice.phase).toBe('recording');
    expect(voice.error).toBeNull();
    expect(track.enabled).toBe(false);
    expect(stop).not.toHaveBeenCalled();
    act(() => voice.toggleMute());
    act(() => onEvent({ type: 'response.created', payload: { responseId: 'next' } }));
    expect(voice.responsePhase).toBe('thinking');
  });

  it('tracks live transcriptHistory across turns, records sent multimodal attachments, and clears on new call start', async () => {
    render();
    await act(async () => voice.startVoiceConversation('conv-v4'));

    act(() => {
      onEvent({ type: 'input.transcript.final', payload: { utteranceId: 'u1', revision: 1, text: 'Check the build status' } });
      onEvent({ type: 'response.created', payload: { responseId: 'r1' } });
      onEvent({ type: 'response.text.delta', payload: { responseId: 'r1', delta: 'All checks passed.' } });
      onEvent({ type: 'response.text.done', payload: { responseId: 'r1' } });
      onEvent({ type: 'response.done', payload: { responseId: 'r1', finishReason: 'completed', audio: false } });
    });

    expect(voice.transcriptHistory).toHaveLength(2);
    expect(voice.transcriptHistory[0]).toMatchObject({ role: 'user', text: 'Check the build status' });
    expect(voice.transcriptHistory[1]).toMatchObject({ role: 'assistant', text: 'All checks passed.' });

    act(() => {
      voice.sendAttachment({ mimeType: 'image/jpeg', dataBase64: 'YWJj', caption: 'screen.jpg' });
    });
    expect(sendMultimodalAttachment).toHaveBeenCalledOnce();
    expect(sendMultimodalAttachment).toHaveBeenCalledWith(expect.objectContaining({
      mimeType: 'image/jpeg',
      kind: 'image',
      urlOrBase64Ref: 'data:image/jpeg;base64,YWJj',
      caption: 'screen.jpg',
    }));
    expect(voice.sentAttachments).toHaveLength(1);
    expect(voice.sentAttachments[0]).toMatchObject({
      mimeType: 'image/jpeg',
      caption: 'screen.jpg',
      previewUrl: 'data:image/jpeg;base64,YWJj',
    });

    act(() => voice.cancelVoiceInput());
    expect(voice.transcriptHistory).toEqual([]);
    expect(voice.sentAttachments).toEqual([]);
  });

  it('toggles the Live Workspace Drawer with unread badge and opens approvals/artifacts inside VoiceCallProvider', async () => {
    useLocaleStore.setState({ language: 'en' });
    let call!: VoiceCallContextValue;
    function Page() { call = useVoiceCall(); return <p>Page</p>; }
    act(() => root.render(<MemoryRouter><VoiceCallProvider><Page /></VoiceCallProvider></MemoryRouter>));
    await act(async () => call.open({ conversationId: 'conv-drawer', name: 'Ada' }));

    act(() => {
      onEvent({
        type: 'agent.artifact',
        payload: {
          taskId: 't1',
          artifactId: 'art-1',
          kind: 'code',
          title: 'patch.ts',
          preview: 'export const ok = true;',
        },
      });
      onEvent({
        type: 'approval.requested',
        payload: {
          requestId: 'apr-1',
          kind: 'approval',
          title: 'Delete production bucket',
          summary: 'Removes bucket assets permanently',
          operation: 'storage.delete',
          riskLevel: 'high',
          allowVoiceConfirm: false,
          version: 1,
          createdAt: Date.now(),
        },
      });
    });

    const badge = document.querySelector('[data-voice-drawer-badge]');
    expect(badge?.textContent).toBe('2');

    const toggle = document.querySelector<HTMLButtonElement>('[data-voice-drawer-toggle]')!;
    await act(async () => toggle.click());

    const drawer = document.querySelector('[data-voice-call-drawer]');
    expect(drawer).not.toBeNull();
    expect(drawer?.textContent).toContain('patch.ts');
    expect(drawer?.textContent).toContain('Delete production bucket');
    expect(document.querySelector('[data-voice-drawer-badge]')).toBeNull();

    const approveBtn = [...drawer!.querySelectorAll('button')].find((b) => b.textContent === messages('en').chat.callApprove)!;
    await act(async () => approveBtn.click());
    expect(submitApprovalDecision).toHaveBeenCalledExactlyOnceWith('apr-1', 'approve', 'tap');

    // Sending an image from the call footer forwards input.multimodal_attachment and lists it in the drawer.
    class FakeFileReader {
      result: string | ArrayBuffer | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.result = 'data:image/jpeg;base64,RkFLRV9JTUc=';
        this.onload?.();
      }
    }
    vi.stubGlobal('FileReader', FakeFileReader);
    vi.stubGlobal('Image', class {
      naturalWidth = 0;
      naturalHeight = 0;
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    });
    const fileInput = document.querySelector<HTMLInputElement>('[data-voice-image-input]')!;
    const file = new File(['fake'], 'diagram.jpg', { type: 'image/jpeg' });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(sendMultimodalAttachment).toHaveBeenCalledWith(expect.objectContaining({
      mimeType: 'image/jpeg',
      kind: 'image',
      urlOrBase64Ref: 'data:image/jpeg;base64,RkFLRV9JTUc=',
      caption: 'diagram.jpg',
    }));
    expect(drawer?.textContent).toContain('diagram.jpg');
    vi.unstubAllGlobals();
  });

  it('handles overlapping response.created during tail-drain without cancelling Response B and commits partial transcript on acoustic_instant barge-in', async () => {
    track.getSettings.mockReturnValue({ echoCancellation: true });
    bargeInMode = 'acoustic_instant';
    render();
    await act(async () => voice.startVoiceConversation('conv-overlap'));

    // Response A finishes text (tail-draining audio on speaker), then server starts Response B
    mocks.pendingAudio = true;
    const onPlayedCallbacks: Array<() => void> = [];
    mocks.playerEnqueue.mockImplementation((_audio: ArrayBuffer, onPlayed: () => void) => {
      onPlayedCallbacks.push(onPlayed);
      return 48;
    });
    act(() => {
      onEvent({ type: 'response.created', payload: { responseId: 'resp-a' } });
      onEvent({ type: 'response.text.delta', payload: { responseId: 'resp-a', delta: 'First sentence.' } });
      onEvent({ type: 'response.text.done', payload: { responseId: 'resp-a' } });
      onAudio(new ArrayBuffer(960), 'resp-a');
      onEvent({ type: 'response.created', payload: { responseId: 'resp-b' } });
      onEvent({ type: 'response.text.delta', payload: { responseId: 'resp-b', delta: 'Second sentence partial' } });
      onAudio(new ArrayBuffer(960), 'resp-b');
    });

    // Must NOT have cancelled resp-b because resp-a was already text-done / draining!
    expect(cancelResponse).not.toHaveBeenCalled();

    // Draining callback for resp-a still sends acknowledgeAudio for resp-a
    mocks.pendingAudio = false;
    act(() => onPlayedCallbacks[0]?.());
    expect(acknowledgeAudio).toHaveBeenCalledWith('resp-a', 960, 24_000);

    // Acoustic instant barge-in commits partial transcript of resp-b before clearing activeResponseIdRef
    mocks.pendingAudio = true;
    act(() => {
      onAudioLevel({ level: 0.25, speaking: true });
      onAudioLevel({ level: 0.28, speaking: true });
      onAudioLevel({ level: 0.3, speaking: true });
    });
    expect(reportLocalBargeIn).toHaveBeenCalledWith('resp-b', 0, 24_000, 0.3);
    expect(voice.transcriptHistory.some((entry) => entry.id === 'assistant:resp-b' && entry.text === 'Second sentence partial')).toBe(true);

    // dismissClarification clears both clarification and pendingApproval for the same requestId
    act(() => {
      onEvent({
        type: 'response.clarification',
        payload: { responseId: 'resp-b', requestId: 'req-both', kind: 'approval', question: 'Confirm?', version: 1, createdAt: 1 },
      });
      onEvent({
        type: 'approval.requested',
        payload: {
          requestId: 'req-both', kind: 'approval', title: 'Confirm', summary: 'Confirm?',
          operation: 'op', riskLevel: 'medium', allowVoiceConfirm: false, version: 1, createdAt: 1,
        },
      });
    });
    expect(voice.clarification?.requestId).toBe('req-both');
    expect(voice.pendingApproval?.requestId).toBe('req-both');
    act(() => voice.dismissClarification('req-both'));
    expect(voice.clarification).toBeNull();
    expect(voice.pendingApproval).toBeNull();
  });

  it('rejects oversized image attachments > 128 KB instead of falling back to raw oversized data URL', async () => {
    const oversized = `data:image/jpeg;base64,${'A'.repeat(140 * 1024)}`;
    class OversizedFileReader {
      result: string | ArrayBuffer | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.result = oversized;
        this.onload?.();
      }
    }
    vi.stubGlobal('FileReader', OversizedFileReader);
    vi.stubGlobal('Image', class {
      naturalWidth = 0;
      naturalHeight = 0;
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    });
    const file = new File(['huge'], 'huge.jpg', { type: 'image/jpeg' });
    await expect(encodeImageAttachment(file)).rejects.toThrow(/128 KB/);
    vi.unstubAllGlobals();
  });

});
