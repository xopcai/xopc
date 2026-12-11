import { ChevronRight, Loader2, Power, QrCode, Radio, RefreshCw, ShieldCheck, Smartphone, UserX, Wifi } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR, { useSWRConfig } from 'swr';

import { Button } from '@/components/ui/button';
import { CopyTextRow } from '@/components/ui/copy-text-row';
import { Skeleton } from '@/components/ui/skeleton';
import { DEVICE_PAIRING_READINESS_KEY } from '@/features/endpoint-tools/device-access-api';
import {
  fetchP2pLinkStatus,
  revokeP2pLinkPeer,
  startP2pLink,
  stopP2pLink,
  triggerP2pLinkNetworkRefresh,
  type P2pLinkPeerPathKind,
  type P2pLinkStatusResponse,
} from '@/features/remote-access/remote-access-api';
import {
  SettingsFormSection,
  SettingsFormSectionHeader,
} from '@/features/settings/settings-form-section';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

function pathBadgeStyle(kind: P2pLinkPeerPathKind): string {
  switch (kind) {
    case 'direct_lan':
    case 'direct_ipv6':
    case 'direct_ipv4':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    case 'relay':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
    default:
      return 'bg-surface-hover text-fg-muted';
  }
}

function shortEndpointId(id: string): string {
  return id.length > 20 ? `${id.slice(0, 10)}…${id.slice(-8)}` : id;
}

function formatPeerPlatform(platform: string | null | undefined): string | null {
  if (!platform) return null;
  switch (platform.toLowerCase()) {
    case 'ios':
      return 'iOS';
    case 'android':
      return 'Android';
    case 'harmonyos':
    case 'harmony':
      return 'HarmonyOS';
    case 'macos':
      return 'macOS';
    default:
      return platform;
  }
}

