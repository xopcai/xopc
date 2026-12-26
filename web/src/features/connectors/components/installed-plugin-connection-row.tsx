import { AlertCircle, CheckCircle2, ChevronRight, Clock3, PauseCircle, Plug } from 'lucide-react';

import { CapabilityIcon } from '@/features/capabilities/capability-icon';
import type { ExtensionApiRow } from '@/features/extensions/types';
import { cn } from '@/lib/cn';

/** Plugin-owned accounts are managed by the plugin's declared setup flow. */
export function pluginHasConnection(extension: ExtensionApiRow): boolean {
  return extension.format === 'agent-plugin' && Boolean(extension.pluginId) && (
    Boolean(extension.setup?.authorizations?.length)
    || extension.authorizationStatus === 'required'
    || Boolean(extension.components?.mcp.some(server => server.type !== 'stdio'))
  );
}

export function InstalledPluginConnectionRow({ extension, language, onOpen }: {
  extension: ExtensionApiRow;
  language: string;
  onOpen: () => void;
}) {
  const zh = language.startsWith('zh');
  const t = (cn: string, en: string) => zh ? cn : en;
  const preparing = extension.installationState === 'preparing';
  const disabled = extension.activationEligible === false;
  const needsAuthorization = extension.authorizationStatus === 'required';
  const status = preparing ? t('未安装', 'Not installed') : disabled ? t('已停用', 'Disabled')
    : needsAuthorization ? t('需要授权', 'Authorization required')
      : extension.readiness === 'blocked' || extension.readiness === 'degraded' ? t('暂不可用', 'Unavailable')
        : t('已就绪', 'Ready');
  const action = preparing ? t('继续安装', 'Continue install') : !disabled && needsAuthorization
    ? t('去授权', 'Connect account') : t('查看详情', 'View details');
  const accounts = extension.setup?.authorizations ?? [];
  const title = accounts.length === 1 ? accounts[0].title : extension.name;
  const needsAttention = !disabled && (needsAuthorization || extension.readiness === 'blocked' || extension.readiness === 'degraded');
  const StatusIcon = preparing ? Clock3 : disabled ? PauseCircle : needsAttention ? AlertCircle : CheckCircle2;
  const pillClass = preparing || disabled
    ? 'bg-surface-inset text-fg-muted'
    : needsAttention
      ? 'bg-amber-500/14 text-amber-700 dark:text-amber-300'
      : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';

  return <button type="button" onClick={onOpen}
    className="flex min-h-[8.75rem] w-full min-w-0 flex-col rounded-xl bg-surface-panel p-4 text-left transition-colors hover:bg-surface-panel-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent">
    <span className="flex w-full min-w-0 items-start gap-3">
      <CapabilityIcon iconUrl={extension.branding?.iconUrl} fallback={Plug} className="size-9" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-fg" title={title}>{title}</span>
        <span className={cn('mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', pillClass)}>
          <StatusIcon className="size-3" aria-hidden />
          {status}
        </span>
      </span>
    </span>
    <span className="mt-2 block w-full truncate text-xs leading-5 text-fg-muted" title={extension.name}>{t('由插件提供', 'Provided by plugin')} · {extension.name}</span>
    <span className={cn('mt-auto flex w-full items-center justify-end gap-1 pt-2 text-xs', (preparing || needsAttention) ? 'font-medium text-accent-fg' : 'text-fg-muted')}>
      {action}
      <ChevronRight className="size-3.5 shrink-0" aria-hidden />
    </span>
  </button>;
}
