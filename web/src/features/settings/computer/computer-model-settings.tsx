import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { CONFIGURED_MODELS_SWR_KEY, fetchConfiguredModelsCached } from '@/features/chat/api/registry-api';
import { ModelSelector } from '@/features/chat/model/model-selector';
import { messages } from '@/i18n/messages';

import { fetchGlobalDefaults, updateGlobalDefaults } from '../global-defaults-api';

/** Both settings destinations edit the same global binding and SWR cache. */
export function ComputerModelSettings({ zh }: { zh: boolean }) {
  const { computerSettings: t, chat } = messages(zh ? 'zh' : 'en');
  const defaults = useSWR('settings-agent-defaults', fetchGlobalDefaults);
  const registry = useSWR(CONFIGURED_MODELS_SWR_KEY, fetchConfiguredModelsCached);
  const savedModel = defaults.data?.defaults.models.computerUse?.primary ?? '';
  const savedGrounding = defaults.data?.defaults.models.computerGrounding?.primary ?? '';
  const [model, setModel] = useState(savedModel);
  const [grounding, setGrounding] = useState(savedGrounding);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState<'model' | 'grounding' | null>(null);
  useEffect(() => { setModel(savedModel); }, [savedModel]);
  useEffect(() => { setGrounding(savedGrounding); }, [savedGrounding]);
  const modelChanged = model !== savedModel;
  const groundingChanged = grounding !== savedGrounding;
  const models = registry.data ?? [];
  const canCheckModels = !registry.isLoading && !registry.error;
  const compatible = !model || models.some(entry => entry.id === model && entry.computerUse);
  const groundingCompatible = !grounding || models.some(entry => entry.id === grounding && entry.vision === true);
  const canSave = (modelChanged || groundingChanged)
    && (!modelChanged || !model || (canCheckModels && compatible))
    && (!groundingChanged || !grounding || (canCheckModels && groundingCompatible));

  const save = async () => {
    if (busy || !canSave) return;
    setBusy(true);
    setError('');
    setSavedNotice(null);
    try {
      const latest = await fetchGlobalDefaults();
      const updatedModels = { ...latest.defaults.models };
      if (modelChanged) {
        if (model) updatedModels.computerUse = { primary: model, fallbacks: [] };
        else delete updatedModels.computerUse;
      }
      if (groundingChanged) {
        if (grounding) updatedModels.computerGrounding = { primary: grounding, fallbacks: [] };
        else delete updatedModels.computerGrounding;
      }
      const next = await updateGlobalDefaults({ ...latest.defaults, models: updatedModels }, {
        scope: 'models', expectedModels: latest.defaults.models,
      });
      await defaults.mutate(next, false);
      setSavedNotice(groundingChanged ? 'grounding' : 'model');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  return <section aria-label={t.model} className="space-y-3">
    <h2 className="text-sm font-semibold text-fg">{t.model}</h2>
    {!defaults.data && !defaults.error ? <Skeleton className="h-52 w-full rounded-xl" /> : defaults.error ?
      <div role="alert" className="text-sm text-danger">{String(defaults.error)}<Button onClick={() => { void defaults.mutate().catch(() => {}); }}>{t.retry}</Button></div> :
      <div className="rounded-2xl border border-edge bg-surface-panel p-4 sm:p-5">
        <div className="space-y-2">
          {registry.isLoading ? <Skeleton className="h-11 w-full rounded-lg" /> : <ModelSelector
            value={model} onChange={value => { setModel(value); setSavedNotice(null); }} disabled={busy}
            capabilitiesFilter="computer-use" models={models} modelsError={registry.error}
            placeholder={t.autoAgentModelOption} searchPlaceholder={t.searchModel} noMatches={t.noModels}
            registryEmptyHint={t.noModels} allowEmpty emptyLabel={t.autoAgentModelOption} ariaLabel={t.modelLabel}
            className="w-full" contentAlign="start" />}
          <p className="text-xs text-fg-muted">{model ? t.modelDataUse : t.autoAgentModelHint}</p>
          {!compatible && canCheckModels && <p role="status" className="text-sm text-warning">{t.modelUnavailable}</p>}
        </div>
        <div className="mt-4 space-y-2 border-t border-edge-subtle pt-4">
          <p className="text-sm font-medium text-fg">{t.groundingModel}</p>
          {registry.isLoading ? <Skeleton className="h-11 w-full rounded-lg" /> : <ModelSelector
            value={grounding} onChange={value => { setGrounding(value); setSavedNotice(null); }} disabled={busy}
            capabilitiesFilter="computer-grounding" models={models} modelsError={registry.error}
            placeholder={t.groundingFallbackOption} searchPlaceholder={t.searchModel} noMatches={chat.modelNoMatches}
            registryEmptyHint={t.noGroundingModels} allowEmpty emptyLabel={t.groundingFallbackOption} ariaLabel={t.groundingModel}
            className="w-full" contentAlign="start" />}
          <p className="text-xs text-fg-muted">{grounding ? t.groundingDataUse : t.groundingFallbackHint}</p>
          {!groundingCompatible && canCheckModels && <p role="status" className="text-sm text-warning">{t.groundingUnavailable}</p>}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-fg-muted">
          <Button asChild variant="ghost" className="h-auto p-0 text-xs"><Link to="/settings/capabilities/models?add=1">{t.manageModels}</Link></Button>
          {savedNotice && <span role="status">{savedNotice === 'model' ? t.modelSaved : t.groundingSaved}</span>}
          <Button variant="primary" className="ms-auto" disabled={busy || !canSave} onClick={() => { void save(); }}>{t.saveModel}</Button>
        </div>
        {registry.error && <p role="alert" className="mt-3 text-sm text-danger">{String(registry.error)}<Button onClick={() => { void registry.mutate().catch(() => {}); }}>{t.retry}</Button></p>}
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      </div>}
  </section>;
}