export function P2pLinkSection({
  showConnectionGuide = false,
  onPairMobile,
}: {
  showConnectionGuide?: boolean;
  onPairMobile?: () => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const ra = messages(language).remoteAccess;
  const t = ra.p2pLink;
  const copyLabels = useMemo(
    () => ({
      copy: t.copyEndpointId,
      copied: t.copied,
      copyFailed: messages(language).clipboard.copyFailed,
    }),
    [language, t.copyEndpointId, t.copied],
  );
  const hasToken = Boolean(useGatewayStore((s) => s.conversationId));
  const { mutate: mutateGlobal } = useSWRConfig();
  const [busy, setBusy] = useState(false);
  const [probing, setProbing] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data, error: statusError, mutate, isLoading, isValidating } = useSWR(
    hasToken ? 'p2p-link-status' : null,
    fetchP2pLinkStatus,
    { refreshInterval: 10_000 },
  );

  useEffect(() => {
    if (!hasToken) return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<P2pLinkStatusResponse>).detail;
      if (detail && typeof detail.state === 'string') {
        if (detail.state === 'running') {
          setError(null);
        }
        void mutate(detail, { revalidate: false });
      }
    };
    window.addEventListener('p2p-link-status', handler);
    return () => window.removeEventListener('p2p-link-status', handler);
  }, [hasToken, mutate]);

  const running = data?.state === 'running';
  const connecting = data?.state === 'starting' || data?.state === 'reconnecting';
  const binaryAvailable = data?.binaryAvailable !== false;

  const pathLabel = useCallback(
    (kind: P2pLinkPeerPathKind): string => {
      switch (kind) {
        case 'direct_lan':
          return t.pathDirectLan;
        case 'direct_ipv6':
          return t.pathDirectIpv6;
        case 'direct_ipv4':
          return t.pathDirectIpv4;
        case 'relay':
          return t.pathRelay;
        default:
          return t.pathUnknown;
      }
    },
    [t],
  );

  const onToggleStart = useCallback(
    async (autoStart?: boolean) => {
      setBusy(true);
      setError(null);
      try {
        const next = await startP2pLink({
          autoStart: autoStart ?? data?.config.autoStart ?? true,
        });
        await mutate(next, { revalidate: false });
        void mutateGlobal('exposure-status');
        void mutateGlobal(DEVICE_PAIRING_READINESS_KEY);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [data?.config.autoStart, mutate, mutateGlobal],
  );

  const onStop = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await stopP2pLink();
      await mutate(next, { revalidate: false });
      void mutateGlobal('exposure-status');
      void mutateGlobal(DEVICE_PAIRING_READINESS_KEY);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [mutate, mutateGlobal]);

  const onRefreshStatus = useCallback(async () => {
    setError(null);
    try {
      await mutate();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [mutate]);

  const onReprobeNetwork = useCallback(async () => {
    setProbing(true);
    setError(null);
    try {
      await triggerP2pLinkNetworkRefresh();
      await mutate();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  }, [mutate]);

  const onToggleAutoStart = useCallback(async () => {
    if (!data) return;
    setBusy(true);
    setError(null);
    try {
      const next = await startP2pLink({ autoStart: !data.config.autoStart });
      await mutate(next, { revalidate: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [data, mutate]);

  const onRevokePeer = useCallback(async (deviceId: string) => {
    setRevokingDeviceId(deviceId);
    setError(null);
    try {
      const result = await revokeP2pLinkPeer(deviceId);
      setConfirmRevokeId(null);
      await mutate(result.status, { revalidate: false });
      void mutateGlobal('exposure-status');
    } catch (err) {
      setError(err instanceof Error ? err.message : t.revokePeerFailed);
    } finally {
      setRevokingDeviceId(null);
    }
  }, [mutate, mutateGlobal, t.revokePeerFailed]);

  if (!hasToken) return null;

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <SettingsFormSection>
        <SettingsFormSectionHeader
          icon={Radio}
          title={t.title}
          subtitle={t.subtitle}
          titleAccessory={(
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
              {ra.guide.recommended}
            </span>
          )}
          trailing={!isLoading || data ? (
            running || connecting ? (
              <Button variant="secondary" disabled={busy} onClick={() => void onStop()}>
                {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Power className="size-3.5" aria-hidden />}
                {t.disable}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={busy || !binaryAvailable}
                onClick={() => void onToggleStart(true)}
              >
                {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Power className="size-3.5" aria-hidden />}
                {t.enable}
              </Button>
            )
          ) : undefined}
        />

        {isLoading && !data ? (
          <div className="mt-4 flex flex-col gap-3">
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-2/3 rounded-lg" />
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-edge-subtle pt-4">
              <div className="flex flex-wrap items-center gap-2.5 text-sm">
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium',
                    running
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : connecting
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : data?.state === 'error'
                          ? 'bg-danger-soft text-danger-fg'
                          : 'bg-surface-hover text-fg-muted',
                  )}
                >
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      running ? 'bg-emerald-500' : connecting ? 'bg-amber-500 animate-pulse' : data?.state === 'error' ? 'bg-danger' : 'bg-fg-subtle',
                    )}
                    aria-hidden
                  />
                  {running
                    ? t.stateRunning
                    : connecting
                      ? t.stateConnecting
                      : data?.state === 'error'
                        ? t.stateError
                        : t.stateStopped}
                </span>
                <span className="text-xs text-fg-muted">
                  {t.pairedPeersCount.replace('{count}', String(data?.allowedPeerCount ?? 0))}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {running ? (
                  <label className="mr-2 flex cursor-pointer items-center gap-1.5 text-xs text-fg-muted">
                    <input
                      type="checkbox"
                      className="size-3.5 rounded border-edge accent-accent"
                      checked={Boolean(data?.config.autoStart)}
                      disabled={busy}
                      onChange={() => void onToggleAutoStart()}
                    />
                    {t.autoStartLabel}
                  </label>
                ) : null}
                <Button
                  variant="ghost"
                  className="h-8 px-2.5 text-xs"
                  disabled={busy || probing || isValidating}
                  onClick={() => void onRefreshStatus()}
                >
                  <RefreshCw className={cn('size-3.5', isValidating && 'animate-spin')} aria-hidden />
                  {t.refresh}
                </Button>
                {running ? (
                  <Button
                    variant="ghost"
                    className="h-8 px-2.5 text-xs"
                    disabled={busy || probing}
                    onClick={() => void onReprobeNetwork()}
                  >
                    {probing ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Wifi className="size-3.5" aria-hidden />}
                    {t.reprobeNetwork}
                  </Button>
                ) : null}
              </div>
            </div>

            {!binaryAvailable ? (
              <div className="rounded-lg bg-warning-soft px-3.5 py-2.5 text-xs text-warning-fg" role="status">
                {t.binaryMissing}
              </div>
            ) : null}

            {error || statusError || data?.lastError ? (
              <div className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-xs text-danger-fg" role="alert">
                {error ?? data?.lastError ?? (statusError instanceof Error ? statusError.message : t.statusFailed)}
              </div>
            ) : null}

            {running ? (
              <div className="border-t border-edge-subtle pt-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-fg">{t.activePeersTitle}</h3>
                  <span className="text-xs text-fg-subtle">{data?.activePeers.length ?? 0}</span>
                </div>
                {data && data.activePeers.length > 0 ? (
                  <ul className="mt-2.5 flex flex-col gap-2">
                    {data.activePeers.map((peer) => {
                      const platformLabel = formatPeerPlatform(peer.platform);
                      const deviceId = peer.deviceId ?? null;
                      const confirming = deviceId !== null && confirmRevokeId === deviceId;
                      const revoking = deviceId !== null && revokingDeviceId === deviceId;
                      return (
                        <li
                          key={peer.remote_endpoint_id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-hover/35 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-fg">
                                {peer.displayName || t.unknownDevice}
                              </span>
                              {platformLabel ? (
                                <span className="rounded-full bg-surface-hover px-1.5 py-0.5 text-[10px] font-medium text-fg-muted">
                                  {platformLabel}
                                </span>
                              ) : null}
                            </div>
                            <span className="font-mono text-[11px] text-fg-subtle">
                              {shortEndpointId(peer.remote_endpoint_id)}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', pathBadgeStyle(peer.selected_kind))}>
                              {pathLabel(peer.selected_kind)}
                            </span>
                            {peer.rtt_ms !== null ? (
                              <span className="font-mono text-fg-muted">{peer.rtt_ms} ms</span>
                            ) : null}
                            {deviceId ? (
                              confirming ? (
                                <span className="inline-flex items-center gap-1">
                                  <Button
                                    variant="secondary"
                                    className="h-7 px-2 text-xs text-danger"
                                    disabled={revoking}
                                    onClick={() => void onRevokePeer(deviceId)}
                                  >
                                    {revoking ? <Loader2 className="size-3 animate-spin" aria-hidden /> : null}
                                    {t.confirmRevokePeer}
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    className="h-7 px-2 text-xs"
                                    disabled={revoking}
                                    onClick={() => setConfirmRevokeId(null)}
                                  >
                                    {t.cancelRevoke}
                                  </Button>
                                </span>
                              ) : (
                                <Button
                                  variant="ghost"
                                  className="h-7 px-2 text-xs text-fg-muted hover:text-danger"
                                  disabled={revokingDeviceId !== null}
                                  onClick={() => setConfirmRevokeId(deviceId)}
                                >
                                  <UserX className="size-3.5" aria-hidden />
                                  {t.revokePeer}
                                </Button>
                              )
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="mt-1.5 text-xs text-fg-muted">{t.noActivePeers}</p>
                )}
              </div>
            ) : null}

            {running && data?.endpointId ? (
              <details className="group border-t border-edge-subtle pt-3">
                <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-medium text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden />
                    {t.detailsToggle}
                  </span>
                  <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />
                </summary>
                <div className="mt-3 flex flex-col gap-3">
                  <div>
                    <p className="mb-1 text-xs text-fg-subtle">{t.endpointIdLabel}</p>
                    <CopyTextRow text={data.endpointId} labels={copyLabels} />
                  </div>
                  <div className="grid gap-2 text-xs sm:grid-cols-2">
                    <div className="rounded-lg bg-surface-hover/40 px-3 py-2">
                      <p className="text-fg-subtle">{t.relayLabel}</p>
                      <p className="mt-0.5 truncate font-mono text-fg">
                        {data.disableRelays ? t.relaysDisabled : (data.relayUrls[0] ?? 'https://relay.xopc.ai/')}
                      </p>
                    </div>
                    <div className="rounded-lg bg-surface-hover/40 px-3 py-2">
                      <p className="text-fg-subtle">{t.discoveryLabel}</p>
                      <p className="mt-0.5 truncate font-mono text-fg">
                        {data.discoveryUrl ?? '—'}
                      </p>
                    </div>
                  </div>
                  <p className="text-xs text-fg-subtle">{t.e2eeNote}</p>
                </div>
              </details>
            ) : null}
          </div>
        )}
      </SettingsFormSection>

      {showConnectionGuide && running ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-edge bg-surface-panel px-4 py-3">
          <div className="flex items-center gap-2 text-sm text-fg">
            <Smartphone className="size-4 text-accent" aria-hidden />
            <span>{ra.mobilePairingFlow.ready}</span>
          </div>
          {onPairMobile ? (
            <Button variant="primary" onClick={onPairMobile}>
              <QrCode className="size-4" aria-hidden />
              {ra.connection.connectPhone}
            </Button>
          ) : (
            <Button asChild variant="primary">
              <Link to="/settings/devices?startDevicePairing=mobile">
                <QrCode className="size-4" aria-hidden />
                {ra.connection.connectPhone}
              </Link>
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
