import { isElectron } from '@/lib/electron-env';

export type NoteAudioCaptureMode = 'microphone' | 'system_mix';

export interface AcquiredNoteAudio {
  stream: MediaStream;
  mode: NoteAudioCaptureMode;
  micStream?: MediaStream;
  systemStream?: MediaStream;
  cleanup: () => void;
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

export async function acquireNoteAudioStream(
  mode: NoteAudioCaptureMode = 'microphone',
): Promise<AcquiredNoteAudio> {
  if (mode === 'microphone') {
    const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    return {
      stream: micStream,
      mode: 'microphone',
      cleanup: () => {
        micStream.getTracks().forEach((track) => track.stop());
      },
    };
  }

  if (!isSystemAudioMixSupported()) {
    throw new Error('System audio capture is not supported in this environment.');
  }

  let displayStream: MediaStream | null = null;
  let micStream: MediaStream | null = null;
  let audioContext: AudioContext | null = null;

  try {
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

    displayStream = await navigator.mediaDevices.getDisplayMedia(displayOptions);
    displayStream.getVideoTracks().forEach((track) => track.stop());

    const systemAudioTracks = displayStream.getAudioTracks();
    if (systemAudioTracks.length === 0) {
      displayStream.getTracks().forEach((t) => t.stop());
      throw new Error('No system or tab audio track was shared.');
    }

    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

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
    const sysTrackStream = new MediaStream(systemAudioTracks);

    const micGain = audioContext.createGain();
    micGain.gain.value = 1.0;
    audioContext.createMediaStreamSource(micTrackStream).connect(micGain);
    micGain.connect(compressor);

    const sysGain = audioContext.createGain();
    sysGain.gain.value = 1.0;
    audioContext.createMediaStreamSource(sysTrackStream).connect(sysGain);
    sysGain.connect(compressor);

    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      micStream?.getTracks().forEach((t) => t.stop());
      displayStream?.getTracks().forEach((t) => t.stop());
      destination.stream.getTracks().forEach((t) => t.stop());
      if (audioContext && audioContext.state !== 'closed') {
        void audioContext.close().catch(() => undefined);
      }
    };

    const forwardEnd = () => {
      destination.stream.getAudioTracks().forEach((t) => t.stop());
    };
    micStream.getAudioTracks().forEach((t) => t.addEventListener('ended', forwardEnd, { once: true }));
    systemAudioTracks.forEach((t) => t.addEventListener('ended', forwardEnd, { once: true }));

    return {
      stream: destination.stream,
      mode: 'system_mix',
      micStream: micTrackStream,
      systemStream: sysTrackStream,
      cleanup,
    };
  } catch (err) {
    micStream?.getTracks().forEach((t) => t.stop());
    displayStream?.getTracks().forEach((t) => t.stop());
    if (audioContext && audioContext.state !== 'closed') {
      void audioContext.close().catch(() => undefined);
    }
    throw err;
  }
}
