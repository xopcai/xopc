import { HIGGS_REALTIME_REF, HIGGS_REALTIME_VOICES, type HiggsVoice, type VoiceCallPreferences, type VoiceCallPreferencesPatch } from '@xopcai/realtime-protocol/voice';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import type { BosonVoiceSettings } from '@/features/settings/voice-config-api';

export function AssistantCallSettings({ preferences, settings, failed, disabled, zh, onChange, onOpenServices, layout = 'stacked' }: {
  preferences?: VoiceCallPreferences;
  settings?: BosonVoiceSettings;
  failed: boolean;
  disabled: boolean;
  zh: boolean;
  onChange: (patch: VoiceCallPreferencesPatch) => Promise<boolean>;
  onOpenServices?: () => void;
  layout?: 'stacked' | 'row';
}) {
  const defaultModel = settings?.defaultForNatural ? HIGGS_REALTIME_REF : settings?.legacyModel;
  const selected = preferences?.naturalModel;
  const effective = selected ?? defaultModel;
  const higgs = effective === HIGGS_REALTIME_REF;
  const models = settings?.naturalModels ?? (settings?.legacyModel
    ? [{ id: settings.legacyModel, name: settings.legacyModelLabel ?? settings.legacyModel, tools: undefined }] : []);
  const effectiveModel = models.find(model => model.id === effective);
  const missingModel = selected && selected !== HIGGS_REALTIME_REF && !models.some(model => model.id === selected);
  const needsSetup = Boolean(onOpenServices && (!effective || missingModel || (higgs && !settings?.credentialSource)));

  if (layout === 'row') {
    if (!settings && !failed) {
      return <div className="px-4 py-3.5 sm:px-5"><Skeleton className="h-10 w-full rounded-lg" /></div>;
    }
    if (failed) {
      return <div className="px-4 py-3.5 sm:px-5"><p role="alert" className="text-sm text-danger">{zh ? '无法读取自然语音模型。' : 'Could not load natural voice models.'}</p></div>;
    }
    if (!settings) return null;
    return <>
      <div className="px-4 py-3.5 sm:px-5">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-5">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-fg">{zh ? '通话模型' : 'Call model'}</div>
            {effectiveModel?.tools === false && (
              <p className="mt-0.5 text-xs leading-5 text-fg-muted">
                {zh ? '此模型仅支持语音交流，不能交办任务。' : 'This model supports conversation only and cannot delegate tasks.'}
              </p>
            )}
          </div>
          <div className="min-w-0 shrink-0 sm:w-64">
            <Select
              align="end"
              disabled={disabled}
              aria-label={zh ? '自然语音模型' : 'Natural voice model'}
              value={selected ?? 'inherit'}
              onChange={event => onChange({ naturalModel: event.target.value === 'inherit' ? null : event.target.value })}
            >
              <SelectOption value="inherit">{zh ? '跟随系统' : 'Follow system'}{defaultModel ? ` · ${defaultModel === HIGGS_REALTIME_REF ? 'Higgs Realtime' : settings.legacyModelLabel ?? defaultModel}` : ''}</SelectOption>
              {models.map(model => <SelectOption key={model.id} value={model.id}>{model.name}{model.tools === false ? (zh ? ' · 仅对话' : ' · Conversation only') : ''}</SelectOption>)}
              {(settings.credentialSource || selected === HIGGS_REALTIME_REF) && <SelectOption value={HIGGS_REALTIME_REF}>Higgs Realtime</SelectOption>}
              {missingModel && <SelectOption value={selected}>{selected} · {zh ? '不可用' : 'Unavailable'}</SelectOption>}
            </Select>
          </div>
        </div>
        {needsSetup && onOpenServices && (
          <div className="mt-2.5 flex justify-end">
            <Button type="button" variant="ghost" disabled={disabled} className="h-8 px-2.5 text-xs" onClick={onOpenServices}>
              {zh ? '设置自然语音服务' : 'Set up natural voice'}
            </Button>
          </div>
        )}
      </div>
      {higgs && (
        <div className="px-4 py-3.5 sm:px-5">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-5">
            <div className="min-w-0 flex-1 text-sm font-medium text-fg">{zh ? '声音' : 'Voice'}</div>
            <div className="min-w-0 shrink-0 sm:w-64">
              <Select
                align="end"
                disabled={disabled}
                aria-label={zh ? '自然语音音色' : 'Natural voice'}
                value={preferences?.higgsVoice ?? 'inherit'}
                onChange={event => onChange({ higgsVoice: event.target.value === 'inherit' ? null : event.target.value as HiggsVoice })}
              >
                <SelectOption value="inherit">{zh ? '跟随系统音色' : 'Follow system voice'} · {settings.voice === 'default' ? (zh ? '模型默认' : 'Model default') : settings.voice}</SelectOption>
                {HIGGS_REALTIME_VOICES.map(id => <SelectOption key={id} value={id}>{id === 'default' ? (zh ? '模型默认' : 'Model default') : id}</SelectOption>)}
              </Select>
            </div>
          </div>
        </div>
      )}
    </>;
  }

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
        {needsSetup && onOpenServices && <Button type="button" variant="ghost" onClick={onOpenServices}>
          {zh ? '设置自然语音服务' : 'Set up natural voice'}
        </Button>}
      </>}
    </fieldset>
  </section>;
}
