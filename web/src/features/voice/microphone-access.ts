import { useVoicePreferencesStore, voiceInputConstraints } from '@/stores/voice-preferences-store';

export function errorName(error: unknown): string {
  return error instanceof DOMException || error instanceof Error ? error.name : '';
}

export async function getMicrophonePermissionState(): Promise<PermissionState | null> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) return null;
  try {
    return (await navigator.permissions.query({ name: 'microphone' })).state;
  } catch {
    return null;
  }
}

export async function ensureElectronMicrophonePermission(options?: {
  permissionState?: PermissionState | null;
  onRequesting?: () => void;
}): Promise<void> {
  const electronSystem = typeof window !== 'undefined' ? window.electronAPI?.system : undefined;
  const permissionState = options?.permissionState !== undefined
    ? options.permissionState
    : await getMicrophonePermissionState();
  const hasRequestMicrophone = typeof electronSystem?.requestMicrophone === 'function';
  if (hasRequestMicrophone && permissionState !== 'granted') {
    options?.onRequesting?.();
    const permission = await electronSystem.requestMicrophone();
    const requiresMacosReauthorization = window.electronAPI?.platform === 'darwin' && permission.status !== 'granted';
    if (permission.status === 'denied' || requiresMacosReauthorization) {
      throw new Error('Microphone permission denied');
    }
  } else if (!hasRequestMicrophone && permissionState !== 'granted') {
    options?.onRequesting?.();
  }
}

/**
 * Request a microphone MediaStream using the user's preferred audio device.
 * If a saved deviceId is unplugged or overconstrained, falls back to the system
 * default microphone and clears the stale preference so future starts stay fast.
 */
export async function requestPreferredMicrophoneStream(signal?: AbortSignal): Promise<MediaStream> {
  signal?.throwIfAborted();
  const constraints = voiceInputConstraints();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
    if (signal?.aborted) {
      stream.getTracks().forEach((track) => track.stop());
      signal.throwIfAborted();
    }
    return stream;
  } catch (cause) {
    const name = errorName(cause);
    if (!signal?.aborted && constraints.deviceId && (name === 'OverconstrainedError' || name === 'NotFoundError')) {
      const { deviceId: _deviceId, ...fallbackConstraints } = constraints;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: fallbackConstraints });
      if (signal?.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        signal.throwIfAborted();
      }
      useVoicePreferencesStore.getState().setMicrophoneId('');
      return stream;
    }
    throw cause;
  }
}

export function pickSupportedAudioMimeType(
  candidates: readonly string[] = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'],
): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return 'audio/webm';
  }
  return candidates.find((item) => MediaRecorder.isTypeSupported(item)) ?? 'audio/webm';
}

export function audioExtensionForMime(mimeType: string): string {
  if (mimeType.includes('mp4') || mimeType.includes('m4a')) return 'm4a';
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'mp3';
  if (mimeType.includes('wav')) return 'wav';
  return 'webm';
}
