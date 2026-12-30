import { CheckCircle2, Plus, Settings2 } from 'lucide-react';
import { useMemo } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { CONFIGURED_MODELS_SWR_KEY, fetchConfiguredModelsCached, type ConfiguredModel } from '@/features/chat/api/registry-api';
import { ProviderLogo } from '@/features/onboarding/provider-icons';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import {
  mergeProviderRows,
  providersKeysFromConfigRoot,
  type ProviderRowModel,
} from '@/features/settings/providers-api';
import { fetchModelsJson, normalizeModelsJsonConfig, type ModelsJsonConfig } from '@/features/settings/models-json-api';
import { MODELS_JSON_SWR_KEY } from '@/features/settings/models-hub/models-hub-cache';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

export interface ConnectedProvidersMessages {
  title: string;
  titleCount: string;
  empty: string;
  emptyHint: string;
  addProvider: string;
  manage: string;
  models: string;
  modelsCount: string;
  custom: string;
  loading: string;
  noModels: string;
}

interface ConnectedProvidersGridProps {
  labels: ConnectedProvidersMessages;
  data: ConnectedProvidersData;
  onAdd: () => void;
  onManage: (providerId: string, isCustom: boolean) => void;
}

export interface ConnectedProviderCard {
  id: string;
  name: string;
  configured: boolean;
  isCustom: boolean;
  modelCount: number;
}

/** Fetch and merge all provider sources into a unified card list. */
export interface ConnectedProvidersData {
  cards: ConnectedProviderCard[];
  loading: boolean;
  builtinRows: ProviderRowModel[];
  customConfig: ModelsJsonConfig | null;
  allModels: ConfiguredModel[];
}

export function useConnectedProviders(): ConnectedProvidersData {
  const token = useGatewayStore((s) => s.conversationId);
  const hasToken = Boolean(token);

  const { data: cfgData, isLoading: cfgLoading } = useGatewayConfigSwr(hasToken);
  const { data: metaList, isLoading: metaLoading } = useSWR(
    hasToken ? apiUrl('/api/providers/meta') : null,
    async (url: string) => {
      const { payload } = await (await fetch(url, { credentials: 'same-origin', redirect: 'error' })).json();
      return (payload?.providers ?? []) as import('@/features/settings/providers-api').ProviderMeta[];
    },
    { revalidateOnFocus: false },
  );
  const { data: models = [], isLoading: modelsLoading } = useSWR(
    hasToken ? CONFIGURED_MODELS_SWR_KEY : null,
    () => fetchConfiguredModelsCached(),
    { revalidateOnFocus: false },
  );
  const { data: modelsJsonData } = useSWR(
    hasToken ? MODELS_JSON_SWR_KEY : null,
    () => fetchModelsJson(),
    { revalidateOnFocus: false },
  );

  const builtinRows = useMemo((): ProviderRowModel[] => {
    if (!metaList || cfgData === undefined) return [];
    const keys = providersKeysFromConfigRoot(cfgData?.payload?.config);
    return mergeProviderRows(metaList, keys, models);
  }, [metaList, cfgData, models]);

  const customConfig = useMemo((): ModelsJsonConfig | null => {
    if (!modelsJsonData) return null;
    return normalizeModelsJsonConfig(modelsJsonData.config);
  }, [modelsJsonData]);

  const cards = useMemo((): ConnectedProviderCard[] => {
    const result: ConnectedProviderCard[] = [];
    const metaConfigured = new Set(
      (metaList ?? []).filter((p) => p.configured).map((p) => p.id),
    );

    const customProviderIds = new Set(
      customConfig ? Object.keys(customConfig.providers) : [],
    );

    // Built-in configured providers (meta is authoritative for credential state)
    for (const row of builtinRows) {
      if (!metaConfigured.has(row.id)) continue;
      const isCustom = customProviderIds.has(row.id);
      const modelCount = models.filter((m) => m.provider === row.id).length;
      result.push({
        id: row.id,
        name: row.name,
        configured: true,
        isCustom,
        modelCount,
      });
    }

    // Custom providers from models.json not already covered by meta
    if (customConfig) {
      for (const providerId of Object.keys(customConfig.providers)) {
        if (result.some((c) => c.id === providerId)) continue;
        result.push({
          id: providerId,
          name: providerId,
          configured: true,
          isCustom: true,
          modelCount: models.filter(model => model.provider === providerId).length,
        });
      }
    }

    return result;
  }, [builtinRows, customConfig, models, metaList]);

  const loading = cfgLoading || metaLoading || modelsLoading;

  return { cards, loading, builtinRows, customConfig, allModels: models };
}

