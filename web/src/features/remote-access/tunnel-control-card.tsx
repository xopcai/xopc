import { AlertTriangle, Globe, Loader2, Power } from 'lucide-react';

import { CopyTextRow } from '@/components/ui/copy-text-row';
import { Button } from '@/components/ui/button';
import { settingsFormSectionClassName } from '@/features/settings/settings-form-section.utils';
import { tunnelRecoveryProofRejected } from '@/features/remote-access/tunnel-api';
import type { TunnelStatusResponse } from '@/features/remote-access/tunnel-api';
import { TunnelStartProgressPanel } from '@/features/remote-access/tunnel-start-progress';
import { cn } from '@/lib/cn';
import type { TunnelSettingsMessages } from '@/i18n/messages';

function statusLabel(t: TunnelSettingsMessages, status: TunnelStatusResponse): string {
  if (status.state === 'connected') return t.statusConnected;
  if (status.state === 'error') return t.statusError;
  if (status.startProgress?.phase === 'reconnecting_frpc') return t.statusReconnecting;
  if (status.startProgress?.phase === 'starting_frpc') return t.statusStartingFrpc;
  if (status.startProgress?.phase === 'registering') return t.statusRegistering;
  if (status.startProgress?.phase === 'preparing_frpc' || status.frpcDownload) return t.statusPreparingFrpc;
  if (status.state === 'connecting' || status.state === 'reconnecting') return t.statusConnecting;
  return t.statusOff;
}

function statusTone(status: TunnelStatusResponse): 'connected' | 'progress' | 'error' | 'off' {
  if (status.state === 'connected') return 'connected';
  if (status.state === 'error') return 'error';
  if (
    status.state === 'connecting' ||
    status.state === 'reconnecting' ||
    status.startProgress ||
    status.frpcDownload
  ) {
    return 'progress';
  }
  return 'off';
}

function toneClasses(tone: ReturnType<typeof statusTone>): string {
  switch (tone) {
    case 'connected':
      return 'bg-success-soft text-success-fg';
    case 'progress':
      return 'bg-warning-soft text-warning-fg';
    case 'error':
      return 'bg-danger-soft text-danger-fg';
    default:
      return 'bg-surface-hover text-fg-muted';
  }
}

function formatUptime(since: string | null): string {
  if (!since) return '—';
  const ms = Date.now() - new Date(since).getTime();
  if (ms < 0) return '—';
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return `${hrs}h ${rem}m`;
}

type Props = {
  t: TunnelSettingsMessages;
  status: TunnelStatusResponse;
  isLoading: boolean;
  statusErr: unknown;
  starting: boolean;
  stopping: boolean;
  showConsentExpired: boolean;
  copyLabels: { copy: string; copied: string; copyFailed: string };
  showPublicUrl?: boolean;
  startDisabled?: boolean;
  startDisabledReason?: string;
  stepLabel?: string;
  onStart: () => void;
  onStop: () => void;
};

export function TunnelControlCard({
  t,
  status: st,
  isLoading,
  statusErr,
  starting,
  stopping,
  showConsentExpired,
  copyLabels,
  showPublicUrl = true,
  startDisabled = false,
  startDisabledReason,
  stepLabel,
  onStart,
  onStop,
}: Props) {
  const recoveryRequired = st.state === 'error' && tunnelRecoveryProofRejected(new Error(st.lastError ?? ''));
  const tone = statusTone(st);
  const active = st.enabled || starting;
  const showProgress =
    starting ||
    st.state === 'connecting' ||
    st.state === 'reconnecting' ||
    Boolean(st.startProgress) ||
    Boolean(st.frpcDownload);

  return (
    <section className={cn(settingsFormSectionClassName(), 'space-y-4')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium',
              toneClasses(tone),
            )}
          >
            <span
              className={cn(
                'size-1.5 rounded-full',
                tone === 'connected' && 'bg-emerald-500',
                tone === 'progress' && 'bg-amber-500 animate-pulse',
                tone === 'error' && 'bg-red-500',
                tone === 'off' && 'bg-fg-subtle',
              )}
              aria-hidden
            />
            {isLoading && !st.enabled ? (
              <span
                aria-hidden="true"
                className="inline-block h-3 w-16 animate-pulse rounded-full bg-surface-hover/70 motion-reduce:animate-none"
              />
            ) : statusLabel(t, st)}
          </span>
          {st.connectedSince && st.state === 'connected' ? (
            <span className="text-xs text-fg-subtle">
              {t.uptime} {formatUptime(st.connectedSince)}
            </span>
          ) : null}
        </div>
        <Globe className="size-4 text-fg-subtle" strokeWidth={1.75} aria-hidden />
      </div>

      {statusErr ? (
        <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-fg" role="alert">
          {statusErr instanceof Error ? statusErr.message : String(statusErr)}
        </p>
      ) : null}

      {showConsentExpired ? (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning-fg" role="status">
          {t.consentExpiredBanner}
        </p>
      ) : null}

      {recoveryRequired ? <p role="alert" className="text-sm text-fg-muted">{t.recoverConnectionHint}</p> : null}

      {!active ? (
        <div className="space-y-4">
          {stepLabel ? <p className="text-xs font-medium uppercase tracking-wide text-fg-subtle">{stepLabel}</p> : null}
          <div>
            <h2 className="text-base font-semibold text-fg">{t.emptyStateTitle}</h2>
            <p className="mt-1 text-sm leading-relaxed text-fg-muted">{t.emptyStateBody}</p>
          </div>
          <div className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2.5 text-xs text-warning-fg">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>{t.riskBannerBody}</p>
          </div>
          {startDisabled && startDisabledReason ? (
            <p className="text-sm text-warning-fg">{startDisabledReason}</p>
          ) : null}
          <Button
            type="button"
            disabled={starting || startDisabled}
            onClick={onStart}
            className="w-full sm:w-auto"
          >
            {starting ? <Loader2 className="size-4 animate-spin" /> : <Power className="size-4" />}
            {recoveryRequired ? t.recoverConnection : t.start}
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          {st.publicUrl && showPublicUrl ? (
            <div className="rounded-xl bg-surface-panel/80 p-3 shadow-surface">
              <CopyTextRow label={t.publicUrlLabel} text={st.publicUrl} labels={copyLabels} />
              {st.state !== 'connected' && !showProgress ? <p className="mt-2 text-xs text-fg-subtle">{t.publicUrlPendingNotice}</p> : null}
            </div>
          ) : null}

          {showProgress ? <TunnelStartProgressPanel status={st} t={t} /> : null}

          {st.lastError && st.state === 'error' ? (
            <p className="text-sm text-red-600 dark:text-red-400">{st.lastError}</p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            {st.enabled ? (
              <Button type="button" variant="secondary" disabled={stopping} onClick={onStop}>
                {stopping ? <Loader2 className="size-4 animate-spin" /> : null}
                {t.stop}
              </Button>
            ) : (
              <Button type="button" disabled={starting} onClick={onStart}>
                {starting ? <Loader2 className="size-4 animate-spin" /> : <Power className="size-4" />}
                {recoveryRequired ? t.recoverConnection : t.start}
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
