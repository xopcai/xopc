import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { Check, CheckCircle2, ChevronLeft, ChevronRight, Clock3, Copy, Download, ExternalLink, FolderOpen, Globe, Laptop, Link2, Loader2, Network, PanelRight, QrCode, RefreshCw, Smartphone, Wifi, X, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import useSWR, { useSWRConfig } from 'swr';

import { Button } from '@/components/ui/button';
import { CopyTextRow } from '@/components/ui/copy-text-row';
import { Skeleton } from '@/components/ui/skeleton';
import { startP2pLink } from '@/features/remote-access/remote-access-api';
import { TailscaleServeSection } from '@/features/remote-access/tailscale-serve-section';
import { ReverseProxySection } from '@/features/remote-access/reverse-proxy-section';
import {
  fetchBrowserExtensionStatus,
  installBrowserExtension,
  openBrowserExtension,
} from '@/features/settings/browser/browser-control-api';
import { encodeMobilePairQr } from '@/features/remote-access/mobile-pair-qr';
import {
  fetchTunnelStatus,
  TUNNEL_CONSOLE_REGISTRATION_KEY_URL,
  tunnelRecoveryProofRejected,
  tunnelRegistrationKeyRejected,
} from '@/features/remote-access/tunnel-api';
import { closeOAuthAuthorizationWindow, reserveOAuthAuthorizationWindow } from '@/features/settings/oauth-authorization-window';
import { messages } from '@/i18n/messages';
import { openExternalHttpLink } from '@/lib/app-link';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { useAsyncResource } from '@/lib/use-async-resource';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import type { DevicePairingTargetKind } from '@xopcai/gateway-contract';
import { cn } from '@/lib/cn';
import { SETTINGS_SHELL_CONTENT_Z, SETTINGS_SHELL_MODAL_POPOVER_Z, SETTINGS_SHELL_OVERLAY_Z } from '@/lib/settings-shell-dialog-layer';
import {
  cancelDevicePairingSetup, createDevicePairingSetup, decideDevicePairing, DEVICE_PAIRING_READINESS_KEY,
  downloadBrowserExtensionArchive, fetchDevicePairingReadiness, fetchDevicePairingSetup, type DevicePairingSetup,
} from './device-access-api';
import {
  needsCloudRegistration,
  runEnableCloudRoute,
  type CloudRouteError,
  type CloudRoutePhase,
} from './cloud-route-starter';
import { DevicePairingRouteSetup } from './device-pairing-route-setup';
import { CloudDeviceConnectDialog } from './cloud-device-connect-dialog';

const WIZARD_DIALOG_CLASS = 'xopc-dialog-content fixed left-1/2 top-1/2 flex h-[min(600px,calc(100dvh-48px))] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay';
const LOCAL_BROWSER_SETTINGS_PATH = '/settings/agent-browser?driver=extension&browser-status=1';

type WizardStep = DevicePairingTargetKind | 'local-browser';

export function DevicePairingWizard({ open, onOpenChange, onPaired, targetKind, preferDualChannel = false }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPaired?: () => void;
  targetKind?: DevicePairingTargetKind;
  preferDualChannel?: boolean;
}) {
  const cloudMode = useGatewayStore((s) => s.cloudMode) || isCloudModeEnabled();
  if (cloudMode) {
    return (
      <CloudDeviceConnectDialog
        open={open}
        onOpenChange={onOpenChange}
        initialFocus={targetKind}
      />
    );
  }
  return (
    <SelfHostedDevicePairingWizard
      open={open}
      onOpenChange={onOpenChange}
      onPaired={onPaired}
      targetKind={targetKind}
      preferDualChannel={preferDualChannel}
    />
  );
}

function SelfHostedDevicePairingWizard({ open, onOpenChange, onPaired, targetKind, preferDualChannel = false }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPaired?: () => void;
  targetKind?: DevicePairingTargetKind;
  preferDualChannel?: boolean;
}) {
  const navigate = useNavigate();
  const [selectedStep, setSelectedStep] = useState<WizardStep | undefined>(targetKind);
  useEffect(() => { setSelectedStep(targetKind); }, [targetKind]);
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) setSelectedStep(targetKind);
    onOpenChange(nextOpen);
  };
  const openLocalBrowserSettings = () => {
    handleOpenChange(false);
    navigate(LOCAL_BROWSER_SETTINGS_PATH);
  };
  return <Dialog.Root open={open} onOpenChange={handleOpenChange}>
    {open ? selectedStep === 'local-browser'
      ? <LocalBrowserPairingContent
          onBack={() => setSelectedStep(undefined)}
          onSwitchToRemoteBrowser={() => setSelectedStep('browser')}
          onManageSettings={openLocalBrowserSettings}
          onClose={() => handleOpenChange(false)}
          onPaired={onPaired}
        />
      : selectedStep
        ? <DevicePairingWizardContent
            targetKind={selectedStep}
            preferDualChannel={preferDualChannel && selectedStep === 'mobile'}
            onBack={targetKind ? undefined : () => setSelectedStep(undefined)}
            onClose={() => handleOpenChange(false)}
            onPaired={onPaired}
          />
        : <DeviceKindChooser
            onChoose={setSelectedStep}
            onChooseLocalBrowser={() => setSelectedStep('local-browser')}
            onManageLocalBrowser={openLocalBrowserSettings}
            onClose={() => handleOpenChange(false)}
          /> : null}
  </Dialog.Root>;
}

function DeviceChoice({ icon: Icon, title, hint, badge, badgeTone = 'neutral', onClick }: {
  icon: LucideIcon;
  title: string;
  hint: string;
  badge?: string;
  badgeTone?: 'accent' | 'success' | 'neutral';
  onClick: () => void;
}) {
  return <button
    type="button"
    className="group flex min-h-18 w-full cursor-pointer items-center gap-4 rounded-xl border border-edge bg-surface-panel px-4 py-3.5 text-left shadow-surface transition-[background-color,border-color,box-shadow,transform] hover:border-edge-strong hover:bg-surface-active hover:shadow-elevated active:translate-y-px active:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-panel motion-reduce:active:translate-y-0"
    onClick={onClick}
  >
    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-fg">
      <Icon className="size-5" aria-hidden="true" />
    </span>
    <span className="min-w-0 flex-1">
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-fg">{title}</span>
        {badge ? <span className={cn(
          'rounded-full px-2 py-0.5 text-[11px] font-medium leading-4',
          badgeTone === 'accent' && 'bg-accent-soft text-accent-fg',
          badgeTone === 'success' && 'bg-success-soft text-success',
          badgeTone === 'neutral' && 'bg-surface-hover text-fg-muted',
        )}>{badge}</span> : null}
      </span>
      <span className="mt-0.5 block text-xs leading-5 text-fg-muted">{hint}</span>
    </span>
    <ChevronRight
      className="size-4 shrink-0 text-fg-disabled transition-transform group-hover:translate-x-0.5 group-hover:text-fg-muted"
      aria-hidden="true"
    />
  </button>;
}

