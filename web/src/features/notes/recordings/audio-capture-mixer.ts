import { ensureElectronMicrophonePermission, requestPreferredMicrophoneStream } from '@/features/voice/microphone-access';
import { acquireMicrophoneLease, releaseMicrophoneLease } from '@/features/voice/microphone-lease';
import { isElectron } from '@/lib/electron-env';

export type NoteAudioCaptureMode = 'microphone' | 'system_mix';

export class SystemAudioPermissionError extends Error {
  readonly code = 'screen_permission_required' as const;

  constructor(message?: string) {
    super(
      message
        ?? 'Screen & System Audio Recording permission is required to capture computer audio.',
    );
    this.name = 'SystemAudioPermissionError';
  }
}

export interface AcquiredNoteAudio {
  stream: MediaStream;
  mode: NoteAudioCaptureMode;
  micStream?: MediaStream;
  systemStream?: MediaStream;
  cleanup: () => void;
}

export interface NoteAudioCaptureSession extends AcquiredNoteAudio {
  switchMode: (nextMode: NoteAudioCaptureMode) => Promise<void>;
}

export interface CreateNoteAudioCaptureSessionOptions {
  mode?: NoteAudioCaptureMode;
  onSystemTrackEnded?: () => void;
  onMicTrackEnded?: () => void;
}

export function isSystemAudioMixSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (
    !isElectron() &&
    typeof navigator.userAgent === 'string' &&
    /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
  ) {
    return false;
  }
  return (
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
    typeof AudioContext !== 'undefined'
  );
}

async function ensureElectronScreenAudioPermission(): Promise<void> {
  if (!isElectron() || typeof window === 'undefined') return;
  const api = window.electronAPI;
  if (api?.platform !== 'darwin' || !api.system?.getPermissions) return;

  try {
    const perms = await api.system.getPermissions();
    if (perms?.screen === 'granted') return;

    if (api.system.requestScreen) {
      const result = await api.system.requestScreen();
      if (result?.status === 'granted') return;
    }
    throw new SystemAudioPermissionError();
  } catch (err) {
    if (err instanceof SystemAudioPermissionError) throw err;
    // If IPC inspection failed unexpectedly, let getDisplayMedia attempt normally.
  }
}

async function acquireSystemDisplayStream(): Promise<{
  displayStream: MediaStream;
  systemAudioTracks: MediaStreamTrack[];
}> {
  if (!isSystemAudioMixSupported()) {
    throw new Error('System audio capture is not supported in this environment.');
  }

  await ensureElectronScreenAudioPermission();

  const desktopApp = isElectron();
  const displayOptions: DisplayMediaStreamOptions & Record<string, unknown> = {
    video: desktopApp ? true : { displaySurface: 'browser' },
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
    ...(desktopApp
      ? {}
      : {
          systemAudio: 'include',
          selfBrowserSurface: 'exclude',
          surfaceSwitching: 'include',
        }),
  };

  let displayStream: MediaStream;
  try {
    displayStream = await navigator.mediaDevices.getDisplayMedia(displayOptions);
  } catch (err) {
    if (desktopApp && typeof window !== 'undefined' && window.electronAPI?.platform === 'darwin') {
      const perms = await window.electronAPI.system?.getPermissions?.().catch(() => null);
      if (perms && perms.screen !== 'granted') {
        throw new SystemAudioPermissionError();
      }
    }
    throw err;
  }

  displayStream.getVideoTracks().forEach((track) => track.stop());

  const systemAudioTracks = displayStream.getAudioTracks();
  if (systemAudioTracks.length === 0) {
    displayStream.getTracks().forEach((t) => t.stop());
    throw new Error(
      desktopApp
        ? 'No system audio track was available.'
        : 'No system or tab audio track was shared. Enable "Share tab audio" when selecting a source.',
    );
  }

  return { displayStream, systemAudioTracks };
}

function canUsePersistentWebAudioMixer(): boolean {
  return typeof AudioContext !== 'undefined' && typeof MediaStream !== 'undefined';
}

/**
 * Create a persistent audio capture session that supports hot-switching between
 * `'microphone'` and `'system_mix'` without stopping the downstream MediaRecorder
 * (preserving a single contiguous WebM/MP4 container).
 */
