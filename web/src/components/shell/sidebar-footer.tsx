import * as Popover from '@radix-ui/react-popover';
import { Settings, Smartphone, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';
import type { DevicePairingTargetKind } from '@xopcai/gateway-contract';

import { AboutDialog } from '@/components/shell/about-dialog';
import { Loopi } from '@/components/brand/loopi';
import { SidebarAppMenu } from '@/components/shell/sidebar-app-menu';
import { SidebarCloudCompanion } from '@/components/shell/sidebar-cloud-companion';
import {
  DEVICE_PAIRING_READINESS_KEY,
  fetchDevicePairingReadiness,
} from '@/features/endpoint-tools/device-access-api';
import { openSupportReport } from '@/features/support/support-report-events';
import { messages } from '@/i18n/messages';
import { formatCloudCredits } from '@/lib/cloud-mode';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

const DevicePairingWizard = lazy(() => import('@/features/endpoint-tools/device-pairing-wizard').then(m => ({ default: m.DevicePairingWizard })));
const MOBILE_PROMO_DISMISSED_KEY = 'xopc-sidebar-mobile-promo-dismissed-v1';

function readMobilePromoDismissed(): boolean {
  try {
    return globalThis.localStorage?.getItem(MOBILE_PROMO_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function SidebarFooter({
  collapsed = false,
  onNavigate,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const hasToken = useGatewayStore((s) => Boolean(s.conversationId));
  const cloudMode = useGatewayStore((s) => s.cloudMode);
  const cloudBootstrap = useGatewayStore((s) => s.cloudBootstrap);
  const m = messages(language);
  const deviceCopy = m.endpointToolsSettings.deviceAccess;
  const [open, setOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [pairingDialog, setPairingDialog] = useState<{ open: boolean; targetKind?: DevicePairingTargetKind }>({ open: false });
  const [mobilePromoDismissed, setMobilePromoDismissed] = useState(readMobilePromoDismissed);

  const pairingReadiness = useSWR(
    hasToken && !cloudMode ? DEVICE_PAIRING_READINESS_KEY : null,
    fetchDevicePairingReadiness,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const deviceSummary = pairingReadiness.data?.devices;
  const showMobilePromo = Boolean(
    !collapsed
    && !cloudMode
    && hasToken
    && deviceSummary
    && deviceSummary.mobileCount === 0
    && !mobilePromoDismissed,
  );
  const cloudDisplayName = cloudBootstrap?.user.name || cloudBootstrap?.user.email || m.appBrand;
  const cloudCreditsLabel = cloudBootstrap
    ? `${formatCloudCredits(cloudBootstrap.credits.availableCreditMicro)} Credits`
    : m.appearanceSettings.quickMenuHint;

  const dismissMobilePromo = () => {
    setMobilePromoDismissed(true);
    try {
      globalThis.localStorage?.setItem(MOBILE_PROMO_DISMISSED_KEY, '1');
    } catch {
      /* Ignore storage failures in restricted environments. */
    }
  };

  useEffect(() => {
    void import('@/pages/settings-page');
    void import('@/features/logs/logs-page');
    void import('@/features/automations/automations-page');
    void import('@/features/capabilities/capabilities-page');
  }, []);

  return (
    <div
      className={cn(
        'flex shrink-0 flex-col',
        collapsed && 'mt-auto',
        collapsed ? 'items-center px-1 py-2' : 'px-3 pt-0.5 pb-3',
      )}
    >
      {pairingDialog.open ? (
        <Suspense fallback={null}>
          <DevicePairingWizard
            open
            targetKind={pairingDialog.targetKind}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) setPairingDialog({ open: false });
            }}
            onPaired={() => void pairingReadiness.mutate()}
          />
        </Suspense>
      ) : null}
      {showMobilePromo ? (
        <div className="mb-2 flex items-center gap-1 rounded-xl border border-edge-subtle bg-surface-panel/80 p-1 shadow-surface transition-colors hover:border-edge">
          <button
            type="button"
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            onClick={() => setPairingDialog({ open: true, targetKind: 'mobile' })}
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg">
              <Smartphone className="size-3.5" strokeWidth={1.75} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[0.8125rem] font-medium leading-4 text-fg">{deviceCopy.sidebarMobilePromoTitle}</span>
              <span className="block truncate text-xs leading-4 text-fg-muted">{deviceCopy.sidebarMobilePromoHint}</span>
            </span>
          </button>
          <button
            type="button"
            aria-label={deviceCopy.sidebarMobilePromoDismiss}
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            onClick={dismissMobilePromo}
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      ) : null}
      <SidebarCloudCompanion collapsed={collapsed} onNavigate={onNavigate} />
      <Popover.Root open={open} onOpenChange={setOpen}>
        {collapsed ? (
          <div className="flex flex-col items-center gap-1.5">
            <Link
              to="/user-model"
              onClick={() => onNavigate?.()}
              className="rounded-full outline-none ring-offset-surface-base transition-transform hover:opacity-95 active:scale-95 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 motion-reduce:active:scale-100"
              title={m.nav.profile}
              aria-label={m.nav.profile}
            >
              <Loopi variant="avatar" className="size-10" />
            </Link>
            <Popover.Trigger asChild>
              <button
                type="button"
                className={cn(
                  'flex size-10 shrink-0 items-center justify-center rounded-xl text-fg-muted outline-none ring-offset-surface-base transition-colors',
                  'hover:bg-surface-hover hover:text-fg',
                  'focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2',
                  open && 'bg-accent-soft text-accent-fg',
                )}
                aria-expanded={open}
                aria-haspopup="dialog"
                title={m.sidebar.appMenuAria}
                aria-label={m.sidebar.appMenuAria}
              >
                <Settings className="size-[17px]" strokeWidth={1.5} />
              </button>
            </Popover.Trigger>
          </div>
        ) : (
          <div className="mx-1 flex min-w-0 items-center gap-0.5 pt-1.5">
            <Link
              to="/user-model"
              onClick={() => onNavigate?.()}
              className={cn(
                'flex size-11 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-surface-active/50',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
              )}
              title={m.nav.profile}
              aria-label={m.nav.profile}
            >
              <Loopi variant="avatar" className="size-9" />
            </Link>
            <Popover.Trigger asChild>
              <button
                type="button"
                className={cn(
                  'group flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-xl py-1 pr-2.5 pl-1.5 text-left transition-colors',
                  'hover:bg-surface-active/50 data-[state=open]:bg-surface-active/60',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                )}
                aria-expanded={open}
                aria-haspopup="dialog"
                title={m.sidebar.appMenuAria}
                aria-label={m.sidebar.appMenuAria}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold leading-5 text-fg">
                    {cloudMode ? cloudDisplayName : m.appBrand}
                  </span>
                  <span className="block truncate text-xs leading-4 text-fg-muted">
                    {cloudMode ? cloudCreditsLabel : m.appearanceSettings.quickMenuHint}
                  </span>
                </span>
                <Settings
                  className="size-4 shrink-0 text-fg-subtle transition-colors group-hover:text-fg-muted group-data-[state=open]:text-accent-fg"
                  strokeWidth={1.75}
                  aria-hidden
                />
              </button>
            </Popover.Trigger>
          </div>
        )}

        <Popover.Portal>
          <Popover.Content
            className={cn(
              'z-50 w-max max-w-[min(calc(100vw-1rem),28rem)] overflow-visible',
              'rounded-xl border border-edge bg-surface-overlay p-2 shadow-popover dark:border-edge',
            )}
            side="top"
            align={collapsed ? 'center' : 'end'}
            sideOffset={8}
            collisionPadding={12}
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={(e) => e.preventDefault()}
          >
            <SidebarAppMenu
              onNavigate={() => {
                setOpen(false);
                onNavigate?.();
              }}
              onAboutClick={() => {
                setAboutOpen(true);
                setOpen(false);
              }}
              onSupportClick={() => {
                setOpen(false);
                openSupportReport();
              }}
              onDeviceConnectClick={() => {
                setOpen(false);
                setPairingDialog({ open: true, targetKind: cloudMode ? 'mobile' : undefined });
              }}
              deviceSummary={deviceSummary}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} />
    </div>
  );
}
