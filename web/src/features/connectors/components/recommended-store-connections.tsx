import { Cable } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { CapabilityIcon } from '@/features/capabilities/capability-icon';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

import type { ConnectorInstance, RecommendedStoreConnection } from '../connectors-api';

export function RecommendedStoreConnections({
  items,
  instances,
  onConnect,
  busy,
}: {
  items: RecommendedStoreConnection[];
  instances: ConnectorInstance[];
  onConnect: (name: string) => void;
  busy: boolean;
}) {
  const t = messages(useLocaleStore(state => state.language)).connectorsSettings;
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-fg">{t.recommendedServices}</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {items.map(item => {
          const installed = instances.some(row => row.connectorId === item.name);
          return (
            <article key={item.name} className="flex min-w-0 items-center gap-3 rounded-xl border border-edge bg-surface-panel p-3">
              <CapabilityIcon iconUrl={item.iconUrl} fallback={Cable} />
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-medium text-fg">{item.displayName}</h3>
                <p className="line-clamp-2 text-xs text-fg-muted">{item.description}</p>
              </div>
              <Button
                type="button"
                variant="secondary"
                className="shrink-0"
                disabled={busy}
                aria-label={`${installed ? t.manageConnection : t.connect} ${item.displayName}`}
                onClick={() => onConnect(item.name)}
              >
                {installed ? t.manageConnection : t.connect}
              </Button>
            </article>
          );
        })}
      </div>
    </section>
  );
}