export function ConnectedProvidersGrid({ labels, data, onAdd, onManage }: ConnectedProvidersGridProps) {
  const { cards, loading } = data;

  if (loading) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <Skeleton className="h-6 w-48 max-w-full" />
        <div className="flex flex-col gap-1">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-16 rounded-lg" />
          ))}
        </div>
      </div>
    );
  }

  const configuredCards = cards.filter((c) => c.configured);

  return (
    <div className="flex flex-col gap-4">
      {/* Section header */}
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-fg">
          {configuredCards.length > 0
            ? labels.titleCount.replace('{{count}}', String(configuredCards.length))
            : labels.title}
        </h2>
        {configuredCards.length > 0 ? (
          <Button type="button" variant="primary" className="gap-1.5" onClick={onAdd}>
            <Plus className="size-3.5" strokeWidth={2} aria-hidden />
            {labels.addProvider}
          </Button>
        ) : null}
      </div>

      {/* Empty state */}
      {configuredCards.length === 0 ? (
        <div className="rounded-xl border border-dashed border-edge bg-surface-grouped/50 px-6 py-10 text-center">
          <p className="text-sm font-medium text-fg">{labels.empty}</p>
          <p className="mt-1 text-sm text-fg-muted">{labels.emptyHint}</p>
          <Button type="button" variant="primary" className="mt-4 gap-1.5" onClick={onAdd}>
            <Plus className="size-3.5" strokeWidth={2} aria-hidden />
            {labels.addProvider}
          </Button>
        </div>
      ) : (
        <div className="divide-y divide-edge-subtle overflow-hidden rounded-xl border border-edge bg-surface-panel dark:bg-surface-grouped/60">
          {configuredCards.map((card) => (
            <ProviderCard
              key={card.id}
              card={card}
              labels={labels}
              onManage={() => onManage(card.id, card.isCustom)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ProviderCard({
  card,
  labels,
  onManage,
}: {
  card: ConnectedProviderCard;
  labels: ConnectedProvidersMessages;
  onManage: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onManage}
      className={cn(
        'group relative flex min-h-14 w-full flex-col justify-center gap-2 px-4 py-3 text-left transition-colors sm:flex-row sm:items-center sm:gap-4 sm:px-5',
        'hover:bg-surface-grouped/70 dark:hover:bg-surface-hover/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
        interaction.pressCard,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <CheckCircle2 className="size-4 shrink-0 text-success-fg" aria-hidden />
        {card.id === 'unbound' && !card.isCustom && <ProviderLogo providerId={card.id} className="size-6 shrink-0" />}
        <span className="min-w-0 text-sm font-semibold leading-snug text-fg">{card.name}</span>
        {card.isCustom ? (
          <span className="shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-[10px] font-medium text-fg-subtle">
            {labels.custom}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-4 pl-6 sm:justify-end sm:pl-0">
        <span className="whitespace-nowrap text-xs text-fg-subtle">
          {card.modelCount > 0
            ? labels.modelsCount.replace('{{count}}', String(card.modelCount))
            : labels.noModels}
        </span>
        <span className="flex items-center gap-1 text-xs font-medium text-accent-fg">
          <Settings2 className="size-3" aria-hidden />
          {labels.manage}
        </span>
      </div>
    </button>
  );
}
