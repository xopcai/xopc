import { CheckCircle2, QrCode, Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { CloudDeviceConnectDialog } from './cloud-device-connect-dialog';
import { fetchManagedDevices, managedDevicesKey, type ManagedDevice } from './management-api';

function isOnline(device: ManagedDevice): boolean {
  return device.endpoints.some((endpoint) => endpoint.lifecycle !== 'offline');
}

/**
 * Cloud-mode mobile devices card displayed on `/capabilities/devices`.
 * Replaces the self-hosted QR pairing card with XOPC Cloud account sign-in guidance
 * and lists mobile endpoints signed into this Cloud Cell.
 */
export function CloudMobileDevicesCard({ zh, className }: { zh: boolean; className?: string }) {
  const [connectOpen, setConnectOpen] = useState(false);
  const cloudBootstrap = useGatewayStore((s) => s.cloudBootstrap);
  const accountLabel = cloudBootstrap?.user.email || cloudBootstrap?.user.name || '';
  const devices = useSWR(managedDevicesKey(), fetchManagedDevices, {
    refreshInterval: 15_000,
    revalidateOnFocus: true,
    shouldRetryOnError: false,
  });
  const { mutate: refreshDevices } = devices;

  useEffect(() => {
    const refresh = () => { void refreshDevices(); };
    window.addEventListener('endpoint-registry-changed', refresh);
    window.addEventListener('gateway-realtime-connected', refresh);
    return () => {
      window.removeEventListener('endpoint-registry-changed', refresh);
      window.removeEventListener('gateway-realtime-connected', refresh);
    };
  }, [refreshDevices]);

  const mobileDevices = (devices.data ?? []).filter(
    (device) => device.kind === 'mobile' && !device.principal?.revokedAt && !device.access?.revokedAt,
  );
  const onlineCount = mobileDevices.filter(isOnline).length;

  return (
    <section
      aria-label={zh ? 'xopc 手机端' : 'xopc Mobile'}
      className={cn('space-y-3.5 rounded-xl border border-edge bg-surface-inset/50 p-4', className)}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg">
            <Smartphone className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-medium text-fg">
                {zh ? 'xopc 手机端（iOS / Android / HarmonyOS）' : 'xopc Mobile (iOS / Android / HarmonyOS)'}
              </h3>
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border border-edge bg-surface-panel px-2 py-0.5 text-[11px]',
                  onlineCount > 0 ? 'text-success-fg' : 'text-fg-muted',
                )}
              >
                {onlineCount > 0 ? <CheckCircle2 className="size-3" aria-hidden="true" /> : null}
                {onlineCount > 0
                  ? (zh ? `${onlineCount} 台在线` : `${onlineCount} online`)
                  : mobileDevices.length > 0
                    ? (zh ? `${mobileDevices.length} 台已登录（离线）` : `${mobileDevices.length} signed in (offline)`)
                    : (zh ? '未检测到手机端' : 'No phone connected')}
              </span>
            </div>
            <p className="mt-1 text-xs leading-5 text-fg-muted">
              {accountLabel
                ? (zh
                    ? `在手机端下载 xopc 并使用当前账号（${accountLabel}）直接登录 XOPC Cloud，即可同步对话并在聊天中调用手机能力，无需扫码配对。`
                    : `Install xopc on your phone and sign in to XOPC Cloud as ${accountLabel} to sync chats and use mobile capabilities — no QR pairing needed.`)
                : (zh
                    ? '在手机端下载 xopc 并使用同一 XOPC Cloud 账号登录，即可同步对话并在聊天中调用手机能力，无需扫码配对。'
                    : 'Install xopc on your phone and sign in with the same XOPC Cloud account to sync chats and use mobile capabilities — no QR pairing needed.')}
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="tonal"
          className="h-8 shrink-0 gap-1.5 px-3 text-xs"
          onClick={() => setConnectOpen(true)}
        >
          <QrCode className="size-3.5" aria-hidden="true" />
          {zh ? '下载与登录指引' : 'Download & sign in'}
        </Button>
      </div>

      {mobileDevices.length > 0 ? (
        <div className="grid gap-2 border-t border-edge/70 pt-3 sm:grid-cols-2 lg:grid-cols-3">
          {mobileDevices.map((device) => {
            const online = isOnline(device);
            return (
              <div
                key={device.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-edge/80 bg-surface-panel px-3 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Smartphone className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                  <span className="truncate font-medium text-fg">{device.displayName}</span>
                </div>
                <span className={cn('shrink-0 text-[11px]', online ? 'text-success-fg' : 'text-fg-subtle')}>
                  {online ? (zh ? '在线' : 'Online') : (zh ? '离线' : 'Offline')}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}

      <CloudDeviceConnectDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        initialFocus="mobile"
      />
    </section>
  );
}
