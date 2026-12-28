import { CheckCircle2, ChevronRight, Globe, Network, QrCode, Radio, Server, Shield, Terminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import {
  fetchExposureStatus,
  type P2pLinkStatusResponse,
} from '@/features/remote-access/remote-access-api';
import { fetchTunnelStatus } from '@/features/remote-access/tunnel-api';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useShowAdvancedSettings } from '@/stores/ui-preferences-store';

import type { RemoteAccessTabId } from './remote-access-tabs';

type StatusKind = 'active' | 'connecting' | 'error' | 'off';

function statusDotClass(kind: StatusKind): string {
  switch (kind) {
    case 'active':
      return 'bg-emerald-500';
    case 'connecting':
      return 'bg-amber-500 animate-pulse';
    case 'error':
      return 'bg-danger';
    default:
      return 'bg-fg-subtle/45';
  }
}

function statusTextClass(kind: StatusKind): string {
  switch (kind) {
    case 'active':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'connecting':
      return 'text-amber-700 dark:text-amber-400';
    case 'error':
      return 'text-danger';
    default:
      return 'text-fg-muted';
  }
}

function ChannelTile({
  icon: Icon,
  title,
  meta,
  statusLabel,
  statusKind,
  monoMeta = false,
  onClick,
}: {
  icon: typeof Radio;
  title: string;
  meta: string;
  statusLabel: string;
  statusKind: StatusKind;
  monoMeta?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'group flex w-full cursor-pointer items-center gap-3 rounded-xl border border-edge bg-surface-base/60 px-3.5 py-3 text-left transition-colors',
        'hover:border-edge-strong hover:bg-surface-hover/35',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
      )}
    >
      <span
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-lg',
          statusKind === 'active'
            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
            : 'bg-surface-hover text-fg-muted',
        )}
      >
        <Icon className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-semibold text-fg">{title}</span>
          <span className={cn('inline-flex shrink-0 items-center gap-1.5 text-xs font-medium', statusTextClass(statusKind))}>
            <span className={cn('size-1.5 rounded-full', statusDotClass(statusKind))} aria-hidden />
            {statusLabel}
          </span>
        </span>
        <span className={cn('mt-0.5 block truncate text-xs text-fg-muted', monoMeta && 'font-mono')}>
          {meta}
        </span>
      </span>
      <ChevronRight
        className="size-4 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-fg-muted"
        aria-hidden
      />
    </button>
  );
}

function MethodChip({
  icon: Icon,
  label,
  active,
  onClick,
}: {
  icon: typeof Globe;
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex cursor-pointer items-center gap-2 rounded-lg border border-edge bg-surface-base/50 px-3 py-2 text-xs font-medium text-fg transition-colors',
        'hover:border-edge-strong hover:bg-surface-hover/40',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
      )}
    >
      <Icon className="size-3.5 text-fg-muted" aria-hidden />
      <span>{label}</span>
      {active ? <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden /> : null}
    </button>
  );
}

