import * as Dialog from '@radix-ui/react-dialog';
import { ArrowUpRight, CheckCircle2, ExternalLink, Globe, Laptop, Smartphone, X } from 'lucide-react';
import { useEffect } from 'react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import type { DevicePairingTargetKind } from '@xopcai/gateway-contract';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { encodeMobilePairQr } from '@/features/remote-access/mobile-pair-qr';
import { openExternalHttpLink } from '@/lib/app-link';
import { cn } from '@/lib/cn';
import { SETTINGS_SHELL_CONTENT_Z, SETTINGS_SHELL_OVERLAY_Z } from '@/lib/settings-shell-dialog-layer';
import { useAsyncResource } from '@/lib/use-async-resource';
import { capabilityPath } from '@/navigation/product-navigation';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { fetchManagedDevices, managedDevicesKey, type ManagedDevice } from './management-api';

const DIALOG_CLASS =
  'xopc-dialog-content fixed left-1/2 top-1/2 flex h-[min(600px,calc(100dvh-48px))] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay';

function isDeviceOnline(device: ManagedDevice): boolean {
  return device.endpoints.some((endpoint) => endpoint.lifecycle !== 'offline');
}

function CloudManageBridgeButton({
  zh,
  onAfterNavigate,
}: {
  zh: boolean;
  onAfterNavigate: () => void;
}) {
  const navigate = useNavigate();
  return (
    <Button
      type="button"
      variant="secondary"
      className="h-8 shrink-0 gap-1 px-3 text-xs"
      onClick={() => {
        onAfterNavigate();
        navigate(capabilityPath('devices'));
      }}
    >
      <span>{zh ? '前往设备与桥接' : 'Manage bridge'}</span>
      <ArrowUpRight className="size-3.5" aria-hidden="true" />
    </Button>
  );
}

/**
 * Cloud-mode replacement for the self-hosted DevicePairingWizard.
 * Explains account-based sign-in for XOPC Mobile (no P2P/FRP/QR pairing)
 * and links to Cloud Companion for desktop project & Chrome bridging.
 */
