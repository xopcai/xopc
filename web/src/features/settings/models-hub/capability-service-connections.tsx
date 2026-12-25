import type { ModelSetupPreview, ModelSetupUse } from '@xopcai/gateway-contract';
import { useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { modelsJsonPresetKeyForProviderId } from '@/features/settings/models-hub/models-settings-lib';
import { fetchVoiceProviders, fetchVoiceSttProviders } from '@/features/settings/voice-config-api';
import type { StoredLanguage } from '@/lib/storage';

import { AddProviderDialog, type AddProviderDialogMessages } from './add-provider-dialog';
import { serviceDisplayName } from './capability-presentation';
import { capabilityLabels } from './capability-navigation';
import type { ConnectedProvidersData } from './connected-providers-grid';
import { ProviderSetupPanel } from './provider-setup-panel';
import { fetchModelSetup } from './provider-setup-api';

/** Native speech APIs have separate credentials from similarly named LLM providers. */
export function eligibleCapabilityServices(previews: ModelSetupPreview[], use: ModelSetupUse, nativeIds: string[] = []) {
  return previews.filter(preview => !nativeIds.includes(preview.providerId)
    && preview.uses.some(entry => entry.id === use && entry.choices.length > 0));
}

export function CapabilityServiceConnections({ use, data, language, labels, onSaved, inline = false, onPendingChange, onAuthorizingChange, onEditingChange }: {
  use: ModelSetupUse; data: ConnectedProvidersData; language: StoredLanguage;
  labels: AddProviderDialogMessages; onSaved: () => void; inline?: boolean; onPendingChange?: (pending: boolean) => void; onAuthorizingChange?: (authorizing: boolean) => void; onEditingChange?: (editing: boolean) => void;
}) {
  const zh = language === 'zh';
  const [provider, setProvider] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [authorizing, setAuthorizingState] = useState(false);
  const setPending = useCallback((pending: boolean) => { setBusy(pending); onPendingChange?.(pending); }, [onPendingChange]);
  const setAuthorizing = useCallback((pending: boolean) => { setAuthorizingState(pending); onAuthorizingChange?.(pending); }, [onAuthorizingChange]);
  const voiceKind = use === 'transcription' ? 'stt' : use === 'speech' ? 'tts' : undefined;
  const configuredIds = new Set(data.cards.filter(card => card.modelCount > 0 || Boolean(data.customConfig?.providers?.[card.id])).map(card => card.id));
  const ids = [...new Set([...data.builtinRows.map(row => row.id), ...configuredIds])]
    .filter(id => !modelsJsonPresetKeyForProviderId(id) || configuredIds.has(id)).sort();
  const { data: catalog, error, isLoading, mutate } = useSWR(data.loading ? null : ['capability-service-connections', use, ids.join(',')], async () => {
    const native = voiceKind === 'stt' ? await fetchVoiceSttProviders() : voiceKind === 'tts' ? await fetchVoiceProviders() : undefined;
    const sharedIds = native?.providers.filter(entry => !entry.diagnostics.requiresApiKey).map(entry => entry.id);
    const nativeIds = native?.providers.filter(entry => entry.diagnostics.requiresApiKey).map(entry => entry.id) ?? [];
    const candidates = sharedIds ? ids.filter(id => sharedIds.includes(id)) : ids;
    const results = await Promise.allSettled(candidates.map(fetchModelSetup));
    const previews = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    return { services: eligibleCapabilityServices(previews, use, nativeIds), failed: results.some(result => result.status === 'rejected') };
  }, { revalidateOnFocus: false });
  const eligibleIds = new Set(catalog?.services.map(service => service.providerId));
  useEffect(() => { onEditingChange?.(Boolean(provider)); return () => onEditingChange?.(false); }, [provider, onEditingChange]);
  if (provider && inline) {
    const currentRow = data.builtinRows.find(row => row.id === provider);
    const brand = currentRow?.setupProfile?.brand;
    const alternatives = brand
      ? data.builtinRows.filter(row => row.setupProfile?.brand === brand && eligibleIds.has(row.id))
      : [];
    return <section className="overflow-hidden rounded-xl border border-edge"><ProviderSetupPanel key={provider} inline providerId={provider} row={currentRow} alternatives={alternatives} onChooseProvider={setProvider} targetUse={use} language={language} onPendingChange={setPending} onAuthorizingChange={setAuthorizing} onDone={() => setProvider(undefined)} onApplied={() => { void mutate(); setProvider(undefined); onSaved(); }} /></section>;
  }
  return <section className="space-y-3 rounded-xl border border-edge p-4">
    <h2 className="text-sm font-semibold text-fg">{zh ? '选择服务' : 'Choose a service'}</h2>
    {data.loading || isLoading ? <Skeleton className="h-24 w-full" /> : null}
    {error || catalog?.failed ? <p role="alert" className="text-sm text-fg-muted">{zh ? '部分服务目录暂时不可用。' : 'Some service catalogs are unavailable.'}<Button variant="ghost" onClick={() => void mutate()}>{zh ? '重试' : 'Retry'}</Button></p> : null}
    {([true, false] as const).map(configured => {
      const services = catalog?.services.filter(service => service.configured === configured) ?? [];
      return services.length ? <div key={String(configured)} className="space-y-2"><h3 className="text-xs font-medium text-fg-muted">{configured ? (zh ? '已连接' : 'Connected') : (zh ? '添加服务' : 'Add a service')}</h3>{services.map(service => <button key={service.providerId} type="button" disabled={busy || authorizing} onClick={() => setProvider(service.providerId)} className="flex min-h-14 w-full items-center justify-between gap-3 rounded-lg px-3 py-3 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50">
      <span className="min-w-0 text-sm font-medium text-fg">{serviceDisplayName(service.providerId, service.profile.name, zh)}</span>
      <span className="shrink-0 text-sm text-accent-fg">{configured ? (zh ? '选择' : 'Choose') : (zh ? '连接' : 'Connect')}</span>
    </button>)}</div> : null;
    })}
    {catalog && !catalog.services.length && !catalog.failed ? <p className="text-sm text-fg-muted">{zh ? '暂无支持此能力的模型服务。' : 'No model services currently support this capability.'}</p> : null}
    <p className="text-xs text-fg-muted">{zh ? `仅列出支持${capabilityLabels[use][0]}的服务。` : 'Only compatible services are shown. Reuse saved credentials, then return to select a model.'}</p>
    {provider ? <AddProviderDialog key={provider} open initialProviderId={provider} initialUse={use} connectOnly onOpenChange={open => { if (!open) setProvider(undefined); }} builtinRows={data.builtinRows.filter(row => eligibleIds.has(row.id))} customConfig={data.customConfig} labels={labels} language={language} onSaved={() => { void mutate(); setProvider(undefined); onSaved(); }} /> : null}
  </section>;
}