function DeviceKindChooser({ onChoose, onChooseLocalBrowser, onManageLocalBrowser, onClose }: {
  onChoose: (target: DevicePairingTargetKind) => void;
  onChooseLocalBrowser: () => void;
  onManageLocalBrowser: () => void;
  onClose: () => void;
}) {
  const language = useLocaleStore(s => s.language);
  const copy = messages(language).endpointToolsSettings.deviceAccess;
  const readiness = useSWR(DEVICE_PAIRING_READINESS_KEY, fetchDevicePairingReadiness, {
    revalidateOnFocus: true,
    shouldRetryOnError: false,
  });
  const devices = readiness.data?.devices;
  const localBrowserConnected = devices?.localBrowserConnected === true;
  const mobileCount = devices?.mobileCount ?? 0;
  const remoteBrowserCount = devices?.remoteBrowserConnectedCount ?? 0;
  const loadingInitial = readiness.isLoading && !readiness.data;

  return <Dialog.Portal>
    <Dialog.Overlay className={cn('xopc-dialog-overlay fixed inset-0 bg-scrim', SETTINGS_SHELL_OVERLAY_Z)} />
    <Dialog.Content className={cn(WIZARD_DIALOG_CLASS, SETTINGS_SHELL_CONTENT_Z)}>
      <header className="flex shrink-0 items-center justify-between border-b border-edge-subtle px-6 py-3">
        <span className="text-lg font-semibold tracking-tight text-fg">xopc</span>
        <button type="button" className="flex size-10 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" aria-label={copy.cancel} onClick={onClose}><X className="size-4" /></button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-7 sm:px-8">
        <Dialog.Title className="text-xl font-semibold tracking-tight text-fg">{copy.chooseTitle}</Dialog.Title>
        <Dialog.Description className="mt-2 text-sm leading-6 text-fg-muted">
          {localBrowserConnected ? copy.chooseHintConnected : copy.chooseHint}
        </Dialog.Description>
        {loadingInitial ? (
          <div className="mt-6 space-y-3" aria-busy="true">
            <Skeleton className="h-[4.75rem] w-full rounded-xl" />
            <Skeleton className="h-[4.75rem] w-full rounded-xl" />
            <Skeleton className="mt-5 h-5 w-2/3 rounded-md" />
          </div>
        ) : (
          <>
            <div className="mt-6 flex flex-col gap-3">
              <DeviceChoice
                icon={Smartphone}
                title={copy.mobileTitle}
                hint={mobileCount > 0 ? copy.mobileHintAddAnother : copy.mobileHint}
                badge={mobileCount > 0
                  ? copy.connectedCountBadge.replace('{{count}}', String(mobileCount))
                  : copy.recommendedBadge}
                badgeTone={mobileCount > 0 ? 'success' : 'accent'}
                onClick={() => onChoose('mobile')}
              />
              {localBrowserConnected ? (
                <DeviceChoice
                  icon={PanelRight}
                  title={copy.remoteBrowserTitle}
                  hint={copy.remoteBrowserHint}
                  badge={remoteBrowserCount > 0
                    ? copy.connectedCountBadge.replace('{{count}}', String(remoteBrowserCount))
                    : undefined}
                  badgeTone="neutral"
                  onClick={() => onChoose('browser')}
                />
              ) : (
                <DeviceChoice
                  icon={Laptop}
                  title={copy.localBrowserTitle}
                  hint={copy.localBrowserHint}
                  onClick={onChooseLocalBrowser}
                />
              )}
            </div>
            {!localBrowserConnected ? (
              <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-edge-subtle pt-4 text-xs text-fg-muted">
                <span>{copy.remoteBrowserFooterPrompt}</span>
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-1 font-medium text-accent-fg transition-colors hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  onClick={() => onChoose('browser')}
                >
                  {copy.remoteBrowserFooterAction}
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
      {localBrowserConnected ? (
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-edge-subtle bg-surface-panel/70 px-6 py-3.5 sm:px-8">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-xs font-medium text-fg">
              <span className="size-2 shrink-0 rounded-full bg-success" aria-hidden="true" />
              <span>{copy.localBrowserConnected}</span>
            </p>
            <p className="mt-0.5 text-[11px] leading-4 text-fg-subtle">{copy.localBrowserConnectedHint}</p>
          </div>
          <Button variant="ghost" className="h-8 shrink-0 gap-1 px-2.5 text-xs text-fg-muted hover:text-fg" onClick={onManageLocalBrowser}>
            {copy.manageBrowser}
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </Button>
        </footer>
      ) : null}
    </Dialog.Content>
  </Dialog.Portal>;
}

function LocalBrowserPairingContent({
  onBack,
  onSwitchToRemoteBrowser,
  onManageSettings,
  onClose,
  onPaired,
}: {
  onBack: () => void;
  onSwitchToRemoteBrowser: () => void;
  onManageSettings: () => void;
  onClose: () => void;
  onPaired?: () => void;
}) {
  const { mutate } = useSWRConfig();
  const language = useLocaleStore(s => s.language);
  const copy = messages(language).endpointToolsSettings.deviceAccess;
  const f = copy.flow;
  const status = useSWR('browser-extension-status', fetchBrowserExtensionStatus, {
    refreshInterval: 2_000,
    revalidateOnFocus: true,
    shouldRetryOnError: false,
  });
  const [busyAction, setBusyAction] = useState<'install' | 'chrome' | 'folder' | null>(null);
  const [actionError, setActionError] = useState<'install' | 'open' | null>(null);
  const [openedNotice, setOpenedNotice] = useState(false);
  const delivered = useRef(false);

  const localConnected = status.data?.localConnected === true;
  const localManagementAvailable = status.data?.localManagementAvailable !== false;
  const artifacts = status.data?.artifacts;
  const extensionFilesReady = artifacts?.installed === true && artifacts?.needsRefresh !== true;
  const nativeHostReady = artifacts?.nativeHost?.installed === true;
  const needsPrepare = !extensionFilesReady || !nativeHostReady;
  const needsReload = artifacts?.needsChromeReload === true
    || (status.data?.socketConnected === true && !status.data?.connected);
  const loadingInitial = status.isLoading && !status.data;

  useEffect(() => {
    if (localConnected && !delivered.current) {
      delivered.current = true;
      void mutate(DEVICE_PAIRING_READINESS_KEY);
      onPaired?.();
    }
  }, [localConnected, mutate, onPaired]);

  const prepareExtension = async (force = false) => {
    setBusyAction('install');
    setActionError(null);
    setOpenedNotice(false);
    try {
      await installBrowserExtension(force);
      await status.mutate();
    } catch {
      setActionError('install');
    } finally {
      setBusyAction(null);
    }
  };

  const openInstallUi = async (action: 'chrome' | 'folder') => {
    setBusyAction(action);
    setActionError(null);
    try {
      await openBrowserExtension(action);
      setOpenedNotice(true);
    } catch {
      setActionError('open');
    } finally {
      setBusyAction(null);
    }
  };

  const title = localConnected ? copy.localBrowserSuccess : copy.localBrowserFlowTitle;
  const description = localConnected
    ? copy.localBrowserSuccessHint
    : !localManagementAvailable
      ? copy.localBrowserRemoteOnlyHint
      : needsReload
        ? copy.localBrowserReloadHint
        : !needsPrepare
          ? copy.localBrowserReadyHint
          : copy.localBrowserFlowHint;

  return <Dialog.Portal>
    <Dialog.Overlay className={cn('xopc-dialog-overlay fixed inset-0 bg-scrim', SETTINGS_SHELL_OVERLAY_Z)} />
    <Dialog.Content className={cn(WIZARD_DIALOG_CLASS, SETTINGS_SHELL_CONTENT_Z)}>
      <header className="flex shrink-0 items-center justify-between border-b border-edge-subtle px-6 py-3">
        {!localConnected ? (
          <button
            type="button"
            className="-ml-2 inline-flex min-h-10 cursor-pointer items-center gap-1 rounded-lg px-2 text-sm font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            onClick={onBack}
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
            <span>{f.back}</span>
          </button>
        ) : (
          <span className="text-lg font-semibold tracking-tight text-fg">xopc</span>
        )}
        <button
          type="button"
          className="flex size-10 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          aria-label={f.cancel}
          onClick={onClose}
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-8 py-7">
        {localConnected ? <CheckCircle2 className="mb-5 size-7 text-success" aria-hidden="true" /> : null}
        <Dialog.Title className="text-xl font-semibold tracking-tight text-fg">{title}</Dialog.Title>
        <Dialog.Description className="mt-2 text-sm leading-relaxed text-fg-muted">{description}</Dialog.Description>
        {actionError === 'install' ? <p role="alert" className="mt-4 text-sm text-danger">{copy.localBrowserInstallFailed}</p> : null}
        {actionError === 'open' ? <p role="alert" className="mt-4 text-sm text-danger">{copy.localBrowserOpenFailed}</p> : null}
        {openedNotice && !localConnected ? <p role="status" className="mt-4 rounded-lg bg-surface-inset px-3 py-2 text-xs text-fg-muted">{copy.localBrowserOpenedNotice}</p> : null}
        {loadingInitial ? (
          <div className="mt-6 space-y-4" aria-busy="true">
            <div className="grid gap-2.5 sm:grid-cols-2">
              <Skeleton className="h-14 rounded-xl" />
              <Skeleton className="h-14 rounded-xl" />
            </div>
            <Skeleton className="h-24 w-full rounded-xl" />
          </div>
        ) : localConnected ? (
          <p className="mt-6 text-xs leading-5 text-fg-muted">{copy.localBrowserConnectedHint}</p>
        ) : !localManagementAvailable ? null : (
          <>
            <div className="mt-6 grid gap-2.5 sm:grid-cols-2">
              <div className="rounded-xl bg-surface-inset px-3.5 py-2.5">
                <p className="text-xs text-fg-subtle">{copy.localBrowserStatusFiles}</p>
                <p className={cn('mt-1 flex items-center gap-1.5 text-sm font-medium', !needsPrepare ? 'text-success' : 'text-fg')}>
                  <span className={cn('size-1.5 rounded-full', !needsPrepare ? 'bg-success' : 'bg-warning')} aria-hidden="true" />
                  {!needsPrepare ? copy.localBrowserStatusReady : copy.localBrowserStatusPending}
                </p>
              </div>
              <div className="rounded-xl bg-surface-inset px-3.5 py-2.5">
                <p className="text-xs text-fg-subtle">{copy.localBrowserStatusConnection}</p>
                <p className={cn('mt-1 flex items-center gap-1.5 text-sm font-medium', needsReload ? 'text-warning' : 'text-fg-muted')}>
                  <span className={cn('size-1.5 rounded-full', needsReload ? 'bg-warning' : 'bg-fg-subtle')} aria-hidden="true" />
                  {needsReload ? copy.localBrowserStatusReload : copy.localBrowserStatusWaiting}
                </p>
              </div>
            </div>
            {needsPrepare ? (
              <ol className="mt-6 space-y-3 text-sm leading-6 text-fg-muted">
                <li><span className="mr-2 text-fg-subtle">1.</span>{copy.localBrowserPrepareStep1}</li>
                <li><span className="mr-2 text-fg-subtle">2.</span>{copy.localBrowserPrepareStep2}</li>
              </ol>
            ) : (
              <>
                <ol className="mt-6 space-y-2.5 text-sm leading-6 text-fg-muted">
                  <li><span className="mr-2 text-fg-subtle">1.</span>{copy.localBrowserLoadStep1}</li>
                  <li><span className="mr-2 text-fg-subtle">2.</span>{copy.localBrowserLoadStep2}</li>
                  <li><span className="mr-2 text-fg-subtle">3.</span>{copy.localBrowserLoadStep3}</li>
                </ol>
                {artifacts?.extensionDir ? (
                  <p className="mt-4 break-all rounded-lg bg-surface-inset px-3 py-2 font-mono text-[11px] text-fg-subtle">
                    {artifacts.extensionDir}
                  </p>
                ) : null}
              </>
            )}
          </>
        )}
      </div>
      <footer className="shrink-0 space-y-2 border-t border-edge-subtle px-8 py-5">
        {localConnected ? (
          <div className="flex flex-col gap-2">
            <Button className="w-full" variant="primary" onClick={onClose}>{f.done}</Button>
            <Button className="w-full" variant="ghost" onClick={onManageSettings}>
              {copy.manageBrowser}
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        ) : !localManagementAvailable ? (
          <Button className="w-full" variant="primary" onClick={onSwitchToRemoteBrowser}>
            {copy.localBrowserSwitchRemote}
          </Button>
        ) : needsPrepare ? (
          <Button
            className="w-full"
            variant="primary"
            disabled={busyAction !== null || loadingInitial}
            onClick={() => void prepareExtension(Boolean(artifacts?.installed))}
          >
            {busyAction === 'install' ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Download className="size-4" aria-hidden="true" />}
            {busyAction === 'install' ? copy.localBrowserPreparing : copy.localBrowserPrepareAction}
          </Button>
        ) : (
          <>
            <div className="grid gap-2 sm:grid-cols-2">
              <Button
                className="w-full"
                variant="primary"
                disabled={busyAction !== null}
                onClick={() => void openInstallUi('chrome')}
              >
                {busyAction === 'chrome' ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <ExternalLink className="size-4" aria-hidden="true" />}
                {copy.localBrowserOpenChrome}
              </Button>
              <Button
                className="w-full"
                variant="secondary"
                disabled={busyAction !== null}
                onClick={() => void openInstallUi('folder')}
              >
                {busyAction === 'folder' ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <FolderOpen className="size-4" aria-hidden="true" />}
                {copy.localBrowserOpenFolder}
              </Button>
            </div>
            <div className="flex items-center justify-between pt-1 text-xs">
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                disabled={busyAction !== null}
                onClick={() => void prepareExtension(true)}
              >
                <RefreshCw className={cn('size-3', busyAction === 'install' && 'animate-spin')} aria-hidden="true" />
                {copy.localBrowserRefreshFiles}
              </button>
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                onClick={onManageSettings}
              >
                {copy.manageBrowser}
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </>
        )}
      </footer>
    </Dialog.Content>
  </Dialog.Portal>;
}

function MobilePairingRoutes({
  routes,
  p2p,
  addingDirectP2p,
  onAddPublicFallback,
  onAddDirectP2p,
}: {
  routes: DevicePairingSetup['routes'];
  p2p: boolean;
  addingDirectP2p?: boolean;
  onAddPublicFallback?: () => void;
  onAddDirectP2p?: () => void;
}) {
  const language = useLocaleStore((state) => state.language);
  const m = messages(language);
  const deviceCopy = m.endpointToolsSettings.deviceAccess;
  const copy = deviceCopy.mobileRoutes;
  const [httpsFirst, ...httpsFallbacks] = routes;
  const first = p2p ? { name: deviceCopy.dualChannel.directLabel } : httpsFirst && {
    name: copy.kind[httpsFirst.kind], url: httpsFirst.url, tailscale: httpsFirst.kind === 'tailscale',
  };
  const fallbacks = p2p ? routes : httpsFallbacks;
  const isDualChannel = p2p && routes.length > 0;
  if (!first) return null;

  return (
    <section aria-label={copy.title} className="mt-auto border-t border-edge-subtle pt-3">
      {isDualChannel ? (
        <details className="group text-xs text-fg-muted">
          <summary className="flex min-h-8 cursor-pointer list-none items-center justify-between gap-2 rounded-md px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
            <span className="inline-flex items-center gap-1.5 font-medium text-success-fg">
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
              <span>{copy.dualChannelBadge}</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-0.5 text-fg-subtle transition-colors group-hover:text-fg-muted">
              <span>{deviceCopy.routeDetails}</span>
              <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />
            </span>
          </summary>
          <div className="mt-2 space-y-2 px-1 pb-1">
            <p>{copy.dualChannelHint}</p>
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span>{copy.first}</span>
              <span className="font-medium text-fg">{first.name}</span>
            </p>
            <ol className="space-y-1.5">
              {fallbacks.map((route) => (
                <li key={route.id} className="space-y-0.5">
                  <p className="font-medium text-fg">{copy.kind[route.kind]}</p>
                  <p className="break-all font-mono">{route.url}</p>
                  {route.kind === 'tailscale' ? <p className="leading-relaxed">{copy.tailscaleHint}</p> : null}
                </li>
              ))}
            </ol>
          </div>
        </details>
      ) : (
        <div className="space-y-2 px-1">
          <div className="flex items-start gap-2.5">
            <Wifi className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden />
            <div className="min-w-0 space-y-0.5">
              <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-fg-muted">
                {fallbacks.length > 0 ? copy.first : copy.title}
                <span className="text-sm font-medium text-fg">{first.name}</span>
              </p>
              {'url' in first ? <p className="break-all font-mono text-xs text-fg-muted">{first.url}</p> : null}
              {'tailscale' in first && first.tailscale ? <p className="text-xs leading-relaxed text-fg-muted">{copy.tailscaleHint}</p> : null}
            </div>
          </div>
          {fallbacks.length > 0 ? (
            <details className="group border-t border-edge-subtle pt-1 text-xs text-fg-muted">
              <summary className="flex min-h-8 cursor-pointer list-none items-center justify-between gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
                {copy.fallbacks}
                <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" aria-hidden />
              </summary>
              <p>{copy.fallbackHint}</p>
              <ol className="mt-2 space-y-2">
                {fallbacks.map((route) => (
                  <li key={route.id} className="space-y-0.5">
                    <p className="font-medium text-fg">{copy.kind[route.kind]}</p>
                    <p className="break-all font-mono">{route.url}</p>
                    {route.kind === 'tailscale' ? <p className="leading-relaxed">{copy.tailscaleHint}</p> : null}
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
          {p2p && onAddPublicFallback ? (
            <div>
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                onClick={onAddPublicFallback}
              >
                <Globe className="size-3.5" aria-hidden />
                {copy.addPublicFallback}
              </button>
            </div>
          ) : null}
          {!p2p && onAddDirectP2p ? (
            <div>
              <button
                type="button"
                disabled={addingDirectP2p}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-soft disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                onClick={onAddDirectP2p}
              >
                {addingDirectP2p ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Wifi className="size-3.5" aria-hidden />}
                {addingDirectP2p ? copy.addingDirectP2p : copy.addDirectP2p}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function MobilePairingCodeStage({
  mode,
  invitation,
  qrData,
  qrError,
  expiryLabel,
  expiresSoon,
  onSwitchToLink,
}: {
  mode: 'qr' | 'link';
  invitation: string;
  qrData: string | null;
  qrError: boolean;
  expiryLabel: string;
  expiresSoon: boolean;
  onSwitchToLink: () => void;
}) {
  const language = useLocaleStore((state) => state.language);
  const m = messages(language);
  const copy = m.endpointToolsSettings.deviceAccess;
  const f = copy.flow;
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
  }, []);

  const handleQuickCopy = async () => {
    setCopyFailed(false);
    const ok = await copyTextToClipboard(invitation);
    if (ok) {
      setCopied(true);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
      return;
    }
    onSwitchToLink();
    setCopyFailed(true);
    window.setTimeout(() => {
      linkInputRef.current?.focus();
      linkInputRef.current?.select();
    }, 0);
  };

  return (
    <div className="flex flex-1 flex-col items-center justify-center py-6">
      {mode === 'qr' ? (
        <>
          <div className="rounded-2xl border border-edge bg-white p-3 shadow-surface">
            {qrData ? (
              <img
                src={qrData}
                alt={copy.qrAlt}
                width={200}
                height={200}
                className="size-[min(200px,52vw)] rounded-lg bg-white"
              />
            ) : (
              <Skeleton className="size-[min(200px,52vw)] rounded-lg" />
            )}
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-xs">
            <span
              className={cn(
                'inline-flex items-center gap-1.5 font-medium',
                expiresSoon ? 'text-warning-fg' : 'text-fg-muted',
              )}
              aria-live="polite"
            >
              <Clock3 className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{expiryLabel}</span>
            </span>
            <span className="text-fg-disabled" aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => void handleQuickCopy()}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                copied
                  ? 'bg-success-soft text-success-fg'
                  : 'text-accent-fg hover:bg-accent-soft',
              )}
            >
              {copied ? <Check className="size-3.5 shrink-0" aria-hidden="true" /> : <Copy className="size-3.5 shrink-0" aria-hidden="true" />}
              <span>{copied ? copy.copied : copy.copyLink}</span>
            </button>
          </div>
        </>
      ) : (
        <div className="flex w-full flex-col items-center">
          {qrError ? (
            <p role="status" className="mb-3 text-center text-xs text-warning-fg">
              {f.qrFailed}
            </p>
          ) : null}
          <div className="flex w-full items-center gap-2">
            <input
              ref={linkInputRef}
              readOnly
              type="text"
              value={invitation}
              aria-label={copy.linkCardTitle}
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.currentTarget.select()}
              className="min-w-0 flex-1 truncate rounded-xl border border-edge bg-surface-grouped px-3.5 py-2.5 font-mono text-xs text-fg focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
            <Button
              type="button"
              variant="primary"
              className="h-10 shrink-0 gap-1.5 px-4 text-xs"
              onClick={() => void handleQuickCopy()}
            >
              {copied ? <Check className="size-3.5 shrink-0" aria-hidden="true" /> : <Copy className="size-3.5 shrink-0" aria-hidden="true" />}
              <span>{copied ? copy.copied : copy.copyLink}</span>
            </Button>
          </div>
          {copyFailed ? (
            <p role="alert" className="mt-2.5 text-xs text-danger-fg">{m.clipboard.copyFailed}</p>
          ) : null}
          <span
            className={cn(
              'mt-4 inline-flex items-center gap-1.5 text-xs font-medium',
              expiresSoon ? 'text-warning-fg' : 'text-fg-muted',
            )}
            aria-live="polite"
          >
            <Clock3 className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{expiryLabel}</span>
          </span>
        </div>
      )}
    </div>
  );
}

function DevicePairingWizardContent({ targetKind, preferDualChannel = false, onBack, onClose, onPaired }: {
  targetKind: DevicePairingTargetKind;
  preferDualChannel?: boolean;
  onBack?: () => void;
  onClose: () => void;
  onPaired?: () => void;
}) {
  const navigate = useNavigate();
  const { mutate } = useSWRConfig();
  const language = useLocaleStore(s => s.language);
  const m = messages(language);
  const copy = m.endpointToolsSettings.deviceAccess;
  const f = copy.flow;
  const [started, setStarted] = useState(targetKind === 'mobile');
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [dialogContentEl, setDialogContentEl] = useState<HTMLDivElement | null>(null);
  const readiness = useSWR(started ? DEVICE_PAIRING_READINESS_KEY : null, fetchDevicePairingReadiness, { refreshInterval: 1500 });
  const [setup, setSetup] = useState<DevicePairingSetup>();
  const [error, setError] = useState<'create' | 'decision' | 'background' | 'download' | null>(null);
  const [busy, setBusy] = useState(false);
  const [dualStarting, setDualStarting] = useState(false);
  const [addingDirectToQr, setAddingDirectToQr] = useState(false);
  const [dualChannelMode, setDualChannelMode] = useState(preferDualChannel && targetKind === 'mobile');
  const [dualChannelSkipped, setDualChannelSkipped] = useState(false);
  const [dualP2pState, setDualP2pState] = useState<'idle' | 'starting' | 'unavailable' | 'failed'>('idle');
  const [cloudPhase, setCloudPhase] = useState<CloudRoutePhase>('idle');
  const [cloudError, setCloudError] = useState<CloudRouteError>(null);
  const [cloudErrorDetail, setCloudErrorDetail] = useState('');
  const [cloudAuthUrl, setCloudAuthUrl] = useState('');
  const [clock, setClock] = useState(Date.now());
  const [alternative, setAlternative] = useState<'choices' | 'cloud' | 'tailscale' | 'https' | null>(null);
  const [mobilePairView, setMobilePairView] = useState<'qr' | 'link'>('qr');
  const mounted = useRef(true);
  const activeSetup = useRef<string | null>(null);
  const creating = useRef(false);
  const delivered = useRef(false);
  const autoStartedDualP2p = useRef(false);
  const autoStartedDualCloud = useRef(false);
  const status = useSWR(setup ? ['device-pairing-setup', setup.id] : null, () => fetchDevicePairingSetup(setup!.id), { refreshInterval: 1500 });
  const request = status.data?.request;
  const credentialsCommitted = request?.status === 'completed';
  const connected = credentialsCommitted && request.connectedAt !== undefined;
  const tunnelStatus = useSWR(
    targetKind === 'mobile' && started && !connected && !request ? 'tunnel-status' : null,
    fetchTunnelStatus,
    { refreshInterval: 1500, shouldRetryOnError: false },
  );
  const background = useSWR(connected && window.electronAPI?.system ? 'system-behavior' : null, () => window.electronAPI!.system!.getBehavior());
  const p2pReady = readiness.data?.p2pLink?.active === true;
  const httpsReady = (readiness.data?.routes.length ?? 0) > 0;
  const bothChannelsReady = p2pReady && httpsReady;
  const targetReady = Boolean(
    readiness.data && (
      targetKind === 'browser'
        ? (readiness.data.browserReady ?? readiness.data.routes.length > 0)
        : (readiness.data.mobileReady ?? readiness.data.ready)
    ),
  );
  const waitingForDualChannel = Boolean(
    targetKind === 'mobile'
    && dualChannelMode
    && !dualChannelSkipped
    && readiness.data
    && !bothChannelsReady
    && !setup
    && !connected
    && !request,
  );
  const readyToCreateSetup = targetReady && !waitingForDualChannel;
  const mobileInvitation = setup?.targetKind === 'mobile'
    ? (setup.universalLinkV5 ?? setup.universalLink)
    : '';
  const qr = useAsyncResource(() => encodeMobilePairQr(mobileInvitation), [mobileInvitation], {
    enabled: Boolean(mobileInvitation), initial: null as string | null, errorData: null,
  });
  const mobileDownloadUrl = language === 'zh' ? 'https://xopc.ai/zh#download' : 'https://xopc.ai/en#download';
  const browserDocsUrl = language === 'zh'
    ? 'https://xopcai.github.io/xopc/zh/browser-extension'
    : 'https://xopcai.github.io/xopc/browser-extension';
  const appDownloadQr = useAsyncResource(() => encodeMobilePairQr(mobileDownloadUrl), [mobileDownloadUrl], {
    enabled: downloadOpen && targetKind === 'mobile', initial: null as string | null, errorData: null,
  });
  useEffect(() => {
    mounted.current = true;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => { mounted.current = false; clearInterval(timer); if (activeSetup.current) void cancelDevicePairingSetup(activeSetup.current).catch(() => {}); };
  }, []);
  const create = useCallback(async () => {
    if (creating.current) return;
    creating.current = true; setBusy(true); setError(null);
    try {
      if (activeSetup.current) await cancelDevicePairingSetup(activeSetup.current);
      activeSetup.current = null; setSetup(undefined); setMobilePairView('qr');
      const result = await createDevicePairingSetup(targetKind);
      if (result.kind === 'ready') {
        if (!mounted.current) { await cancelDevicePairingSetup(result.setup.id); return; }
        activeSetup.current = result.setup.id; setSetup(result.setup);
      } else {
        await readiness.mutate(
          (prev) => (prev
            ? {
                ...prev,
                ready: targetKind === 'mobile' ? false : prev.ready,
                mobileReady: targetKind === 'mobile' ? false : prev.mobileReady,
                browserReady: targetKind === 'browser' ? false : prev.browserReady,
              }
            : prev),
          { revalidate: true },
        );
      }
    } catch { if (mounted.current) setError('create'); }
    finally { creating.current = false; if (mounted.current) setBusy(false); }
  }, [readiness, targetKind]);
  useEffect(() => {
    if (readyToCreateSetup && !setup && error !== 'create' && !creating.current) void create();
  }, [readyToCreateSetup, setup, error, create]);
  const startDualP2p = useCallback(async () => {
    setDualP2pState('starting');
    try {
      const next = await startP2pLink({ autoStart: true });
      if (!mounted.current) return false;
      if (next.binaryAvailable === false) {
        setDualP2pState('unavailable');
        return false;
      }
      void mutate('p2p-link-status', next, { revalidate: false });
      void mutate('exposure-status');
      await readiness.mutate();
      const running = next.state === 'running';
      setDualP2pState(running ? 'idle' : 'failed');
      return running;
    } catch {
      if (mounted.current) setDualP2pState('failed');
      return false;
    }
  }, [mutate, readiness]);
  useEffect(() => {
    if (!waitingForDualChannel || p2pReady || autoStartedDualP2p.current || dualStarting) return;
    autoStartedDualP2p.current = true;
    void startDualP2p();
  }, [waitingForDualChannel, p2pReady, dualStarting, startDualP2p]);
  useEffect(() => {
    if (
      !waitingForDualChannel
      || httpsReady
      || autoStartedDualCloud.current
      || dualStarting
      || !tunnelStatus.data
      || tunnelStatus.data.consentRequired
      || !tunnelStatus.data.registrationSecret?.configured
      || tunnelStatus.data.state === 'error'
      || tunnelStatus.data.state === 'connecting'
      || tunnelStatus.data.state === 'reconnecting'
    ) {
      return;
    }
    autoStartedDualCloud.current = true;
    void runEnableCloudRoute({
      data: tunnelStatus.data,
      autoStart: true,
      registrationRejected: false,
      recoveryRejected: false,
      reservedPopup: null,
      isAlive: () => mounted.current,
      onPhaseChange: setCloudPhase,
      onAuthorizationUrl: setCloudAuthUrl,
      onMutateStatus: async () => {
        await tunnelStatus.mutate();
        void mutate('exposure-status');
        await readiness.mutate();
      },
    }).then((result) => {
      if (mounted.current && !result.ok && result.error) {
        setCloudError(result.error);
        setCloudErrorDetail(result.errorDetail);
      }
    });
  }, [waitingForDualChannel, httpsReady, dualStarting, tunnelStatus, mutate, readiness]);
  useEffect(() => {
    if (p2pReady && dualP2pState !== 'idle') {
      setDualP2pState('idle');
    }
  }, [p2pReady, dualP2pState]);
  useEffect(() => {
    if (httpsReady && (cloudError !== null || cloudPhase !== 'idle')) {
      setCloudError(null);
      setCloudErrorDetail('');
      setCloudPhase('idle');
      setCloudAuthUrl('');
    }
  }, [httpsReady, cloudError, cloudPhase]);
  useEffect(() => {
    if (targetReady && alternative) {
      setAlternative(null);
    }
  }, [targetReady, alternative]);
  useEffect(() => {
    if (connected && !delivered.current) {
      delivered.current = true;
      void mutate(DEVICE_PAIRING_READINESS_KEY);
      onPaired?.();
    }
  }, [connected, mutate, onPaired]);
  const decide = async (decision: 'approve' | 'reject') => {
    if (!request) return;
    setBusy(true); setError(null);
    try { await decideDevicePairing(request, decision); await status.mutate(); }
    catch { setError('decision'); await status.mutate(); }
    finally { if (mounted.current) setBusy(false); }
  };
  const serverOffset = useRef(0);
  useEffect(() => { if (status.data) serverOffset.current = status.data.serverTime - Date.now(); }, [status.data]);
  const serverNow = clock + serverOffset.current;
  const expired = setup && serverNow >= setup.expiresAt && !request;
  const ended = request && ['expired', 'rejected', 'cancelled'].includes(request.status);
  const expiresSoon = setup ? setup.expiresAt - serverNow < 60_000 : false;
  const expiryLabel = setup
    ? expiresSoon
      ? `${Math.max(0, Math.ceil((setup.expiresAt - serverNow) / 1000))}s`
      : f.valid
    : '';
  const targetCopy = targetKind === 'mobile' ? {
    connect: copy.mobileScan, connectHint: copy.mobileScanHint, allowTitle: copy.mobileAllowTitle,
    success: copy.mobileSuccess, successHint: copy.mobileSuccessHint,
  } : {
    connect: copy.browserConnect, connectHint: copy.browserConnectHint, allowTitle: copy.browserAllowTitle,
    success: copy.browserSuccess, successHint: copy.browserSuccessHint,
  };
  const preparationTitle = copy.browserPrepareTitle;
  const preparationHint = copy.browserPrepareHint;
  const needsRouteSetup = Boolean(started && readiness.data && (!targetReady || waitingForDualChannel) && !setup && !connected && !request && !ended && !expired);
  const isRouteSetupStep = Boolean(needsRouteSetup);
  const isMobileSmartSetup = Boolean(isRouteSetupStep && targetKind === 'mobile' && !alternative);
  const hasOneChannelReady = p2pReady !== httpsReady;
  const routeSetupTitle = alternative === 'choices'
    ? copy.otherOptionsTitle
    : alternative === 'cloud'
      ? copy.cloudOptionTitle
      : alternative === 'tailscale'
        ? copy.tailscaleOptionTitle
        : alternative === 'https'
          ? copy.httpsOptionTitle
          : targetKind === 'mobile'
            ? (hasOneChannelReady ? copy.dualChannel.title : copy.mobileRouteSetupTitle)
            : copy.routeSetupTitle;
  const routeSetupDescription = alternative === 'choices'
    ? (targetKind === 'mobile' ? copy.otherOptionsMobileHint : copy.otherOptionsBrowserHint)
    : alternative === 'cloud'
      ? copy.cloudSetupHint
      : alternative === 'tailscale'
        ? copy.tailscaleOptionHint
        : alternative === 'https'
          ? copy.httpsOptionHint
          : targetKind === 'mobile'
            ? (hasOneChannelReady ? copy.dualChannel.subtitle : copy.mobileRouteSetupHint)
            : copy.routeSetupReturnHint;
  const handleHeaderBack = isRouteSetupStep && alternative
    ? () => setAlternative(alternative === 'choices' ? null : 'choices')
    : onBack;
  const showingMobilePairing = Boolean(started && readiness.data && setup?.targetKind === 'mobile' && !connected && !request && !ended && !expired);
  const effectiveMobilePairView: 'qr' | 'link' = qr.error ? 'link' : mobilePairView;
  const title = !started
    ? preparationTitle
    : connected
      ? targetCopy.success
      : request?.status === 'pending'
        ? targetCopy.allowTitle
        : credentialsCommitted || request?.status === 'approved'
          ? f.waiting
          : showingMobilePairing
            ? (effectiveMobilePairView === 'link' ? copy.linkCardTitle : targetCopy.connect)
            : setup
              ? targetCopy.connect
              : needsRouteSetup
                ? routeSetupTitle
                : f.title;
  const errorMessage = error === 'create' ? f.createFailed
    : error === 'decision' ? f.decisionFailed
      : error === 'background' ? f.backgroundFailed
        : error === 'download' ? copy.browserDownloadFailed
          : null;
  const downloadExtension = async () => {
    setBusy(true); setError(null);
    try { await downloadBrowserExtensionArchive(); }
    catch { setError('download'); }
    finally { if (mounted.current) setBusy(false); }
  };
  const enableSmartConnection = async () => {
    if (dualStarting) return;
    const existingTunnel = tunnelStatus.data;
    const regRejected = cloudError === 'registration-rejected'
      || (existingTunnel?.state === 'error' && tunnelRegistrationKeyRejected(new Error(existingTunnel.lastError ?? '')));
    const recRejected = cloudError === 'recovery-rejected'
      || (existingTunnel?.state === 'error' && tunnelRecoveryProofRejected(new Error(existingTunnel.lastError ?? '')));
    const shouldStartCloud = !httpsReady;
    const shouldStartP2p = !p2pReady;
    const reservedPopup = shouldStartCloud && needsCloudRegistration(existingTunnel, regRejected)
      ? reserveOAuthAuthorizationWindow()
      : null;

    setDualChannelMode(true);
    setDualChannelSkipped(false);
    setDualStarting(true);
    setError(null);
    setCloudError(null);
    setCloudErrorDetail('');
    setCloudAuthUrl('');
    autoStartedDualP2p.current = true;
    autoStartedDualCloud.current = true;

    let p2pSucceeded = p2pReady;
    let cloudSucceeded = httpsReady;

    const p2pTask = shouldStartP2p
      ? startDualP2p().then((ok) => { p2pSucceeded = ok; })
      : Promise.resolve();

    const cloudTask = shouldStartCloud
      ? (async () => {
          try {
            const data = existingTunnel ?? await fetchTunnelStatus();
            if (!mounted.current) {
              closeOAuthAuthorizationWindow(reservedPopup);
              return;
            }
            if (data.state === 'connected') {
              closeOAuthAuthorizationWindow(reservedPopup);
              cloudSucceeded = true;
              return;
            }
            const effectiveRegRejected = regRejected
              || (data.state === 'error' && tunnelRegistrationKeyRejected(new Error(data.lastError ?? '')));
            const effectiveRecRejected = recRejected
              || (data.state === 'error' && tunnelRecoveryProofRejected(new Error(data.lastError ?? '')));
            const result = await runEnableCloudRoute({
              data,
              autoStart: true,
              registrationRejected: effectiveRegRejected,
              recoveryRejected: effectiveRecRejected,
              reservedPopup,
              isAlive: () => mounted.current,
              onPhaseChange: setCloudPhase,
              onAuthorizationUrl: setCloudAuthUrl,
              onMutateStatus: async () => {
                await tunnelStatus.mutate();
                void mutate('exposure-status');
              },
            });
            if (!mounted.current) return;
            if (result.ok) {
              cloudSucceeded = true;
            } else if (result.error) {
              setCloudError(result.error);
              setCloudErrorDetail(result.errorDetail);
            }
          } catch (cause) {
            closeOAuthAuthorizationWindow(reservedPopup);
            if (mounted.current) {
              setCloudError('failed');
              setCloudErrorDetail(cause instanceof Error ? cause.message : '');
            }
          }
        })()
      : (closeOAuthAuthorizationWindow(reservedPopup), Promise.resolve());

    try {
      await Promise.allSettled([p2pTask, cloudTask]);
      if (!mounted.current) return;
      await readiness.mutate();
      if (cloudSucceeded && !p2pSucceeded) {
        setDualChannelSkipped(true);
      }
    } finally {
      if (mounted.current) setDualStarting(false);
    }
  };
  const handleAddPublicFallbackFromQr = async () => {
    const existingTunnel = tunnelStatus.data;
    const regRejected = existingTunnel?.state === 'error'
      && tunnelRegistrationKeyRejected(new Error(existingTunnel.lastError ?? ''));
    const reservedPopup = needsCloudRegistration(existingTunnel, regRejected)
      ? reserveOAuthAuthorizationWindow()
      : null;
    if (activeSetup.current) {
      const prevId = activeSetup.current;
      activeSetup.current = null;
      await cancelDevicePairingSetup(prevId).catch(() => {});
    }
    setSetup(undefined);
    setDualChannelSkipped(false);
    setDualChannelMode(true);
    setDualStarting(true);
    setCloudError(null);
    setCloudErrorDetail('');
    setCloudAuthUrl('');
    autoStartedDualCloud.current = true;
    try {
      const data = existingTunnel ?? await fetchTunnelStatus();
      if (!mounted.current) {
        closeOAuthAuthorizationWindow(reservedPopup);
        return;
      }
      if (data.state !== 'connected') {
        const effectiveRegRejected = regRejected
          || (data.state === 'error' && tunnelRegistrationKeyRejected(new Error(data.lastError ?? '')));
        const effectiveRecRejected = data.state === 'error'
          && tunnelRecoveryProofRejected(new Error(data.lastError ?? ''));
        const result = await runEnableCloudRoute({
          data,
          autoStart: true,
          registrationRejected: effectiveRegRejected,
          recoveryRejected: effectiveRecRejected,
          reservedPopup,
          isAlive: () => mounted.current,
          onPhaseChange: setCloudPhase,
          onAuthorizationUrl: setCloudAuthUrl,
          onMutateStatus: async () => {
            await tunnelStatus.mutate();
            void mutate('exposure-status');
          },
        });
        if (mounted.current && !result.ok && result.error) {
          setCloudError(result.error);
          setCloudErrorDetail(result.errorDetail);
        }
      } else {
        closeOAuthAuthorizationWindow(reservedPopup);
      }
      if (mounted.current) await readiness.mutate();
    } catch (cause) {
      closeOAuthAuthorizationWindow(reservedPopup);
      if (mounted.current) {
        setCloudError('failed');
        setCloudErrorDetail(cause instanceof Error ? cause.message : '');
      }
    } finally {
      if (mounted.current) setDualStarting(false);
    }
  };
  const handleAddDirectP2pFromQr = async () => {
    setAddingDirectToQr(true);
    setError(null);
    try {
      const next = await startP2pLink({ autoStart: true });
      if (!mounted.current) return;
      if (next.state !== 'running' || next.binaryAvailable === false) {
        onClose();
        navigate('/settings/remote-access?tab=p2p-link');
        return;
      }
      void mutate('p2p-link-status', next, { revalidate: false });
      void mutate('exposure-status');
      await readiness.mutate();
      await create();
    } catch {
      if (!mounted.current) return;
      onClose();
      navigate('/settings/remote-access?tab=p2p-link');
    } finally {
      if (mounted.current) setAddingDirectToQr(false);
    }
  };
  const cloudTunnelConnecting = cloudPhase === 'provisioning'
    || cloudPhase === 'starting'
    || tunnelStatus.data?.state === 'connecting'
    || tunnelStatus.data?.state === 'reconnecting';
  const smartBusy = dualStarting || dualP2pState === 'starting' || cloudTunnelConnecting || cloudPhase === 'authorizing';
  const cloudFailed = !httpsReady && cloudPhase === 'idle' && !cloudTunnelConnecting && cloudError !== null;
  const anySmartFailed = cloudFailed || (!p2pReady && dualP2pState === 'failed');
  return <Dialog.Portal>
    <Dialog.Overlay className={cn('xopc-dialog-overlay fixed inset-0 bg-scrim', SETTINGS_SHELL_OVERLAY_Z)} />
    <Dialog.Content ref={setDialogContentEl} className={cn(WIZARD_DIALOG_CLASS, SETTINGS_SHELL_CONTENT_Z)}>
      <header className="flex shrink-0 items-center justify-between border-b border-edge-subtle px-6 py-3">
        {handleHeaderBack && !connected ? (
          <button
            type="button"
            className="-ml-2 inline-flex min-h-10 cursor-pointer items-center gap-1 rounded-lg px-2 text-sm font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            onClick={handleHeaderBack}
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
            <span>{f.back}</span>
          </button>
        ) : (
          <span className="text-lg font-semibold tracking-tight text-fg">xopc</span>
        )}
        <div className="flex items-center gap-2">
          {targetKind === 'mobile' ? <Popover.Root open={downloadOpen} onOpenChange={setDownloadOpen}>
            <Popover.Trigger asChild>
              <Button variant="ghost" className="min-h-10">
                <Download className="size-4" aria-hidden="true" />{copy.mobileDownloadAction}
              </Button>
            </Popover.Trigger>
            <Popover.Portal container={dialogContentEl ?? undefined}>
              <Popover.Content align="end" sideOffset={8} aria-label={copy.mobileDownloadAction} className={cn('w-[min(26rem,calc(100vw-2rem))] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-y-contain touch-pan-y rounded-xl border border-edge bg-surface-overlay p-6 sm:p-7 shadow-elevated', SETTINGS_SHELL_MODAL_POPOVER_Z)}>
                <p className="text-base font-semibold text-fg">{copy.mobileDownloadAction}</p>
                <div className="my-6 flex justify-center">
                  {appDownloadQr.data ? <img src={appDownloadQr.data} alt={copy.mobileDownloadQrAlt} width={216} height={216} className="size-[216px] max-w-full rounded-lg bg-white" /> : appDownloadQr.error ? <p role="status" className="text-sm text-warning">{f.qrFailed}</p> : <Skeleton className="size-[216px] max-w-full" />}
                </div>
                <p className="mt-3 text-sm leading-6 text-fg-muted">{copy.mobileDownloadHint}</p>
                <Button variant="secondary" className="mt-5 w-full" onClick={() => void openExternalHttpLink(mobileDownloadUrl)}>
                  <ExternalLink className="size-4" aria-hidden="true" />{copy.mobileDownload}
                </Button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root> : null}
          <button type="button" className="flex size-10 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" aria-label={f.cancel} onClick={onClose}><X className="size-4" aria-hidden="true" /></button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-8 py-7">
        {connected ? <CheckCircle2 className="mb-5 size-7 text-success" /> : null}
        {needsRouteSetup && !alternative ? (
          <div className="mb-4 flex flex-wrap items-center gap-1.5 text-xs font-medium" aria-label={copy.stepOne}>
            <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-accent-fg">{copy.stepSetupRoute}</span>
            <ChevronRight className="size-3.5 text-fg-subtle" aria-hidden="true" />
            <span className="rounded-full bg-surface-hover px-2.5 py-0.5 text-fg-muted">
              {targetKind === 'mobile' ? copy.stepMobileScan : copy.stepBrowserInvite}
            </span>
          </div>
        ) : null}
        <div className="flex items-start justify-between gap-3">
          <Dialog.Title className="text-xl font-semibold tracking-tight text-fg">{title}</Dialog.Title>
          {showingMobilePairing && !qr.error ? (
            <button
              type="button"
              aria-label={effectiveMobilePairView === 'qr' ? copy.switchToLinkAria : copy.switchToQrAria}
              aria-pressed={effectiveMobilePairView === 'link'}
              onClick={() => setMobilePairView((prev) => (prev === 'qr' ? 'link' : 'qr'))}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {effectiveMobilePairView === 'qr' ? (
                <>
                  <Link2 className="size-3.5" aria-hidden="true" />
                  <span>{copy.switchToLink}</span>
                </>
              ) : (
                <>
                  <QrCode className="size-3.5" aria-hidden="true" />
                  <span>{copy.switchToQr}</span>
                </>
              )}
            </button>
          ) : null}
        </div>
        <Dialog.Description className="mt-2 text-sm leading-relaxed text-fg-muted">
          {!started
            ? preparationHint
            : connected
              ? targetCopy.successHint
              : credentialsCommitted
                ? f.waitingForDevice
                : request
                  ? request.displayName
                  : showingMobilePairing
                    ? (effectiveMobilePairView === 'link' ? copy.linkCardHint : targetCopy.connectHint)
                    : setup
                      ? targetCopy.connectHint
                      : needsRouteSetup
                        ? routeSetupDescription
                        : f.intro}
        </Dialog.Description>
        {errorMessage ? <p role="alert" className="mt-4 text-sm text-danger">{errorMessage}</p> : null}
        {started && readiness.error ? <p role="alert" className="mt-4 text-sm text-danger">{f.readinessFailed}</p> : null}
        {started && status.error ? <p role="status" className="mt-4 text-sm text-warning">{f.statusUnavailable}</p> : null}
        {!started ? <div className="mt-7">
          <Button variant="secondary" className="w-full" disabled={busy} onClick={() => void downloadExtension()}>
            <Download className="size-4" />{copy.browserDownload}
          </Button>
          <ol className="mt-5 space-y-3 text-sm leading-6 text-fg-muted">
            <li><span className="mr-2 text-fg-subtle">1.</span>{copy.browserInstallStep1}</li>
            <li><span className="mr-2 text-fg-subtle">2.</span>{copy.browserInstallStep2}</li>
            <li><span className="mr-2 text-fg-subtle">3.</span>{copy.browserInstallStep3}</li>
          </ol>
          <button type="button" className="mt-5 inline-flex items-center gap-1 text-xs text-accent hover:underline" onClick={() => void openExternalHttpLink(browserDocsUrl)}>
            {copy.browserInstallHelp}<ExternalLink className="size-3" />
          </button>
        </div> : !readiness.data ? <div className="mt-8 space-y-4"><Skeleton className="h-5 w-3/4" /><Skeleton className="h-40 w-full" /></div> :
          connected ? <>
            {background.data ? <label className="mt-8 flex items-center justify-between gap-4 border-y border-edge-subtle py-5 text-sm text-fg">
              {copy.background}<input type="checkbox" role="switch" aria-checked={background.data.runInBackground ?? false} disabled={!background.data.backgroundSupported} checked={background.data.runInBackground ?? false} className="size-5 accent-accent"
                onChange={e => { void window.electronAPI!.system!.setBehavior({ runInBackground: e.target.checked }).then(result => background.mutate(result.behavior)).catch(() => setError('background')); }} />
            </label> : null}
            <p className="mt-4 text-xs text-fg-muted">{copy.sleep}</p>
          </> : ended || expired ? <div className="mt-10 space-y-5"><p className="text-sm text-fg-muted">{expired || request?.status === 'expired' ? f.expired : f.declined}</p><Button variant="primary" onClick={() => void create()} disabled={busy}>{f.refresh}</Button></div> :
          request ? <>
            <p className="mt-2 text-xs text-fg-muted">{f.scope}</p>
            <p className="mt-10 font-mono text-4xl tracking-[0.16em] text-fg" aria-live="polite">{request.confirmationCode.slice(0, 3)} {request.confirmationCode.slice(3)}</p>
            <p className="mt-3 text-xs text-fg-muted">{f.compare}</p>
            <details className="mt-6 text-xs text-fg-muted"><summary className="cursor-pointer py-2">{f.access}</summary><p>{f.accessHint}</p></details>
          </> : setup?.targetKind === 'mobile' ? <>
            <MobilePairingCodeStage
              mode={effectiveMobilePairView}
              invitation={mobileInvitation}
              qrData={qr.data}
              qrError={Boolean(qr.error)}
              expiryLabel={expiryLabel}
              expiresSoon={expiresSoon}
              onSwitchToLink={() => setMobilePairView('link')}
            />
            <MobilePairingRoutes
              routes={setup.routes}
              p2p={Boolean(setup.universalLinkV5)}
              addingDirectP2p={addingDirectToQr}
              onAddPublicFallback={setup.routes.length === 0 ? () => void handleAddPublicFallbackFromQr() : undefined}
              onAddDirectP2p={!setup.universalLinkV5 ? () => void handleAddDirectP2pFromQr() : undefined}
            />
          </> : setup ? <>
            <ol className="mt-7 space-y-2 text-sm leading-6 text-fg-muted">
              <li><span className="mr-2 text-fg-subtle">1.</span>{copy.browserConnectStep1}</li>
              <li><span className="mr-2 text-fg-subtle">2.</span>{copy.browserConnectStep2}</li>
              <li><span className="mr-2 text-fg-subtle">3.</span>{copy.browserConnectStep3}</li>
            </ol>
            <div className="mt-6"><CopyTextRow text={setup.browserInvitation} labels={{ copy: copy.copy, copied: copy.copied, copyFailed: m.clipboard.copyFailed }} /></div>
            <p className="mt-3 text-center text-xs text-fg-muted">{setup.expiresAt - serverNow < 60_000 ? `${Math.max(0, Math.ceil((setup.expiresAt - serverNow) / 1000))}s` : f.valid}</p>
          </> : readyToCreateSetup ? <div className="mt-8"><Skeleton className="mx-auto size-[216px]" /></div> :
          <div className="mt-6 flex flex-1 flex-col">
            {alternative === 'cloud' ? (
              <DevicePairingRouteSetup hideHint onEnabled={() => void readiness.mutate()} />
            ) : alternative === 'tailscale' ? (
              <TailscaleServeSection embedded />
            ) : alternative === 'https' ? (
              <ReverseProxySection />
            ) : alternative === 'choices' ? (
              <div className="flex flex-col gap-3">
                {targetKind === 'mobile' ? (
                  <DeviceChoice
                    icon={Globe}
                    title={copy.cloudOptionTitle}
                    hint={copy.cloudOptionHint}
                    onClick={() => setAlternative('cloud')}
                  />
                ) : null}
                <DeviceChoice
                  icon={Network}
                  title={copy.tailscaleOptionTitle}
                  hint={copy.tailscaleOptionHint}
                  onClick={() => setAlternative('tailscale')}
                />
                <DeviceChoice
                  icon={Link2}
                  title={copy.httpsOptionTitle}
                  hint={copy.httpsOptionHint}
                  onClick={() => setAlternative('https')}
                />
              </div>
            ) : targetKind === 'mobile' ? (
              <div className="space-y-3">
                <div className="rounded-xl border border-edge-subtle bg-surface-grouped p-4">
                  <div className="flex items-start gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg">
                      <Wifi className="size-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-fg">{copy.directMethodTitle}</p>
                        <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
                          {m.remoteAccess.guide.recommended}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-5 text-fg-muted">{m.remoteAccess.p2pLink.wizardHint}</p>
                    </div>
                  </div>
                  <div className="mt-4 space-y-2.5 border-t border-edge-subtle pt-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-fg">{copy.dualChannel.directLabel}</p>
                        <p className="text-xs text-fg-muted">{copy.dualChannel.directHint}</p>
                      </div>
                      <span className={cn(
                        'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
                        p2pReady
                          ? 'bg-success-soft text-success-fg'
                          : dualP2pState === 'failed'
                            ? 'bg-danger-soft text-danger-fg'
                            : 'bg-surface-hover text-fg-muted',
                      )}>
                        {p2pReady ? <CheckCircle2 className="size-3.5" aria-hidden="true" /> : dualP2pState === 'starting' ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                        {p2pReady
                          ? copy.dualChannel.statusReady
                          : dualP2pState === 'starting'
                            ? copy.dualChannel.statusStarting
                            : dualP2pState === 'unavailable'
                              ? copy.dualChannel.statusUnavailable
                              : dualP2pState === 'failed'
                                ? copy.dualChannel.statusFailed
                                : copy.dualChannel.statusPending}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3 border-t border-edge-subtle pt-2.5">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-fg">{copy.dualChannel.tunnelLabel}</p>
                        <p className="text-xs text-fg-muted">{copy.dualChannel.tunnelHint}</p>
                      </div>
                      <span className={cn(
                        'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
                        httpsReady
                          ? 'bg-success-soft text-success-fg'
                          : cloudFailed
                            ? 'bg-danger-soft text-danger-fg'
                            : 'bg-surface-hover text-fg-muted',
                      )}>
                        {httpsReady
                          ? <CheckCircle2 className="size-3.5" aria-hidden="true" />
                          : (cloudTunnelConnecting || cloudPhase === 'authorizing')
                            ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                            : null}
                        {httpsReady
                          ? copy.dualChannel.statusReady
                          : cloudPhase === 'authorizing'
                            ? copy.dualChannel.statusAuthorizing
                            : cloudTunnelConnecting
                              ? copy.dualChannel.statusStarting
                              : cloudFailed
                                ? copy.dualChannel.statusFailed
                                : copy.dualChannel.statusPending}
                      </span>
                    </div>
                  </div>
                  {tunnelStatus.data?.consentRequired && !httpsReady ? (
                    <div className="mt-3 border-t border-edge-subtle pt-3 text-xs text-fg-muted">
                      <p>{copy.dualChannel.consentNote}</p>
                      <details className="group mt-1.5">
                        <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-medium text-fg-subtle hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
                          <span>{f.details}</span>
                          <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
                        </summary>
                        <ul className="mt-2 list-disc space-y-1 pl-4 leading-5">
                          {[m.tunnelSettings.consentBullet1, m.tunnelSettings.consentBullet2, m.tunnelSettings.consentBullet3].map((line) => (
                            <li key={line}>{line}</li>
                          ))}
                        </ul>
                      </details>
                    </div>
                  ) : null}
                </div>
                {cloudAuthUrl && cloudPhase === 'authorizing' ? (
                  <a
                    href={cloudAuthUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-9 items-center gap-1 text-xs font-medium text-accent-fg hover:underline"
                  >
                    {f.openAuthorization}
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </a>
                ) : null}
                {cloudFailed && cloudError === 'key-limit' ? (
                  <div role="alert" className="rounded-xl bg-warning-soft p-3.5">
                    <p className="text-xs font-medium text-warning-fg">{f.routeKeyLimitTitle}</p>
                    <p className="mt-1 text-xs leading-5 text-fg-muted">{f.routeKeyLimitHint}</p>
                    <Button
                      variant="secondary"
                      className="mt-2.5 h-8 px-3 text-xs"
                      onClick={() => void openExternalHttpLink(TUNNEL_CONSOLE_REGISTRATION_KEY_URL)}
                    >
                      {f.manageTunnelKeys}
                      <ExternalLink className="size-3" aria-hidden="true" />
                    </Button>
                  </div>
                ) : cloudFailed ? (
                  <div role="alert" className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-xs text-danger-fg">
                    <p>
                      {p2pReady
                        ? copy.dualChannel.partialHint
                        : cloudError === 'registration-rejected'
                          ? f.routeAuthorizationRequired
                          : cloudError === 'recovery-rejected'
                            ? f.routeRecoveryRequired
                            : f.routeSetupFailed}
                    </p>
                    {cloudErrorDetail ? (
                      <details className="mt-1.5 text-fg-muted">
                        <summary className="cursor-pointer py-0.5">{f.details}</summary>
                        <p className="mt-1 break-words whitespace-pre-wrap">{cloudErrorDetail}</p>
                      </details>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <>
                <DevicePairingRouteSetup onEnabled={() => void readiness.mutate()} />
                <Button variant="ghost" className="mt-3 w-full text-fg-muted" onClick={() => setAlternative('choices')}>
                  {f.existing}
                </Button>
              </>
            )}
          </div>}
      </div>
      {isMobileSmartSetup ? (
        <footer className="shrink-0 space-y-2 border-t border-edge-subtle px-8 py-5">
          <Button
            className="w-full"
            variant="primary"
            disabled={smartBusy}
            onClick={() => void enableSmartConnection()}
          >
            {smartBusy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
            {cloudPhase === 'authorizing'
              ? f.authorizing
              : smartBusy
                ? m.remoteAccess.p2pLink.enabling
                : anySmartFailed
                  ? f.retry
                  : hasOneChannelReady
                    ? copy.dualChannel.upgradeAction
                    : copy.dualChannel.enableAction}
          </Button>
          {targetReady ? (
            <Button
              variant="ghost"
              className="w-full text-fg-muted"
              onClick={() => setDualChannelSkipped(true)}
            >
              {copy.dualChannel.skipWaitAndScan}
            </Button>
          ) : (
            <Button
              variant="ghost"
              className="w-full text-fg-muted"
              disabled={smartBusy}
              onClick={() => setAlternative('choices')}
            >
              {f.existing}
            </Button>
          )}
        </footer>
      ) : !started || readiness.error || connected || request?.status === 'pending' || error === 'create' || error === 'decision' ? <footer className="shrink-0 px-8 pb-6">
        {!started ? <Button className="w-full" variant="primary" onClick={() => { setError(null); setStarted(true); }}>{copy.browserReady}</Button> : connected ? <Button className="w-full" variant="primary" onClick={onClose}>{f.done}</Button> : request?.status === 'pending' ? <div className="flex flex-col gap-2">
          <Button className="w-full" variant="primary" disabled={busy} onClick={() => void decide('approve')}>{f.allow}</Button>
          <Button className="w-full" variant="ghost" disabled={busy} onClick={() => void decide('reject')}>{f.cancel}</Button>
        </div> : readiness.error ? <Button className="w-full" variant="primary" onClick={() => void readiness.mutate()}>{f.retry}</Button>
          : <Button className="w-full" variant="primary" disabled={busy} onClick={() => void create()}>{f.retry}</Button>}
      </footer> : null}
    </Dialog.Content>
  </Dialog.Portal>;
}
