import { CheckCircle2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import type { ConnectorsSettingsMessages } from '@/i18n/messages';

import type { ConnectorDefinition } from '../connectors-api';
import { connectorDescription, connectorSourceLabel } from '../utils/connector-copy';
import { ConnectorLogo } from './connector-logo';

export function ConnectorCard({
  connector,
  installed,
  busy = false,
  showSource = true,
  onInstall,
  onManage,
  onOpenDetails,
  t,
}: {
  connector: ConnectorDefinition;
  installed: boolean;
  busy?: boolean;
  showSource?: boolean;
  onInstall: (connector: ConnectorDefinition) => void;
  onManage?: (connector: ConnectorDefinition) => void;
  onOpenDetails?: (connector: ConnectorDefinition) => void;
  t: ConnectorsSettingsMessages;
}) {
  const description = connectorDescription(connector, t);
  const sourceLabel = showSource ? connectorSourceLabel(connector, t) : null;

  return (
    <article
      className="group relative isolate flex min-h-[8.25rem] flex-col rounded-xl bg-surface-panel p-4 transition-colors hover:bg-surface-panel-hover focus-within:ring-2 focus-within:ring-accent/30"
    >
      {onOpenDetails ? (
        <button
          type="button"
          aria-label={connector.displayName}
          onClick={() => onOpenDetails(connector)}
          className="absolute inset-0 cursor-pointer rounded-[inherit] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        />
      ) : null}

      <div className="flex items-start justify-between gap-3">
        <div className="pointer-events-none relative flex min-w-0 items-center gap-3">
          <ConnectorLogo connector={connector} size="md" />
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold tracking-[-0.01em] text-fg" title={connector.displayName}>
              {connector.displayName}
            </h3>
            {sourceLabel ? (
              <p className="mt-0.5 truncate text-xs text-fg-subtle">{sourceLabel}</p>
            ) : null}
          </div>
        </div>

        <div className="relative z-10 flex shrink-0 items-center">
          {installed ? (
            onManage ? (
              <Button
                type="button"
                variant="tonal"
                className="h-7 rounded-full bg-emerald-500/12 px-2.5 py-0 text-xs font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                disabled={busy}
                aria-label={`${t.manageConnection} ${connector.displayName}`}
                onClick={() => onManage(connector)}
              >
                <CheckCircle2 className="size-3" aria-hidden />
                {t.manageConnection}
              </Button>
            ) : (
              <span className="inline-flex h-7 items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="size-3" aria-hidden />
                {t.connectionReady}
              </span>
            )
          ) : (
            <Button
              type="button"
              variant="tonal"
              className="h-7 rounded-full px-3 py-0 text-xs font-medium"
              disabled={busy}
              aria-label={`${t.connect} ${connector.displayName}`}
              onClick={() => onInstall(connector)}
            >
              {t.connect}
            </Button>
          )}
        </div>
      </div>

      <p
        className="pointer-events-none relative mt-3 line-clamp-2 text-[13px] leading-[1.45] text-fg-muted"
        title={description}
      >
        {description}
      </p>
    </article>
  );
}
