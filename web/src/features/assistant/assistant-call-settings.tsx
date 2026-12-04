import { HIGGS_REALTIME_REF, HIGGS_REALTIME_VOICES, type HiggsVoice, type VoiceCallPreferences, type VoiceCallPreferencesPatch } from '@xopcai/realtime-protocol/voice';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import type { BosonVoiceSettings } from '@/features/settings/voice-config-api';

export function AssistantCallSettings({ preferences, settings, failed, disabled, zh, onChange, onOpenServices }: {
  preferences?: VoiceCallPreferences;
  settings?: BosonVoiceSettings;
  failed: boolean;
  disabled: boolean;
  zh: boolean;
  onChange: (patch: VoiceCallPreferencesPatch) => Promise<boolean>;
  onOpenServices?: () => void;
}) {
  const defaultModel = settings?.defaultForNatural ? HIGGS_REALTIME_REF : settings?.legacyModel;
  const selected = preferences?.naturalModel;
  const effective = selected ?? defaultModel;
  const higgs = effective === HIGGS_REALTIME_REF;
  const models = settings?.naturalModels ?? (settings?.legacyModel
    ? [{ id: settings.legacyModel, name: settings.legacyModelLabel ?? settings.legacyModel, tools: undefined }] : []);
  const effectiveModel = models.find(model => model.id === effective);
  const missingModel = selected && selected !== HIGGS_REALTIME_REF && !models.some(model => model.id === selected);
  return <section className="space-y-3" aria-label={zh ? '语音通话设置' : 'Voice call settings'}>
    <fieldset disabled={disabled} className="space-y-3">
      {!settings && !failed && <Skeleton className="h-10 w-full" />}
      {failed && <p role="alert" className="text-sm text-danger">{zh ? '无法读取自然语音模型。' : 'Could not load natural voice models.'}</p>}
      {settings && <>
        <div className="space-y-1 text-sm">
          <span className="block">{zh ? '通话模型' : 'Call model'}</span>
          <Select side="top" aria-label={zh ? '自然语音模型' : 'Natural voice model'} value={selected ?? 'inherit'} onChange={event => onChange({ naturalModel: event.target.value === 'inherit' ? null : event.target.value })}>
            <SelectOption value="inherit">{zh ? '跟随系统' : 'Follow system'}{defaultModel ? ` · ${defaultModel === HIGGS_REALTIME_REF ? 'Higgs Realtime' : settings.legacyModelLabel ?? defaultModel}` : ''}</SelectOption>
            {models.map(model => <SelectOption key={model.id} value={model.id}>{model.name}{model.tools === false ? (zh ? ' · 仅对话' : ' · Conversation only') : ''}</SelectOption>)}
            {(settings.credentialSource || selected === HIGGS_REALTIME_REF) && <SelectOption value={HIGGS_REALTIME_REF}>Higgs Realtime</SelectOption>}
            {missingModel && <SelectOption value={selected}>{selected} · {zh ? '不可用' : 'Unavailable'}</SelectOption>}
          </Select>
          {effectiveModel?.tools === false && <p className="text-xs text-fg-muted">{zh
            ? '此模型仅支持语音交流，不能交办任务。'
            : 'This model supports conversation only and cannot delegate tasks.'}</p>}
        </div>
        {higgs && <div className="space-y-1 text-sm">
          <span className="block">{zh ? '声音' : 'Voice'}</span>
          <Select side="top" aria-label={zh ? '自然语音音色' : 'Natural voice'} value={preferences?.higgsVoice ?? 'inherit'} onChange={event => onChange({ higgsVoice: event.target.value === 'inherit' ? null : event.target.value as HiggsVoice })}>
            <SelectOption value="inherit">{zh ? '跟随系统音色' : 'Follow system voice'} · {settings.voice === 'default' ? (zh ? '模型默认' : 'Model default') : settings.voice}</SelectOption>
            {HIGGS_REALTIME_VOICES.map(id => <SelectOption key={id} value={id}>{id === 'default' ? (zh ? '模型默认' : 'Model default') : id}</SelectOption>)}
          </Select>
        </div>}
        {onOpenServices && (!effective || missingModel || (higgs && !settings.credentialSource)) && <Button type="button" variant="ghost" onClick={onOpenServices}>
          {zh ? '设置自然语音服务' : 'Set up natural voice'}
        </Button>}
      </>}
    </fieldset>
  </section>;
}
