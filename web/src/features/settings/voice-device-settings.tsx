import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { getVoiceCallHotkeyLabels } from '@/features/voice/realtime/voice-hotkeys';
import type { VoiceSettingsMessages } from '@/i18n/messages';
import {
  getPreferredSpeakerId,
  setPreferredSpeakerId,
  supportsAudioOutputSelection,
  useVoicePreferencesStore,
} from '@/stores/voice-preferences-store';

export { getPreferredSpeakerId, setPreferredSpeakerId, supportsAudioOutputSelection };

export function VoiceDeviceSettings({ v }: { v: VoiceSettingsMessages }) {
  const microphoneId = useVoicePreferencesStore((state) => state.microphoneId);
  const setMicrophoneId = useVoicePreferencesStore((state) => state.setMicrophoneId);
  const speakerId = useVoicePreferencesStore((state) => state.speakerId);
  const setSpeakerId = useVoicePreferencesStore((state) => state.setSpeakerId);
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [speakers, setSpeakers] = useState<MediaDeviceInfo[]>([]);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const mounted = useRef(false);
  const sinkIdSupported = supportsAudioOutputSelection();
  const hotkeyLabels = getVoiceCallHotkeyLabels();

  useEffect(() => {
    mounted.current = true;
    const refresh = () => {
      void navigator.mediaDevices?.enumerateDevices().then((list) => {
        if (!mounted.current) return;
        setMicrophones(list.filter((device) => device.kind === 'audioinput'));
        setSpeakers(list.filter((device) => device.kind === 'audiooutput'));
      }).catch(() => {});
    };
    refresh();
    navigator.mediaDevices?.addEventListener('devicechange', refresh);
    return () => {
      mounted.current = false;
      navigator.mediaDevices?.removeEventListener('devicechange', refresh);
    };
  }, []);

  const requestDevices = async () => {
    setPending(true);
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      const list = await navigator.mediaDevices.enumerateDevices();
      if (!mounted.current) return;
      setMicrophones(list.filter((device) => device.kind === 'audioinput'));
      setSpeakers(list.filter((device) => device.kind === 'audiooutput'));
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mounted.current) setPending(false);
    }
  };

  return (
    <section className="space-y-4 rounded-xl bg-surface-hover/20 p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-2 text-sm">
          <span>{v.experience.microphone}</span>
          <Select value={microphoneId} onChange={(e) => setMicrophoneId(e.target.value)}>
            <SelectOption value="">{v.experience.systemDevice}</SelectOption>
            {microphoneId && !microphones.some((device) => device.deviceId === microphoneId) ? (
              <SelectOption value={microphoneId}>{v.experience.unavailable}</SelectOption>
            ) : null}
            {microphones
              .filter((device) => device.deviceId && device.deviceId !== 'default')
              .map((device, i) => (
                <SelectOption key={device.deviceId} value={device.deviceId}>
                  {device.label || `${v.experience.microphone} ${i + 1}`}
                </SelectOption>
              ))}
          </Select>
        </label>

        <label className="block space-y-2 text-sm">
          <span>{v.experience.speaker}</span>
          <Select
            disabled={!sinkIdSupported}
            value={sinkIdSupported ? speakerId : ''}
            onChange={(e) => setSpeakerId(e.target.value)}
          >
            <SelectOption value="">{v.experience.systemDevice}</SelectOption>
            {sinkIdSupported && speakerId && !speakers.some((device) => device.deviceId === speakerId) ? (
              <SelectOption value={speakerId}>{v.experience.unavailable}</SelectOption>
            ) : null}
            {speakers
              .filter((device) => device.deviceId && device.deviceId !== 'default')
              .map((device, i) => (
                <SelectOption key={device.deviceId} value={device.deviceId}>
                  {device.label || `${v.experience.speaker} ${i + 1}`}
                </SelectOption>
              ))}
          </Select>
          {!sinkIdSupported ? (
            <p className="text-xs text-fg-muted" data-speaker-unsupported="">
              {v.experience.speakerUnsupported}
            </p>
          ) : null}
        </label>
      </div>

      <p className="text-xs text-fg-muted">{v.experience.deviceHint}</p>

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" disabled={pending} onClick={() => void requestDevices()}>
          {v.experience.refreshDevices}
        </Button>
      </div>

      {error ? <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p> : null}

      <div className="space-y-2 rounded-lg border border-edge-subtle bg-surface-base/45 p-3">
        <p className="text-xs font-medium text-fg">{v.experience.hotkeysTitle}</p>
        <dl className="grid gap-1.5 text-xs text-fg-muted sm:grid-cols-3">
          <div className="flex items-center justify-between gap-2 sm:flex-col sm:items-start">
            <dt>{v.experience.hotkeyToggleMute}</dt>
            <dd>
              <kbd className="rounded border border-edge bg-surface-panel px-1.5 py-0.5 font-mono text-[11px] text-fg">
                {hotkeyLabels.toggleMute}
              </kbd>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2 sm:flex-col sm:items-start">
            <dt>{v.experience.hotkeyPushToTalk}</dt>
            <dd>
              <kbd className="rounded border border-edge bg-surface-panel px-1.5 py-0.5 font-mono text-[11px] text-fg">
                {v.experience.hotkeySpace}
              </kbd>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2 sm:flex-col sm:items-start">
            <dt>{v.experience.hotkeyEndCall}</dt>
            <dd>
              <kbd className="rounded border border-edge bg-surface-panel px-1.5 py-0.5 font-mono text-[11px] text-fg">
                {hotkeyLabels.endCall}
              </kbd>
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
