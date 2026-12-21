// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteRecording } from '@xopcai/gateway-contract';

import {
  createNoteAudioCaptureSession,
  SystemAudioPermissionError,
} from '../recordings/audio-capture-mixer';
import { GlobalNoteRecorderHost } from '../recordings/global-note-recorder-host';
import { NoteLiveRecorderBar } from '../recordings/note-live-recorder-bar';
import {
  NOTE_RECORDING_AUDIO_BITS_PER_SECOND,
  resetNoteRecorderSession,
  useNoteRecorderStore,
} from '../recordings/note-recorder-store';
import { useNoteRecorder } from '../recordings/use-note-recorder';

function createFakeTrack(kind: 'audio' | 'video') {
  const listeners = new Map<string, Set<() => void>>();
  return {
    kind,
    readyState: 'live',
    stop: vi.fn(function (this: { readyState: string }) {
      this.readyState = 'ended';
    }),
    addEventListener: vi.fn((event: string, cb: () => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(cb);
    }),
    removeEventListener: vi.fn((event: string, cb: () => void) => {
      listeners.get(event)?.delete(cb);
    }),
    emit(event: string) {
      for (const cb of listeners.get(event) ?? []) cb();
    },
  };
}

class FakeMediaStream {
  private readonly tracks: ReturnType<typeof createFakeTrack>[];
  constructor(tracks: ReturnType<typeof createFakeTrack>[] = []) {
    this.tracks = [...tracks];
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
}

function installWebAudioMocks() {
  const destinationStream = new FakeMediaStream([createFakeTrack('audio')]);
  const makeNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
    gain: { value: 1 },
    threshold: { value: 0 },
    knee: { value: 0 },
    ratio: { value: 0 },
    attack: { value: 0 },
    release: { value: 0 },
  });

  class FakeAudioContext {
    state = 'running';
    resume = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockResolvedValue(undefined);
    createMediaStreamDestination = vi.fn(() => ({ stream: destinationStream }));
    createDynamicsCompressor = vi.fn(() => makeNode());
    createGain = vi.fn(() => makeNode());
    createMediaStreamSource = vi.fn(() => makeNode());
  }

  vi.stubGlobal('MediaStream', FakeMediaStream);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  return { destinationStream };
}

describe('createNoteAudioCaptureSession hot-switching', () => {
  const origMediaDevices = navigator.mediaDevices;
  const origElectronAPI = window.electronAPI;

  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: origMediaDevices,
    });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: origElectronAPI,
    });
    vi.restoreAllMocks();
  });

  it('hot-switches from microphone to system_mix and back without replacing output stream', async () => {
    const { destinationStream } = installWebAudioMocks();
    const micTrack = createFakeTrack('audio');
    const sysAudioTrack = createFakeTrack('audio');
    const sysVideoTrack = createFakeTrack('video');

    const getUserMedia = vi.fn().mockResolvedValue(new FakeMediaStream([micTrack]));
    const getDisplayMedia = vi
      .fn()
      .mockResolvedValue(new FakeMediaStream([sysVideoTrack, sysAudioTrack]));

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, getDisplayMedia },
    });

    const onSystemTrackEnded = vi.fn();
    const session = await createNoteAudioCaptureSession({
      mode: 'microphone',
      onSystemTrackEnded,
    });

    expect(session.stream).toBe(destinationStream);
    expect(session.mode).toBe('microphone');
    expect(session.systemStream).toBeUndefined();

    await session.switchMode('system_mix');
    expect(session.mode).toBe('system_mix');
    expect(session.stream).toBe(destinationStream);
    expect(session.systemStream).toBeDefined();
    expect(sysVideoTrack.stop).toHaveBeenCalledTimes(1);

    // If OS/browser stops system share, session falls back to microphone without killing mic.
    sysAudioTrack.emit('ended');
    expect(onSystemTrackEnded).toHaveBeenCalledTimes(1);
    expect(session.mode).toBe('microphone');
    expect(session.systemStream).toBeUndefined();
    expect(micTrack.stop).not.toHaveBeenCalled();

    session.cleanup();
    expect(micTrack.stop).toHaveBeenCalledTimes(1);
  });

  it('requests macOS screen permission and throws SystemAudioPermissionError when denied', async () => {
    installWebAudioMocks();
    const micTrack = createFakeTrack('audio');
    const getUserMedia = vi.fn().mockResolvedValue(new FakeMediaStream([micTrack]));
    const getDisplayMedia = vi.fn();

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, getDisplayMedia },
    });

    const getPermissions = vi.fn().mockResolvedValue({ screen: 'denied', microphone: 'granted' });
    const requestScreen = vi.fn().mockResolvedValue({ status: 'denied', outcome: 'opened-settings' });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        platform: 'darwin',
        system: { getPermissions, requestScreen },
      },
    });

    const session = await createNoteAudioCaptureSession({ mode: 'microphone' });
    await expect(session.switchMode('system_mix')).rejects.toBeInstanceOf(SystemAudioPermissionError);

    expect(requestScreen).toHaveBeenCalledTimes(1);
    expect(getDisplayMedia).not.toHaveBeenCalled();
    // Ongoing mic capture must remain intact.
    expect(session.mode).toBe('microphone');
    expect(micTrack.stop).not.toHaveBeenCalled();
    session.cleanup();
  });
});

