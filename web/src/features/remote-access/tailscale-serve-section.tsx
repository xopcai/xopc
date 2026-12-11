import { ExternalLink, Globe, Loader2, Power, RefreshCw } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { CopyTextRow } from '@/components/ui/copy-text-row';
import { Skeleton } from '@/components/ui/skeleton';
import {
  SettingsFormSection,
  SettingsFormSectionHeader,
} from '@/features/settings/settings-form-section';
import { RemoteAccessDocsLink } from '@/features/remote-access/remote-access-docs-link';
import { RemoteAccessConnectionGuide } from '@/features/remote-access/remote-access-connection-guide';
import {
  fetchExposureStatus,
  startTailscaleExposure,
  stopTailscaleExposure,
  TailscaleServeSetupRequiredError,
} from '@/features/remote-access/remote-access-api';
import { messages } from '@/i18n/messages';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';

function TailscaleDownloadLink({ label }: { label: string }) {
  return (
    <a
      href={TAILSCALE_DOWNLOAD_URL}
      target="_blank"
      rel="noreferrer"
      className="font-medium text-accent hover:underline"
    >
      {label}
    </a>
  );
}

export function TailscaleServeSection({ embedded = false, showConnectionGuide = false }: {
  embedded?: boolean;
  showConnectionGuide?: boolean;
}) {
  const language = useLocaleStore((s) => s.language);
  const t = messages(language).remoteAccess.tailscale;
  const copyLabels = useMemo(
    () => ({
      copy: t.copyUrl,
      copied: t.copied,
      copyFailed: messages(language).clipboard.copyFailed,
    }),
    [language, t.copyUrl, t.copied],
  );
  const hasToken = Boolean(useGatewayStore((s) => s.conversationId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setupUrl, setSetupUrl] = useState<string | null>(null);

  const { data, error: statusError, mutate, isLoading, isValidating } = useSWR(
    hasToken ? 'exposure-status' : null,
    fetchExposureStatus,
    { refreshInterval: 30_000 },
  );

  const hostname = data?.tailscale.hostname;
  const active = data?.tailscale.active === true;
  const cliAvailable = data?.tailscale.cliAvailable !== false;
  const connectionState = data?.tailscale.connectionState;
  const ready = Boolean(data) && cliAvailable && (!connectionState || connectionState === 'connected');
  const publicUrl = active && hostname && !statusError ? `https://${hostname}/` : null;
  const statusText = statusError ? t.statusFailed
    : !cliAvailable ? t.cliMissingIntro
    : connectionState === 'needs-login' ? t.statusLogin
    : connectionState === 'stopped' ? t.statusStopped
    : connectionState === 'unavailable' ? t.statusUnavailable
    : active ? t.statusActive : t.statusReady;

  const onRefresh = useCallback(async () => {
    setError(null);
    try {
      await mutate();
    } catch {
      // SWR exposes the failure through statusError with a retry action.
    }
  }, [mutate]);

  const onStart = useCallback(async () => {
    setBusy(true);
    setError(null);
    setSetupUrl(null);
    try {
      const status = await startTailscaleExposure('serve');
      await mutate(status, { revalidate: false });
    } catch (err) {
      if (err instanceof TailscaleServeSetupRequiredError) {
        setSetupUrl(err.setupUrl);
        setError(t.setupRequired);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  }, [mutate, t.setupRequired]);

  const onStop = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const status = await stopTailscaleExposure();
      await mutate(status, { revalidate: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [mutate]);

  if (!hasToken) {
    return null;
  }

  const body = (
    <div className={embedded ? 'space-y-4' : 'mt-4 space-y-3'}>
      {isLoading && !data ? (
        <div className="grid gap-3" aria-busy="true">
          <Skeleton className="h-20 rounded-lg" />
          <Skeleton className="h-20 rounded-lg" />
        </div>
      ) : (
        <>
          <SettingsFormSection>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-fg">{t.statusLabel}</p>
                  <span
                    className={`size-1.5 rounded-full ${active ? 'bg-emerald-500' : 'bg-fg-subtle/50'}`}
                    aria-hidden
                  />
                </div>
                <p className="mt-1 text-sm text-fg-muted" role="status">{statusText}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!active ? (
                  <Button type="button" disabled={busy || !ready || Boolean(statusError)} onClick={() => void onStart()}>
                    {busy ? <Loader2 className="mr-1 size-4 animate-spin" /> : <Power className="mr-1 size-4" />}
                    {t.enableServe}
                  </Button>
                ) : (
                  <Button type="button" variant="secondary" disabled={busy} onClick={() => void onStop()}>
                    {busy ? <Loader2 className="mr-1 size-4 animate-spin" /> : null}
                    {t.disableServe}
                  </Button>
                )}
                <Button type="button" variant="ghost" disabled={busy || isValidating} onClick={() => void onRefresh()}>
                  <RefreshCw className={`mr-1 size-4 ${isValidating ? 'animate-spin' : ''}`} />
                  {isValidating ? t.checking : t.checkAgain}
                </Button>
              </div>
            </div>
            {active ? <p className="mt-2 text-xs text-fg-subtle">{t.sessionHint}</p> : null}
            {!cliAvailable ? (
              <div className="mt-3 space-y-1.5 border-t border-edge-subtle pt-3 text-xs text-fg-muted">
                <p>{t.alreadyInstalled}</p>
                <p><TailscaleDownloadLink label={t.cliMissingDownloadLink} />{t.cliMissingSuffix}</p>
              </div>
            ) : null}
            {connectionState && connectionState !== 'connected' && connectionState !== 'missing' ? (
              <div className="mt-3 space-y-2 border-t border-edge-subtle pt-3 text-xs text-fg-muted">
                <p>{data?.tailscale.platform === 'linux' ? t.connectLinux : t.connectDesktop}</p>
                {data?.tailscale.platform === 'linux' ? (
                  <CopyTextRow text="sudo tailscale up" labels={{ ...copyLabels, copy: t.copyCommand }} />
                ) : null}
              </div>
            ) : null}
            {error ? <p className="mt-2 text-xs text-fg-muted">{t.serveRecovery}</p> : null}
            {publicUrl && !showConnectionGuide ? (
              <div className="mt-3 border-t border-edge-subtle pt-3">
                <CopyTextRow text={publicUrl} labels={copyLabels} />
                <a href={publicUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-sm text-accent hover:underline">
                  {t.openUrl}<ExternalLink className="size-3" />
                </a>
                <p className="mt-1.5 text-xs text-fg-subtle">{t.clientSetup}</p>
              </div>
            ) : null}
            {error ? <p className="mt-2 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg" role="alert">{error}</p> : null}
            {setupUrl ? (
              <a href={setupUrl} target="_blank" rel="noreferrer" className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
                {t.openSetup}<ExternalLink className="size-3" aria-hidden />
              </a>
            ) : null}
          </SettingsFormSection>
          {showConnectionGuide && publicUrl && !busy ? (
            <RemoteAccessConnectionGuide method="tailscale" addresses={[{ url: publicUrl }]} />
          ) : null}
          {!showConnectionGuide ? <RemoteAccessDocsLink language={language} label={t.docsLink} section="tailscale-serve" /> : null}
        </>
      )}
    </div>
  );

  if (embedded) {
    return body;
  }

  return (
    <SettingsFormSection>
      <SettingsFormSectionHeader icon={Globe} title={t.title} subtitle={t.subtitle} />
      {body}
    </SettingsFormSection>
  );
}