export function RemoteAccessGuideTab({
  onOpenTab,
  onStartDualChannelPairing,
  onStartQuickPairing,
}: {
  onOpenTab: (tab: RemoteAccessTabId) => void;
  onStartDualChannelPairing?: () => void;
  onStartQuickPairing?: () => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const ra = messages(language).remoteAccess;
  const g = ra.guide;
  const qc = ra.quickConnect;
  const hasToken = Boolean(useGatewayStore((s) => s.conversationId));
  const showAdvanced = useShowAdvancedSettings();
  const [liveP2pStatus, setLiveP2pStatus] = useState<P2pLinkStatusResponse | null>(null);

  const { data: exposure, isLoading: loadingExposure, mutate: mutateExposure } = useSWR(
    hasToken ? 'exposure-status' : null,
    fetchExposureStatus,
    { refreshInterval: 30_000 },
  );
  const { data: tunnel, isLoading: loadingTunnel } = useSWR(
    hasToken ? 'tunnel-status' : null,
    fetchTunnelStatus,
    { refreshInterval: 15_000 },
  );
  const config = useGatewayConfigSwr(hasToken);

  useEffect(() => {
    if (!hasToken) return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<P2pLinkStatusResponse>).detail;
      if (!detail || typeof detail.state !== 'string') return;
      setLiveP2pStatus(detail);
      void mutateExposure(
        (prev) => (prev ? { ...prev, p2pLink: detail } : prev),
        { revalidate: false },
      );
    };
    window.addEventListener('p2p-link-status', handler);
    return () => window.removeEventListener('p2p-link-status', handler);
  }, [hasToken, mutateExposure]);

  if (!hasToken) {
    return <p className="text-sm text-fg-muted">{g.needToken}</p>;
  }

  const loadingInitial = (loadingExposure && !exposure) || (loadingTunnel && !tunnel);
  const p2pStatus = exposure?.p2pLink ?? liveP2pStatus;
  const p2pState = p2pStatus?.state;
  const p2pActive = p2pState === 'running';
  const p2pConnecting = p2pState === 'starting' || p2pState === 'reconnecting';
  const p2pError = p2pState === 'error';
  const p2pKind: StatusKind = p2pActive ? 'active' : p2pConnecting ? 'connecting' : p2pError ? 'error' : 'off';
  const p2pLabel = p2pActive ? g.statusActive : p2pConnecting ? g.statusConnecting : p2pError ? g.statusError : g.statusOff;
  const p2pMeta = p2pActive && (p2pStatus?.allowedPeerCount ?? 0) > 0
    ? `${qc.directRole} · ${ra.p2pLink.pairedPeersCount.replace('{count}', String(p2pStatus?.allowedPeerCount ?? 0))}`
    : qc.directRole;

  const tunnelState = tunnel?.state;
  const tunnelActive = Boolean(tunnel?.enabled && tunnelState === 'connected');
  const tunnelError = Boolean(tunnel?.enabled && tunnelState === 'error');
  const tunnelConnecting = Boolean(
    tunnel?.enabled && (
      tunnelState === 'connecting'
      || tunnelState === 'reconnecting'
      || Boolean(tunnel?.startProgress)
      || Boolean(tunnel?.frpcDownload)
    ),
  );
  const tunnelKind: StatusKind = tunnelActive ? 'active' : tunnelConnecting ? 'connecting' : tunnelError ? 'error' : 'off';
  const tunnelLabel = tunnelActive ? g.statusActive : tunnelConnecting ? g.statusConnecting : tunnelError ? g.statusError : g.statusOff;
  const tunnelMeta = tunnelActive && tunnel?.publicUrl ? tunnel.publicUrl : qc.tunnelRole;

  const tailscaleActive = exposure?.tailscale.active === true;
  const gatewayConfig = config.data?.payload?.config;
  const reverseProxyActive = Boolean(
    gatewayConfig
    && typeof gatewayConfig === 'object'
    && !Array.isArray(gatewayConfig)
    && (gatewayConfig as { gateway?: { publicUrl?: unknown } }).gateway?.publicUrl,
  );

  const bothReady = p2pActive && tunnelActive;
  const eitherReady = p2pActive || tunnelActive;
  const conflicts = exposure?.conflicts ?? [];

  const summaryStatus = bothReady
    ? qc.bothReadyStatus
    : eitherReady
      ? qc.partialReadyStatus
      : qc.noneReadyStatus;

  const primaryCtaLabel = bothReady
    ? qc.ctaPairDual
    : eitherReady
      ? qc.ctaUpgradeAndPair
      : qc.ctaEnableAndPair;

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <section className="rounded-2xl border border-edge bg-surface-panel p-5 shadow-surface">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-fg">{qc.title}</h2>
              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
                {qc.badge}
              </span>
            </div>
            <p className="mt-1 text-sm text-fg-muted">{qc.subtitle}</p>
          </div>
        </div>

        {loadingInitial ? (
          <div className="mt-4 grid gap-2.5 sm:grid-cols-2" aria-busy="true">
            <Skeleton className="h-[62px] rounded-xl" />
            <Skeleton className="h-[62px] rounded-xl" />
          </div>
        ) : (
          <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
            <ChannelTile
              icon={Radio}
              title={qc.directTitle}
              meta={p2pMeta}
              statusLabel={p2pLabel}
              statusKind={p2pKind}
              onClick={() => onOpenTab('p2p-link')}
            />
            <ChannelTile
              icon={Network}
              title={qc.tunnelTitle}
              meta={tunnelMeta}
              monoMeta={Boolean(tunnelActive && tunnel?.publicUrl)}
              statusLabel={tunnelLabel}
              statusKind={tunnelKind}
              onClick={() => onOpenTab('public')}
            />
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-edge-subtle pt-4">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-muted">
            <CheckCircle2
              className={cn('size-3.5 shrink-0', bothReady ? 'text-emerald-600 dark:text-emerald-400' : 'text-fg-subtle')}
              aria-hidden
            />
            {summaryStatus}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {eitherReady && !bothReady && onStartQuickPairing ? (
              <Button variant="secondary" onClick={onStartQuickPairing}>
                {qc.ctaQuickScanNow}
              </Button>
            ) : null}
            <Button
              variant="primary"
              onClick={onStartDualChannelPairing ?? (() => onOpenTab('p2p-link'))}
            >
              <QrCode className="size-4" aria-hidden />
              {primaryCtaLabel}
            </Button>
          </div>
        </div>
      </section>

      {conflicts.length > 0 ? (
        <div className="rounded-xl bg-warning-soft px-4 py-3 text-sm text-warning-fg" role="alert">
          <p className="font-medium">{g.conflictsTitle}</p>
          <ul className="mt-1.5 list-inside list-disc text-xs opacity-90">
            {conflicts.map((c) => (
              <li key={c.code}>{c.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 text-xs font-medium text-fg-subtle">{qc.otherMethodsTitle}</span>
        <MethodChip
          icon={Globe}
          label={ra.tabs.tailscale}
          active={tailscaleActive}
          onClick={() => onOpenTab('tailscale')}
        />
        <MethodChip
          icon={Server}
          label={ra.tabs.lan}
          onClick={() => onOpenTab('lan')}
        />
        {showAdvanced || reverseProxyActive ? (
          <MethodChip
            icon={Shield}
            label={ra.tabs['reverse-proxy']}
            active={reverseProxyActive}
            onClick={() => onOpenTab('reverse-proxy')}
          />
        ) : null}
        {showAdvanced ? (
          <MethodChip
            icon={Terminal}
            label={ra.tabs.ssh}
            onClick={() => onOpenTab('ssh')}
          />
        ) : null}
      </div>
    </div>
  );
}
