import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface VoicePreferences {
  captions: boolean;
  microphoneId: string;
  speakerId: string;
  setCaptions: (value: boolean) => void;
  setMicrophoneId: (value: string) => void;
  setSpeakerId: (value: string) => void;
}

/** Device and display preferences stay on this browser, never in gateway config. */
export const useVoicePreferencesStore = create<VoicePreferences>()(persist((set) => ({
  captions: true,
  microphoneId: '',
  speakerId: '',
  setCaptions: (captions) => set({ captions }),
  setMicrophoneId: (microphoneId) => set({ microphoneId }),
  setSpeakerId: (speakerId) => set({ speakerId }),
}), { name: 'xopc-voice-preferences' }));

export function supportsAudioOutputSelection(): boolean {
  return (
    typeof AudioContext !== 'undefined' &&
    typeof (AudioContext.prototype as { setSinkId?: unknown }).setSinkId === 'function'
  );
}

export function getPreferredSpeakerId(): string {
  return useVoicePreferencesStore.getState().speakerId;
}

export function setPreferredSpeakerId(deviceId: string): void {
  useVoicePreferencesStore.getState().setSpeakerId(deviceId);
}

export function voiceInputConstraints(): MediaTrackConstraints {
  const microphoneId = useVoicePreferencesStore.getState().microphoneId;
  return {
    echoCancellation: true, noiseSuppression: true, autoGainControl: true,
    ...(microphoneId ? { deviceId: { exact: microphoneId } } : {}),
  };
}
