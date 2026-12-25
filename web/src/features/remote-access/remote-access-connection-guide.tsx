import { ArrowRight, ExternalLink, Laptop, QrCode, Smartphone } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { CopyTextRow } from '@/components/ui/copy-text-row';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DEVICE_PAIRING_READINESS_KEY,
  fetchDevicePairingReadiness,
} from '@/features/endpoint-tools/device-access-api';
import { SettingsFormSection, SettingsFormSectionHeader } from '@/features/settings/settings-form-section';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

export type RemoteAccessAddress = { url: string; label?: string };
type ConnectionMethod = 'tailscale' | 'public' | 'reverse-proxy' | 'lan' | 'ssh';

function parseConnectionAddress(address: string): URL | null {
  try {
    const url = new URL(address);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    return url;
  } catch {
    return null;
  }
}

function DevicePairingLinks({ origin }: { origin: string }) {
  const language = useLocaleStore((state) => state.language);
  const t = messages(language).remoteAccess.connection;
  const { data, error, mutate } = useSWR(DEVICE_PAIRING_READINESS_KEY, fetchDevicePairingReadiness, {
    refreshInterval: (readiness) => readiness?.routes.some((route) => route.url === origin) ? 0 : 3_000,
  });

  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-sm text-fg-muted" role="status">{t.readinessFailed}</p>
        <Button variant="ghost" onClick={() => void mutate().catch(() => {})}>{t.retry}</Button>
      </div>
    );
  }
  if (!data) {
    return <div role="status" aria-label={t.checking}><Skeleton className="h-9 w-36 rounded-lg" /></div>;
  }
  if (!data.ready || !data.routes.some((route) => route.url === origin)) {
    return <p className="text-sm text-fg-muted" role="status">{t.waiting}</p>;
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Button asChild variant="primary">
        <Link to="/settings/devices?startDevicePairing=mobile">
          {t.connectPhone}<ArrowRight className="size-4" aria-hidden />
        </Link>
      </Button>
      <Button asChild variant="ghost">
        <Link to="/settings/devices?startDevicePairing=browser">{t.connectExtension}</Link>
      </Button>
    </div>
  );
}

function LanBrowserQr({ url }: { url: string }) {
  const language = useLocaleStore((state) => state.language);
  const t = messages(language).remoteAccess.lan;
  const id = useId();
  const [open, setOpen] = useState(false);
  const { data, error } = useSWR(open ? ['lan-browser-qr', url] : null, async ([, address]) => {
    const { encodeMobilePairQr } = await import('@/features/remote-access/mobile-pair-qr');
    return encodeMobilePairQr(address);
  }, { revalidateOnFocus: false });

  return (
    <div>
      <Button variant="secondary" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <QrCode className="size-4" aria-hidden />{open ? t.hideQr : t.showQr}
      </Button>
      <div id={id} hidden={!open}>
        {open ? (
          <div className="mt-3 flex flex-wrap items-center gap-4">
            {data ? <img src={data} alt={t.qrAlt} width={160} height={160} className="size-40 max-w-full rounded-lg bg-white" />
              : !error ? <div role="status" aria-label={t.qrLoading}><Skeleton className="size-40 rounded-lg" /></div> : null}
            <p className="max-w-xs text-sm text-fg-muted" role={error ? 'status' : undefined}>{error ? t.qrFailed : t.qrHint}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function RemoteAccessConnectionGuide({ method, addresses, addressPicker, browserAccess }: {
  method: ConnectionMethod;
  addresses: RemoteAccessAddress[];
  addressPicker?: ReactNode;
  browserAccess?: ReactNode;
}) {
  const language = useLocaleStore((state) => state.language);
  const m = messages(language);
  const t = m.remoteAccess.connection;
  const endpoints = addresses.flatMap(({ url, label }) => {
    const parsed = parseConnectionAddress(url);
    return parsed ? [{ url, label, parsed }] : [];
  });
  if (endpoints.length === 0) return null;
  const secureOrigin = endpoints.find(({ parsed }) => parsed.protocol === 'https:')?.parsed.origin;

  return (
    <SettingsFormSection className="min-w-0">
      <SettingsFormSectionHeader icon={Laptop} title={t.title} subtitle={t.prepare[method]} />
      <div className="space-y-3">
        {addressPicker}
        {endpoints.map(({ url, label }) => (
          <div key={url} className="grid min-w-0 gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <CopyTextRow
              label={label ?? t.address}
              text={url}
              labels={{ copy: t.copy, copied: t.copied, copyFailed: m.clipboard.copyFailed }}
            />
            {method !== 'ssh' ? (
              <a href={url} target="_blank" rel="noreferrer" className="touch-target inline-flex w-fit items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-accent-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                {t.openBrowser}<ExternalLink className="size-3.5" aria-hidden />
              </a>
            ) : null}
          </div>
        ))}
        {browserAccess ?? <p className="text-xs text-fg-subtle">{t.browserSignIn}</p>}
        {method === 'lan' ? <LanBrowserQr url={endpoints[0].parsed.href} /> : null}
      </div>
      <div className="mt-4 space-y-2 border-t border-edge-subtle pt-4">
        <div className="flex items-center gap-2 text-sm font-medium text-fg">
          <Smartphone className="size-4 text-fg-muted" aria-hidden />
          {method === 'lan' ? m.remoteAccess.lan.pairTitle : t.pairTitle}
        </div>
        <p className="text-sm text-fg-muted">{secureOrigin ? t.pairHint : method === 'lan' ? m.remoteAccess.lan.pairHint : t.httpsRequired}</p>
        {secureOrigin ? <DevicePairingLinks key={secureOrigin} origin={secureOrigin} /> : (
          <Link
            to={method === 'lan' ? '/settings/devices?startDevicePairing=mobile' : '/settings/remote-access?tab=p2p-link'}
            className="touch-target inline-flex items-center gap-1.5 text-sm font-medium text-accent-fg hover:underline"
          >
            {method === 'lan' ? m.remoteAccess.lan.connectApp : t.configureHttps}<ArrowRight className="size-4" aria-hidden />
          </Link>
        )}
      </div>
    </SettingsFormSection>
  );
}