describe('GlobalNoteRecorderHost & NoteLiveRecorderBar', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const origMediaDevices = navigator.mediaDevices;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    installWebAudioMocks();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(),
        getDisplayMedia: vi.fn(),
      },
    });
    resetNoteRecorderSession();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    resetNoteRecorderSession();
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: origMediaDevices,
    });
    vi.restoreAllMocks();
  });

  const ACTIVE_REC: NoteRecording = {
    id: 'rec-live-1',
    noteId: 'note-1',
    clipIndex: 1,
    status: 'recording',
    durationMs: 0,
    transcriptText: '',
    source: 'web',
    recordedAt: Date.now(),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    segments: [],
  };

  it('shows the global floating recording card when away from the recording note and hides it when docked on that note', async () => {
    useNoteRecorderStore.setState({
      noteId: 'note-1',
      noteTitle: '周会纪要',
      activeRecording: ACTIVE_REC,
      phase: 'recording',
      audioMode: 'microphone',
      elapsedMs: 12_000,
      dockMode: 'docked',
      compact: false,
      interimByTrack: {
        mic: {
          utteranceId: 'u-1',
          track: 'mic',
          speakerLabel: '我',
          startedAtMs: 1_000,
          text: '大家好',
        },
        system: {
          utteranceId: 'u-2',
          track: 'system',
          speakerLabel: '对方',
          startedAtMs: 2_000,
          text: '我们开始吧',
        },
      },
    });

    // When on /chat (away from note-1), floating card must appear automatically.
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat']}>
          <GlobalNoteRecorderHost />
        </MemoryRouter>,
      );
    });

    const card = container.querySelector('[data-note-recording-window="expanded"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('00:12');
    expect(card?.textContent).toContain('周会纪要');
    expect(card?.textContent).toContain('我:');
    expect(card?.textContent).toContain('对方:');
    expect(card?.querySelectorAll('[role="radio"]').length).toBe(2);

    // Clicking "Open note" navigates to /notes/note-1; while dockMode === 'docked', floating card yields to docked bar.
    const openNoteBtn = [...card!.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Open note') || b.textContent?.includes('打开笔记'),
    );
    expect(openNoteBtn).toBeDefined();
    await act(async () => {
      openNoteBtn!.click();
    });
    expect(container.querySelector('[data-note-recording-window]')).toBeNull();

    // Popping out while on /notes/note-1 shows the floating card again.
    await act(async () => {
      useNoteRecorderStore.getState().setDockMode('floating');
    });
    expect(container.querySelector('[data-note-recording-window="expanded"]')).not.toBeNull();
  });

  it('renders interactive audio source switcher and float button inside NoteLiveRecorderBar', async () => {
    const onSwitchAudioMode = vi.fn();
    const onPopOutFloating = vi.fn();

    await act(async () => {
      root.render(
        <NoteLiveRecorderBar
          recording={ACTIVE_REC}
          phase="recording"
          elapsedMs={5_000}
          audioMode="microphone"
          liveSegments={[]}
          interimText=""
          streamingAvailable
          zh
          onSwitchAudioMode={onSwitchAudioMode}
          onPopOutFloating={onPopOutFloating}
          onPause={() => {}}
          onResume={() => {}}
          onFinish={() => {}}
          onOpenTranscript={() => {}}
        />,
      );
    });

    const radios = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.length).toBe(2);
    await act(async () => radios[1].click());
    expect(onSwitchAudioMode).toHaveBeenCalledWith('system_mix');

    const floatBtn = container.querySelector<HTMLButtonElement>('button[aria-label="悬浮小窗"]');
    expect(floatBtn).not.toBeNull();
    await act(async () => floatBtn!.click());
    expect(onPopOutFloating).toHaveBeenCalledTimes(1);
  });

  it('keeps recording alive when useNoteRecorder unmounts on route or note switch', async () => {
    useNoteRecorderStore.setState({
      noteId: 'note-1',
      noteTitle: '保持录音',
      activeRecording: ACTIVE_REC,
      phase: 'recording',
      audioMode: 'system_mix',
      elapsedMs: 8_000,
    });

    function Probe({ noteId }: { noteId: string }) {
      const rec = useNoteRecorder({ noteId });
      return <div data-phase={rec.phase} data-elsewhere={String(rec.isActiveElsewhere)} />;
    }

    await act(async () => {
      root.render(<Probe noteId="note-1" />);
    });
    expect(container.querySelector('[data-phase="recording"]')).not.toBeNull();

    // Switching to another note must NOT kill the active recording.
    await act(async () => {
      root.render(<Probe noteId="note-2" />);
    });
    expect(container.querySelector('[data-phase="idle"][data-elsewhere="true"]')).not.toBeNull();
    expect(useNoteRecorderStore.getState().phase).toBe('recording');
    expect(useNoteRecorderStore.getState().noteId).toBe('note-1');
    expect(useNoteRecorderStore.getState().audioMode).toBe('system_mix');

    // Unmounting completely must still preserve the active recording.
    await act(async () => {
      root.render(null);
    });
    expect(useNoteRecorderStore.getState().phase).toBe('recording');
    expect(useNoteRecorderStore.getState().activeRecording?.id).toBe(ACTIVE_REC.id);
  });

  it('scopes start errors to errorNoteId so unrelated notes do not show stale error banners', async () => {
    useNoteRecorderStore.setState({
      phase: 'idle',
      error: 'Microphone permission denied',
      errorCode: null,
      errorNoteId: 'note-1',
    });

    function ErrorProbe({ noteId }: { noteId: string }) {
      const rec = useNoteRecorder({ noteId });
      return <div data-error={rec.error ?? ''} />;
    }

    await act(async () => {
      root.render(<ErrorProbe noteId="note-2" />);
    });
    expect(container.querySelector('[data-error]')?.getAttribute('data-error')).toBe('');

    await act(async () => {
      root.render(<ErrorProbe noteId="note-1" />);
    });
    expect(container.querySelector('[data-error]')?.getAttribute('data-error')).toBe(
      'Microphone permission denied',
    );
  });

  it('records with speech-optimized bitrate and preserves audio for retry/download if finish upload fails', async () => {
    const micTrack = createFakeTrack('audio');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(new FakeMediaStream([micTrack])),
        getDisplayMedia: vi.fn(),
      },
    });

    const recordedOptions: Array<MediaRecorderOptions | undefined> = [];
    class FakeMediaRecorder {
      static isTypeSupported = vi.fn((mime: string) => mime === 'audio/webm;codecs=opus');
      state: 'inactive' | 'recording' | 'paused' = 'inactive';
      mimeType: string;
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onerror: (() => void) | null = null;
      private stopListeners: Array<() => void> = [];

      constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
        recordedOptions.push(options);
        this.mimeType = options?.mimeType || 'audio/webm';
      }
      start() {
        this.state = 'recording';
        this.ondataavailable?.({ data: new Blob(['meeting-audio-chunk'], { type: this.mimeType }) });
      }
      stop() {
        this.state = 'inactive';
        for (const cb of this.stopListeners) cb();
        this.stopListeners = [];
      }
      addEventListener(event: string, cb: () => void) {
        if (event === 'stop') this.stopListeners.push(cb);
      }
    }
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);

    let finishAttempt = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/recordings') && init?.method === 'POST') {
        return new Response(JSON.stringify(ACTIVE_REC), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/stream-ticket')) {
        return new Response(JSON.stringify({
          ticket: 't',
          wsPath: '/ws',
          protocol: 'p',
          capabilities: { streaming: false, dualTrack: false, sampleRate: 16_000 },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/finish')) {
        finishAttempt += 1;
        if (finishAttempt === 1) {
          return new Response(JSON.stringify({ error: 'Uploaded audio exceeds 256 MB limit' }), {
            status: 413,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ...ACTIVE_REC, status: 'ready', audioAttachmentId: 'att-saved' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const started = await useNoteRecorderStore.getState().start({ noteId: 'note-1', noteTitle: '周会' });
    expect(started).toBe(true);
    expect(recordedOptions[0]).toEqual({
      mimeType: 'audio/webm;codecs=opus',
      audioBitsPerSecond: NOTE_RECORDING_AUDIO_BITS_PER_SECOND,
    });

    const firstResult = await useNoteRecorderStore.getState().finish();
    expect(firstResult).toBeNull();
    expect(useNoteRecorderStore.getState().error).toBe('Uploaded audio exceeds 256 MB limit');
    expect(useNoteRecorderStore.getState().hasPendingFinishRetry).toBe(true);
    expect(useNoteRecorderStore.getState().hasPendingAudioBackup).toBe(true);

    // Backup download should work while pending finish is preserved.
    const createObjectURL = vi.fn(() => 'blob:meeting-backup');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
    expect(useNoteRecorderStore.getState().downloadPendingAudio()).toBe(true);
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    // Retrying finish uploads the preserved audio blob without losing it.
    const retried = await useNoteRecorderStore.getState().retryFinish();
    expect(retried?.status).toBe('ready');
    expect(useNoteRecorderStore.getState().hasPendingFinishRetry).toBe(false);
    expect(useNoteRecorderStore.getState().hasPendingAudioBackup).toBe(false);
    expect(useNoteRecorderStore.getState().error).toBeNull();
  });
});
