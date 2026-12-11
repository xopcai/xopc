import { Globe, Network, Radio, Server, Shield, Terminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import useSWR from 'swr';

import {
  fetchExposureStatus,
  type P2pLinkStatusResponse,
} from '@/features/remote-access/remote-access-api';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import { fetchTunnelStatus } from '@/features/tunnel/tunnel-api';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

import type { RemoteAccessTabId } from './remote-access-tabs';

type StatusKind = 'active' | 'connecting' | 'error' | 'off';

function statusPillClass(kind: StatusKind): string {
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

function StatusPill({ label, kind }: { label: string; kind: StatusKind }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium', statusPillClass(kind))}>
      <span
        className={cn(
          'size-1.5 rounded-full bg-fg-subtle/50',
          kind === 'active' && 'bg-emerald-500',
          kind === 'connecting' && 'bg-amber-500',
          kind === 'error' && 'bg-danger',
        )}
        aria-hidden
      />
      {label}
    </span>
  );
}

export function RemoteAccessStatusStrip({ onOpenTab }: { onOpenTab: (tab: RemoteAccessTabId) => void }) {
  const language = useLocaleStore((s) => s.language);
  const g = messages(language).remoteAccess.guide;
  const hasToken = Boolean(useGatewayStore((s) => s.conversationId));
  const [liveP2pStatus, setLiveP2pStatus] = useState<P2pLinkStatusResponse | null>(null);

  const { data: exposure, mutate: mutateExposure } = useSWR(
    hasToken ? 'exposure-status' : null,
    fetchExposureStatus,
    { refreshInterval: 30_000 },
  );
  const { data: tunnel } = useSWR(hasToken ? 'tunnel-status' : null, fetchTunnelStatus, {
    refreshInterval: 15_000,
  });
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

  if (!hasToken) return null;

  const p2pState = exposure?.p2pLink?.state ?? liveP2pStatus?.state;
  const p2pActive = p2pState === 'running';
  const p2pConnecting = p2pState === 'starting' || p2pState === 'reconnecting';
  const p2pError = p2pState === 'error';
  const tailscaleActive = exposure?.tailscale.active === true;
  const tunnelState = tunnel?.state;
  const tunnelActive = tunnel?.enabled && tunnelState === 'connected';
  const tunnelError = tunnel?.enabled && tunnelState === 'error';
  const tunnelConnecting =
    tunnel?.enabled &&
    (tunnelState === 'connecting' ||
      tunnelState === 'reconnecting' ||
      Boolean(tunnel?.startProgress) ||
      Boolean(tunnel?.frpcDownload));
  const gatewayConfig = config.data?.payload?.config;
  const reverseProxyActive = Boolean(
    gatewayConfig
    && typeof gatewayConfig === 'object'
    && !Array.isArray(gatewayConfig)
    && (gatewayConfig as { gateway?: { publicUrl?: unknown } }).gateway?.publicUrl,
  );

  const items: Array<{
    tab: RemoteAccessTabId;
    icon: typeof Globe;
    title: string;
    recommended?: boolean;
    kind: StatusKind;
    statusLabel: string;
  }> = [
    {
      tab: 'p2p-link',
      icon: Radio,
      title: g.p2pLinkCardTitle,
      recommended: true,
      kind: p2pActive ? 'active' : p2pConnecting ? 'connecting' : p2pError ? 'error' : 'off',
      statusLabel: p2pActive
        ? g.statusActive
        : p2pConnecting
          ? g.statusConnecting
          : p2pError
            ? g.statusError
            : g.statusOff,
    },
    {
      tab: 'public',
      icon: Network,
      title: g.publicCardTitle,
      kind: tunnelActive ? 'active' : tunnelConnecting ? 'connecting' : tunnelError ? 'error' : 'off',
      statusLabel: tunnelActive
        ? g.statusActive
        : tunnelConnecting
          ? g.statusConnecting
          : tunnelError
            ? g.statusError
            : g.statusOff,
    },
    {
      tab: 'tailscale',
      icon: Globe,
      title: g.tailscaleCardTitle,
      kind: tailscaleActive ? 'active' : 'off',
      statusLabel: tailscaleActive ? g.statusActive : g.statusOff,
    },
    {
      tab: 'reverse-proxy',
      icon: Shield,
      title: g.reverseProxyCardTitle,
      kind: reverseProxyActive ? 'active' : 'off',
      statusLabel: reverseProxyActive ? g.statusActive : g.statusOff,
    },
    {
      tab: 'ssh',
      icon: Terminal,
      title: g.sshCardTitle,
      kind: 'off',
      statusLabel: g.sshCardStatus,
    },
    {
      tab: 'lan',
      icon: Server,
      title: g.lanCardTitle,
      kind: 'off',
      statusLabel: g.lanCardStatus,
    },
  ];

  return (
    <div className="grid gap-1.5 rounded-xl bg-surface-hover/20 p-1.5 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={`${item.tab}-${item.title}`}
            type="button"
            onClick={() => onOpenTab(item.tab)}
            className={cn(
              'flex items-start gap-3 rounded-lg bg-surface-base/45 px-3 py-3 text-left transition-colors',
              'hover:bg-surface-hover/30',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            )}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-hover/60 text-fg-muted">
              <Icon className="size-4" strokeWidth={1.75} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-medium text-fg">{item.title}</span>
                {item.recommended ? (
                  <span className="shrink-0 rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium leading-none text-accent-fg">
                    {g.recommended}
                  </span>
                ) : null}
              </span>
              <StatusPill label={item.statusLabel} kind={item.kind} />
            </span>
          </button>
        );
      })}
    </div>
  );
}
