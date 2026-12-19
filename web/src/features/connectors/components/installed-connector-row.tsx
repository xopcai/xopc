import { AlertCircle, CheckCircle2, Link2, PauseCircle, WifiOff } from 'lucide-react';

import type { ConnectorsSettingsMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';

import type { ConnectorDefinition, ConnectorInstance } from '../connectors-api';
import { connectorFiveState } from '../utils/connector-benefits';
import { connectorDescription } from '../utils/connector-copy';
import { ConnectionSummaryCard } from './connection-summary-card';
import { ConnectorLogo } from './connector-logo';

export function InstalledConnectorRow({
  instance,
  definition,
  highlighted = false,
  onOpenDetails,
  t,
}: {
  instance: ConnectorInstance;
  definition?: ConnectorDefinition;
  highlighted?: boolean;
  onOpenDetails: (instance: ConnectorInstance) => void;
  t: ConnectorsSettingsMessages;
}) {
  const fiveState = connectorFiveState(instance);
  const description = definition ? connectorDescription(definition, t) : null;
  const presentation = fiveState === 'ready'
    ? {
        label: t.connectionReady,
        action: t.installedDetails,
        accent: false,
        Icon: CheckCircle2,
        pillClass: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
      }
    : fiveState === 'auth_expired'
      ? {
          label: t.connectionAuthExpired,
          action: t.actionRenew,
          accent: true,
          Icon: AlertCircle,
          pillClass: 'bg-amber-500/14 text-amber-700 dark:text-amber-300',
        }
      : fiveState === 'device_offline'
        ? {
            label: t.connectionUnavailable,
            action: t.actionInspect,
            accent: true,
            Icon: WifiOff,
            pillClass: 'bg-amber-500/14 text-amber-700 dark:text-amber-300',
          }
        : fiveState === 'disabled'
          ? {
              label: t.connectionDisabled,
              action: t.installedDetails,
              accent: false,
              Icon: PauseCircle,
              pillClass: 'bg-surface-inset text-fg-muted',
            }
          : {
              label: t.connectionAccountMissing,
              action: t.actionConnect,
              accent: true,
              Icon: Link2,
              pillClass: 'bg-surface-inset text-fg-muted',
            };

  return (
    <ConnectionSummaryCard
      name={instance.displayName}
      icon={<ConnectorLogo connector={definition} size="sm" />}
      status={<span className={cn('mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', presentation.pillClass)}>
        <presentation.Icon className="size-3" aria-hidden />
        {presentation.label}
      </span>}
      description={description}
      action={presentation.action}
      actionAccent={presentation.accent}
      highlighted={highlighted}
      onOpen={() => onOpenDetails(instance)}
    />
  );
}