export function CloudDeviceConnectDialog({
  open,
  onOpenChange,
  initialFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialFocus?: DevicePairingTargetKind;
}) {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const inRouter = useInRouterContext();
  const cloudBootstrap = useGatewayStore((s) => s.cloudBootstrap);
  const accountLabel = cloudBootstrap?.user.email || cloudBootstrap?.user.name || '';
  const mobileDownloadUrl = zh ? 'https://xopc.ai/zh#download' : 'https://xopc.ai/en#download';

  const qr = useAsyncResource(() => encodeMobilePairQr(mobileDownloadUrl), [mobileDownloadUrl], {
    enabled: open,
    initial: null as string | null,
    errorData: null,
  });

  const managedDevices = useSWR(
    open ? managedDevicesKey() : null,
    fetchManagedDevices,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const { mutate: refreshDevices } = managedDevices;

  useEffect(() => {
    if (!open) return;
    const refresh = () => { void refreshDevices(); };
    window.addEventListener('endpoint-registry-changed', refresh);
    window.addEventListener('gateway-realtime-connected', refresh);
    return () => {
      window.removeEventListener('endpoint-registry-changed', refresh);
      window.removeEventListener('gateway-realtime-connected', refresh);
    };
  }, [open, refreshDevices]);

  const mobileDevices = (managedDevices.data ?? []).filter(
    (device) => device.kind === 'mobile' && !device.principal?.revokedAt && !device.access?.revokedAt,
  );
  const onlineMobileCount = mobileDevices.filter(isDeviceOnline).length;

  const title = initialFocus === 'mobile'
    ? (zh ? '在手机上连接 XOPC Cloud' : 'Use XOPC Cloud on your phone')
    : (zh ? '连接手机或其他设备' : 'Connect phone or other devices');

  const description = zh
    ? '在 XOPC Cloud 下，手机与电脑只需登录同一账号即可自动连接，无需配置局域网直连、内网穿透或扫码配对。'
    : 'With XOPC Cloud, sign in with the same account on your phone or computer — no LAN setup, tunnel, or QR pairing needed.';

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {open ? (
        <Dialog.Portal>
          <Dialog.Overlay className={cn('xopc-dialog-overlay fixed inset-0 bg-scrim', SETTINGS_SHELL_OVERLAY_Z)} />
          <Dialog.Content className={cn(DIALOG_CLASS, SETTINGS_SHELL_CONTENT_Z)}>
            <header className="flex shrink-0 items-center justify-between border-b border-edge-subtle px-6 py-3">
              <span className="text-lg font-semibold tracking-tight text-fg">xopc</span>
              <button
                type="button"
                className="flex size-10 cursor-pointer items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                aria-label={zh ? '关闭' : 'Close'}
                onClick={() => onOpenChange(false)}
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </header>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-6 sm:px-8">
              <div>
                <Dialog.Title className="text-xl font-semibold tracking-tight text-fg">{title}</Dialog.Title>
                <Dialog.Description className="mt-2 text-sm leading-6 text-fg-muted">
                  {description}
                </Dialog.Description>
              </div>

              <section
                aria-label={zh ? '手机端连接' : 'Mobile app'}
                className="rounded-xl border border-edge bg-surface-panel p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg">
                      <Smartphone className="size-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-fg">
                          {zh ? 'xopc 手机端（iOS / Android / HarmonyOS）' : 'xopc Mobile (iOS / Android / HarmonyOS)'}
                        </h3>
                        {onlineMobileCount > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-medium text-success-fg">
                            <CheckCircle2 className="size-3" aria-hidden="true" />
                            {zh ? `${onlineMobileCount} 台在线` : `${onlineMobileCount} online`}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-xs leading-5 text-fg-muted">
                        {zh
                          ? '安装 App 后选择「XOPC Cloud」并使用当前账号登录，即可同步对话并在聊天中调用手机相册、文件与日程。'
                          : 'Install the app, choose XOPC Cloud, and sign in with your account to sync chats and use mobile photos, files, and calendar.'}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex flex-col gap-4 border-t border-edge-subtle pt-4 sm:flex-row sm:items-center">
                  <div className="flex shrink-0 justify-center">
                    <div className="rounded-xl border border-edge-subtle bg-white p-2 shadow-surface">
                      {qr.data ? (
                        <img
                          src={qr.data}
                          alt={zh ? 'xopc 手机端下载二维码' : 'xopc mobile app download QR code'}
                          width={128}
                          height={128}
                          className="size-32 rounded-md bg-white"
                        />
                      ) : qr.error ? (
                        <div className="grid size-32 place-items-center p-2 text-center text-[11px] text-warning-fg">
                          {zh ? '二维码生成失败，请点右侧按钮下载' : 'Use the download button instead'}
                        </div>
                      ) : (
                        <Skeleton className="size-32 rounded-md" />
                      )}
                    </div>
                  </div>

                  <div className="min-w-0 flex-1 space-y-2.5">
                    <ol className="space-y-1.5 text-xs leading-5 text-fg-muted">
                      <li>
                        <span className="mr-1.5 font-medium text-fg">1.</span>
                        {zh ? '用手机扫码或打开下载页安装 xopc App' : 'Scan the QR code or open the download page to install xopc'}
                      </li>
                      <li>
                        <span className="mr-1.5 font-medium text-fg">2.</span>
                        {accountLabel
                          ? (zh
                              ? <>在 App 中选择 <strong className="font-medium text-fg">XOPC Cloud</strong>，使用账号 <strong className="font-medium text-fg">{accountLabel}</strong> 登录</>
                              : <>Choose <strong className="font-medium text-fg">XOPC Cloud</strong> and sign in as <strong className="font-medium text-fg">{accountLabel}</strong></>)
                          : (zh
                              ? <>在 App 中选择 <strong className="font-medium text-fg">XOPC Cloud</strong>，使用同一账号登录即可自动上线</>
                              : <>Choose <strong className="font-medium text-fg">XOPC Cloud</strong> and sign in with the same account</>)}
                      </li>
                    </ol>
                    <Button
                      type="button"
                      variant="secondary"
                      className="h-8 gap-1.5 px-3 text-xs"
                      onClick={() => void openExternalHttpLink(mobileDownloadUrl)}
                    >
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                      {zh ? '打开移动端下载页' : 'Open mobile download page'}
                    </Button>
                  </div>
                </div>

                {mobileDevices.length > 0 ? (
                  <div className="mt-3.5 flex flex-wrap gap-1.5 border-t border-edge-subtle pt-3">
                    {mobileDevices.map((device) => {
                      const online = isDeviceOnline(device);
                      return (
                        <span
                          key={device.id}
                          className="inline-flex items-center gap-1.5 rounded-full border border-edge bg-surface-grouped px-2.5 py-1 text-[11px] text-fg"
                        >
                          <span
                            className={cn('size-1.5 rounded-full', online ? 'bg-success-fg' : 'bg-fg-subtle')}
                            aria-hidden="true"
                          />
                          <span className="max-w-36 truncate font-medium">{device.displayName}</span>
                          <span className="text-fg-muted">{online ? (zh ? '在线' : 'Online') : (zh ? '离线' : 'Offline')}</span>
                        </span>
                      );
                    })}
                  </div>
                ) : null}
              </section>

              <section
                aria-label={zh ? '电脑端与 Chrome 桥接' : 'Desktop & Chrome bridge'}
                className="rounded-xl border border-edge bg-surface-panel p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-grouped text-fg-muted">
                      {initialFocus === 'browser'
                        ? <Globe className="size-4" aria-hidden="true" />
                        : <Laptop className="size-4" aria-hidden="true" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-semibold text-fg">
                        {zh ? '电脑伴侣与 Chrome 浏览器桥接' : 'Desktop Companion & Chrome bridge'}
                      </h3>
                      <p className="mt-1 text-xs leading-5 text-fg-muted">
                        {zh
                          ? '在电脑端登录同一账号即可自动桥接授权项目文件夹与本机 Chrome；也可在「设备」页生成 5 分钟一次性 Chrome 配对码。'
                          : 'Sign in with XOPC Desktop to bridge authorized local folders and Chrome, or generate a 5-minute Chrome pairing code on the Devices page.'}
                      </p>
                    </div>
                  </div>
                  {inRouter ? (
                    <CloudManageBridgeButton zh={zh} onAfterNavigate={() => onOpenChange(false)} />
                  ) : null}
                </div>
              </section>
            </div>

            <footer className="shrink-0 border-t border-edge-subtle px-6 py-4 sm:px-8">
              <Button type="button" variant="primary" className="w-full" onClick={() => onOpenChange(false)}>
                {zh ? '知道了' : 'Done'}
              </Button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      ) : null}
    </Dialog.Root>
  );
}