export async function createNoteAudioCaptureSession(
  options: CreateNoteAudioCaptureSessionOptions = {},
): Promise<NoteAudioCaptureSession> {
  const initialMode = options.mode ?? 'microphone';
  const leaseOwner = Symbol('note-audio-capture');
  if (!acquireMicrophoneLease(leaseOwner)) {
    throw new Error('Microphone is currently in use by another voice feature.');
  }
  let displayStream: MediaStream | null = null;
  let systemAudioTracks: MediaStreamTrack[] = [];
  let micStream: MediaStream | null = null;
  let audioContext: AudioContext | null = null;

  try {
    // In browsers, getDisplayMedia MUST be invoked on the first tick of the user gesture
    // before awaiting getUserMedia.
    if (initialMode === 'system_mix') {
      const acquired = await acquireSystemDisplayStream();
      displayStream = acquired.displayStream;
      systemAudioTracks = acquired.systemAudioTracks;
    }

    await ensureElectronMicrophonePermission();
    micStream = await requestPreferredMicrophoneStream();

    // Fallback when AudioContext is unavailable (only possible in microphone-only environments).
    if (!canUsePersistentWebAudioMixer()) {
      let cleanedUp = false;
      const fallbackMic = micStream;
      const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        releaseMicrophoneLease(leaseOwner);
        fallbackMic.getTracks().forEach((t) => t.stop());
      };
      return {
        stream: fallbackMic,
        get mode() {
          return 'microphone' as const;
        },
        get micStream() {
          return fallbackMic;
        },
        get systemStream() {
          return undefined;
        },
        async switchMode(nextMode: NoteAudioCaptureMode) {
          if (nextMode === 'system_mix') {
            throw new Error('System audio capture is not supported in this environment.');
          }
        },
        cleanup,
      };
    }

    audioContext = new AudioContext();
    if (audioContext.state === 'suspended') {
      await audioContext.resume().catch(() => undefined);
    }

    const destination = audioContext.createMediaStreamDestination();
    const compressor = audioContext.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 24;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.15;
    compressor.connect(destination);

    const micTrackStream = new MediaStream(micStream.getAudioTracks());
    const micGain = audioContext.createGain();
    micGain.gain.value = 1.0;
    const micSource = audioContext.createMediaStreamSource(micTrackStream);
    micSource.connect(micGain);
    micGain.connect(compressor);

    let currentMode: NoteAudioCaptureMode = 'microphone';
    let currentDisplayStream: MediaStream | null = null;
    let currentSystemStream: MediaStream | undefined;
    let sysSource: MediaStreamAudioSourceNode | null = null;
    let sysGain: GainNode | null = null;
    let sysEndedCleanup: (() => void) | null = null;
    let cleanedUp = false;

    const micAudioTracks = micStream.getAudioTracks();
    const handleMicEnded = () => {
      if (cleanedUp) return;
      options.onMicTrackEnded?.();
    };
    micAudioTracks.forEach((t) => t.addEventListener('ended', handleMicEnded, { once: true }));

    const detachSystemAudio = () => {
      sysEndedCleanup?.();
      sysEndedCleanup = null;
      try {
        sysSource?.disconnect();
      } catch {
        /* ignore */
      }
      try {
        sysGain?.disconnect();
      } catch {
        /* ignore */
      }
      sysSource = null;
      sysGain = null;
      currentDisplayStream?.getTracks().forEach((t) => t.stop());
      currentDisplayStream = null;
      currentSystemStream = undefined;
      currentMode = 'microphone';
    };

    const attachSystemAudio = (
      nextDisplayStream: MediaStream,
      nextSystemTracks: MediaStreamTrack[],
    ) => {
      detachSystemAudio();
      if (!audioContext || cleanedUp) {
        nextDisplayStream.getTracks().forEach((t) => t.stop());
        return;
      }

      const sysTrackStream = new MediaStream(nextSystemTracks);
      const gain = audioContext.createGain();
      gain.gain.value = 1.0;
      const source = audioContext.createMediaStreamSource(sysTrackStream);
      source.connect(gain);
      gain.connect(compressor);

      currentDisplayStream = nextDisplayStream;
      currentSystemStream = sysTrackStream;
      sysSource = source;
      sysGain = gain;
      currentMode = 'system_mix';

      const handleSystemEnded = () => {
        if (cleanedUp || currentDisplayStream !== nextDisplayStream) return;
        detachSystemAudio();
        options.onSystemTrackEnded?.();
      };
      nextSystemTracks.forEach((t) => t.addEventListener('ended', handleSystemEnded, { once: true }));
      sysEndedCleanup = () => {
        nextSystemTracks.forEach((t) => t.removeEventListener('ended', handleSystemEnded));
      };
    };

    if (initialMode === 'system_mix' && displayStream && systemAudioTracks.length > 0) {
      attachSystemAudio(displayStream, systemAudioTracks);
      // Ownership moved to currentDisplayStream so catch block does not double-stop.
      displayStream = null;
    }

    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      releaseMicrophoneLease(leaseOwner);
      micAudioTracks.forEach((t) => t.removeEventListener('ended', handleMicEnded));
      detachSystemAudio();
      try {
        micSource.disconnect();
      } catch {
        /* ignore */
      }
      try {
        micGain.disconnect();
      } catch {
        /* ignore */
      }
      try {
        compressor.disconnect();
      } catch {
        /* ignore */
      }
      micStream?.getTracks().forEach((t) => t.stop());
      destination.stream.getTracks().forEach((t) => t.stop());
      if (audioContext && audioContext.state !== 'closed') {
        void audioContext.close().catch(() => undefined);
      }
    };

    const switchMode = async (nextMode: NoteAudioCaptureMode): Promise<void> => {
      if (cleanedUp) {
        throw new Error('Audio capture session has already ended.');
      }
      if (nextMode === currentMode) return;

      if (nextMode === 'microphone') {
        detachSystemAudio();
        return;
      }

      // Acquire system audio BEFORE altering the active mic pipeline so cancellation/errors
      // never interrupt the ongoing recording.
      const acquired = await acquireSystemDisplayStream();
      if (cleanedUp) {
        acquired.displayStream.getTracks().forEach((t) => t.stop());
        return;
      }
      if (audioContext && audioContext.state === 'suspended') {
        await audioContext.resume().catch(() => undefined);
      }
      attachSystemAudio(acquired.displayStream, acquired.systemAudioTracks);
    };

    return {
      stream: destination.stream,
      get mode() {
        return currentMode;
      },
      get micStream() {
        return micTrackStream;
      },
      get systemStream() {
        return currentSystemStream;
      },
      switchMode,
      cleanup,
    };
  } catch (err) {
    releaseMicrophoneLease(leaseOwner);
    micStream?.getTracks().forEach((t) => t.stop());
    displayStream?.getTracks().forEach((t) => t.stop());
    if (audioContext && audioContext.state !== 'closed') {
      void audioContext.close().catch(() => undefined);
    }
    throw err;
  }
}

export async function acquireNoteAudioStream(
  mode: NoteAudioCaptureMode = 'microphone',
): Promise<AcquiredNoteAudio> {
  return createNoteAudioCaptureSession({ mode });
}
