import { voiceSettingsCatalogSchema, voiceSupportsMode } from '@xopcai/realtime-protocol/voice';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { modelDisplayName } from '@/lib/model-display-name';
import { useState } from 'react';
import useSWR from 'swr';

import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import type { VoiceSettingsMessages } from '@/i18n/messages';
import { selectTriggerClass } from '@/lib/form-field-width';
import { useLocaleStore } from '@/stores/locale-store';

import { fetchRealtimeVoiceStatus } from './voice-config-api';
import { VoiceDiagnostics } from './voice-diagnostics';
import type { VoiceSettingsState } from './voice-settings.types';

export function VoiceSetup({ section, v, form, pending, onChange }: {
  section: 'listening' | 'diagnostics';
  v: VoiceSettingsMessages;
  form: VoiceSettingsState;
  pending: boolean;
  onChange: (form: VoiceSettingsState) => void;
}) {
  const language = useLocaleStore((state) => state.language);
  const s = v.setup;
  const signature = JSON.stringify(form);
  const [verified, setVerified] = useState({ signature, input: false });
  if (verified.signature !== signature) setVerified({ signature, input: false });
  const { data: status, error, isLoading } = useSWR(
    pending ? null : ['voice-realtime-status', signature], fetchRealtimeVoiceStatus,
    { revalidateOnFocus: true },
  );
  const { data: catalog } = useSWR(apiUrl('/api/voice/catalog'), async (url: string) => voiceSettingsCatalogSchema.parse((await fetchJson<{ payload: unknown }>(url)).payload));
  const realtime = form.voice.realtime;
  const currentVoice = realtime.omni?.voice ?? '';
  const voiceOptions = realtime.omni?.provider === 'qwen-token-plan-cn'
    ? [{ id: realtime.omni.voice, name: realtime.omni.voice }]
    : realtime.omni?.provider === 'xopc-cloud'
      ? catalog?.models.find(model => model.id === realtime.omni?.model)?.voice.voices.filter(voice => voiceSupportsMode(voice, 'conversation')) ?? []
      : ['Cherry', 'Ethan', 'Serena', 'Chelsie'].map((id) => ({ id, name: id }));
  const canListen = Boolean(status?.enabled && status.stt);
  const updateRealtime = (patch: Partial<typeof realtime>) => onChange({
    ...form, voice: { ...form.voice, realtime: { ...realtime, ...patch } },
  });
  const statusLabel = (configured: boolean, passed: boolean, disabled = !realtime.enabled) =>
    pending ? s.pending : configured ? passed && verified.signature === signature ? s.verified : s.unverified : disabled ? s.disabled : s.needsSetup;

  return (
    <section className="space-y-5 rounded-xl bg-surface-hover/20 p-4 sm:p-5" aria-label={s.service}>
      {section === 'listening' ? <>
      <label className="flex items-center justify-between gap-3 text-sm font-medium text-fg"><span>{s.enable}</span><input type="checkbox" role="switch" aria-checked={realtime.enabled} className="ui-checkbox" checked={realtime.enabled} onChange={(e) => updateRealtime({ enabled: e.target.checked })} /></label>
      {realtime.omni ? <div className="flex flex-wrap items-center justify-between gap-3">
        <label htmlFor="realtime-voice" className="text-sm font-medium text-fg">{s.voice}</label>
        <Select id="realtime-voice" className={`${selectTriggerClass} w-full sm:w-56`} value={currentVoice} onChange={(e) => {
          if (realtime.omni) updateRealtime({ omni: { ...realtime.omni, voice: e.target.value } });
        }}>
          {currentVoice && !voiceOptions.some((voice) => voice.id === currentVoice) ? <SelectOption value={currentVoice}>{currentVoice}</SelectOption> : null}
          {voiceOptions.map((voice) => <SelectOption key={voice.id} value={voice.id}>{modelDisplayName(voice, language)}{'gender' in voice && voice.gender ? ` · ${voice.gender === 'female' ? (language === 'zh' ? '女声' : 'Female') : (language === 'zh' ? '男声' : 'Male')}` : ''}{'style' in voice && voice.style ? ` · ${voice.style}` : ''}</SelectOption>)}
        </Select>
        {(() => {
          const selected = voiceOptions.find((voice) => voice.id === currentVoice);
          return selected && 'description' in selected && typeof selected.description === 'string'
            ? <p className="text-xs text-fg-muted">{selected.description}</p> : null;
        })()}
      </div> : null}
      <label className="flex items-center justify-between gap-4 text-sm text-fg"><span>{s.bargeIn}<span className="mt-1 block text-xs text-fg-muted">{v.realtime.bargeInDescription}</span></span><input type="checkbox" role="switch" aria-checked={realtime.bargeIn} checked={realtime.bargeIn} className="size-4 accent-accent" onChange={(e) => updateRealtime({ bargeIn: e.target.checked })} /></label>
      </> : null}
      {section === 'diagnostics' ? <>
        {isLoading ? <Skeleton className="h-16 w-full" /> : <div className="space-y-2 text-sm" role="status">
          <p>{v.experience.dictationReady} · {statusLabel(canListen, verified.input)}</p>
          <p>{v.experience.omniReady} · {statusLabel(Boolean(status?.capabilities.natural.available), false)}</p>
        </div>}
        <p className="text-xs text-fg-muted">{v.experience.configurationOnly}</p>
      <VoiceDiagnostics key={`${signature}:${JSON.stringify(status)}`} v={v} canListen={canListen} disabled={pending || isLoading || Boolean(error)} onVerified={(result) => setVerified({ signature, input: result.input })} />
      </> : null}
    </section>
  );
}
