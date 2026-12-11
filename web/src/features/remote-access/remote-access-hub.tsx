import { ArrowRight, Globe, Laptop, Server, Shield, Smartphone, Terminal } from 'lucide-react';
import { useCallback, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { PageTabs, type PageTabItem } from '@/components/ui/page-tabs';
import { DEVICE_PAIRING_READINESS_KEY, fetchDevicePairingReadiness } from '@/features/endpoint-tools/device-access-api';
import { DevicePairingWizard } from '@/features/endpoint-tools/device-pairing-wizard';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import { P2pLinkSection } from '@/features/remote-access/p2p-link-section';
import { fetchExposureStatus } from '@/features/remote-access/remote-access-api';
import { RemoteAccessDocsLink } from '@/features/remote-access/remote-access-docs-link';
import { RemoteAccessGuideTab } from '@/features/remote-access/remote-access-guide-tab';
import { RemoteAccessLanTab } from '@/features/remote-access/remote-access-lan-tab';
import { RemoteAccessSshTab } from '@/features/remote-access/remote-access-ssh-tab';
import {
  isSecondaryRemoteAccessTab,
  parseRemoteAccessTab,
  PRIMARY_REMOTE_ACCESS_TABS,
  SECONDARY_REMOTE_ACCESS_TABS,
  toPrimaryRemoteAccessTab,
  type PrimaryRemoteAccessTabId,
  type RemoteAccessTabId,
  type SecondaryRemoteAccessTabId,
} from '@/features/remote-access/remote-access-tabs';
import { ReverseProxySection } from '@/features/remote-access/reverse-proxy-section';
import { TailscaleServeSection } from '@/features/remote-access/tailscale-serve-section';
import { TunnelSettingsPanel } from '@/features/tunnel/tunnel-settings';
import {
  SettingsPageFrame,
  SettingsPageHeader,
  SettingsTabPanel,
} from '@/features/settings/settings-page-layout';
import type { RemoteAccessDocsSection } from '@/navigation';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useShowAdvancedSettings } from '@/stores/settings-mode-store';

function tabLabel(ra: ReturnType<typeof messages>['remoteAccess'], tab: RemoteAccessTabId): string {
  return ra.tabs[tab];
}

function tabDocsSection(tab: RemoteAccessTabId): RemoteAccessDocsSection | undefined {
  switch (tab) {
    case 'tailscale':
      return 'tailscale-serve';
    case 'public':
      return 'public-tunnel';
    case 'reverse-proxy':
      return 'reverse-proxy';
    case 'ssh':
      return 'ssh-tunnel';
    case 'lan':
      return 'lan';
    default:
      return undefined;
  }
}

function secondaryMethodIcon(tab: SecondaryRemoteAccessTabId) {
  switch (tab) {
    case 'tailscale':
      return Globe;
    case 'lan':
      return Server;
    case 'reverse-proxy':
      return Shield;
    case 'ssh':
      return Terminal;
  }
}

function OtherMethodsPanel({
  activeMethod,
  showAdvanced,
  onSelectMethod,
}: {
  activeMethod: SecondaryRemoteAccessTabId;
  showAdvanced: boolean;
  onSelectMethod: (tab: SecondaryRemoteAccessTabId) => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const ra = messages(language).remoteAccess;
  const hasToken = Boolean(useGatewayStore((s) => s.conversationId));
  const { data: exposure } = useSWR(hasToken ? 'exposure-status' : null, fetchExposureStatus, {
    refreshInterval: 30_000,
  });
  const config = useGatewayConfigSwr(hasToken);
  const gatewayConfig = config.data?.payload?.config;
  const reverseProxyActive = Boolean(
    gatewayConfig
    && typeof gatewayConfig === 'object'
    && !Array.isArray(gatewayConfig)
    && (gatewayConfig as { gateway?: { publicUrl?: unknown } }).gateway?.publicUrl,
  );
  const tailscaleActive = exposure?.tailscale.active === true;

  const visibleMethods = SECONDARY_REMOTE_ACCESS_TABS.filter(
    (tab) => showAdvanced || (tab !== 'ssh' && tab !== 'reverse-proxy') || tab === activeMethod,
  );

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div
        role="tablist"
        aria-label={ra.quickConnect.moreTabAria}
        className="flex flex-wrap gap-1.5 rounded-xl bg-surface-hover/25 p-1"
      >
        {visibleMethods.map((method) => {
          const Icon = secondaryMethodIcon(method);
          const selected = method === activeMethod;
          const active = (method === 'tailscale' && tailscaleActive) || (method === 'reverse-proxy' && reverseProxyActive);
          return (
            <button
              key={method}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onSelectMethod(method)}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                selected
                  ? 'bg-surface-base text-fg shadow-surface'
                  : 'text-fg-muted hover:bg-surface-hover/50 hover:text-fg',
              )}
            >
              <Icon className="size-3.5" aria-hidden />
              <span>{tabLabel(ra, method)}</span>
              {active ? <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden /> : null}
            </button>
          );
        })}
      </div>

      {activeMethod === 'tailscale' ? (
        <TailscaleServeSection embedded showConnectionGuide />
      ) : activeMethod === 'lan' ? (
        <RemoteAccessLanTab />
      ) : activeMethod === 'reverse-proxy' ? (
        <ReverseProxySection showConnectionGuide />
      ) : (
        <RemoteAccessSshTab />
      )}
    </div>
  );
}

function RemoteAccessTabPanel({
  tab,
  showAdvanced,
  onOpenTab,
  onStartDualChannelPairing,
  onStartQuickPairing,
}: {
  tab: RemoteAccessTabId;
  showAdvanced: boolean;
  onOpenTab: (tab: RemoteAccessTabId) => void;
  onStartDualChannelPairing: () => void;
  onStartQuickPairing: () => void;
}) {
  switch (tab) {
    case 'guide':
      return (
        <RemoteAccessGuideTab
          onOpenTab={onOpenTab}
          onStartDualChannelPairing={onStartDualChannelPairing}
          onStartQuickPairing={onStartQuickPairing}
        />
      );
    case 'p2p-link':
      return <P2pLinkSection showConnectionGuide onPairMobile={onStartQuickPairing} />;
    case 'public':
      return <TunnelSettingsPanel embedded />;
    case 'more':
    case 'tailscale':
    case 'reverse-proxy':
    case 'ssh':
    case 'lan': {
      const secondaryMethod: SecondaryRemoteAccessTabId = isSecondaryRemoteAccessTab(tab) ? tab : 'tailscale';
      return (
        <OtherMethodsPanel
          activeMethod={secondaryMethod}
          showAdvanced={showAdvanced}
          onSelectMethod={onOpenTab}
        />
      );
    }
  }
}

export function RemoteAccessHub() {
  const navigate = useNavigate();
  const language = useLocaleStore((s) => s.language);
  const ra = messages(language).remoteAccess;
  const hasToken = Boolean(useGatewayStore((s) => s.conversationId));
  const [searchParams, setSearchParams] = useSearchParams();
  const [pairingWizardState, setPairingWizardState] = useState<{ open: boolean; preferDualChannel: boolean }>({
    open: false,
    preferDualChannel: true,
  });

  const showAdvanced = useShowAdvancedSettings();
  const activeTab = parseRemoteAccessTab(searchParams.get('tab'));
  const activePrimaryTab = toPrimaryRemoteAccessTab(activeTab);
  const pairingIntent = searchParams.get('intent') === 'mobile-pairing';
  const hasPairingGuide =
    activeTab === 'guide'
    || activeTab === 'p2p-link'
    || activeTab === 'tailscale'
    || activeTab === 'public'
    || activeTab === 'reverse-proxy';
  const pairingReadiness = useSWR(
    hasToken && pairingIntent && !hasPairingGuide ? DEVICE_PAIRING_READINESS_KEY : null,
    fetchDevicePairingReadiness,
    { refreshInterval: 2_000 },
  );

  const setActiveTab = useCallback(
    (tab: RemoteAccessTabId) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (tab === 'guide') next.delete('tab');
          else next.set('tab', tab);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const handlePrimaryTabChange = useCallback(
    (primaryTab: PrimaryRemoteAccessTabId) => {
      if (primaryTab === 'more') {
        setActiveTab(isSecondaryRemoteAccessTab(activeTab) ? activeTab : 'tailscale');
        return;
      }
      setActiveTab(primaryTab);
    },
    [activeTab, setActiveTab],
  );

  const tabItems: PageTabItem<PrimaryRemoteAccessTabId>[] = PRIMARY_REMOTE_ACCESS_TABS.map((tab) => ({
    id: tab,
    label: tabLabel(ra, tab),
  }));

  return (
    <SettingsPageFrame>
      <SettingsPageHeader
        title={ra.pageTitle}
        subtitle={ra.pageSubtitle}
        meta={
          <RemoteAccessDocsLink
            language={language}
            label={ra.docsLink}
            section={tabDocsSection(activeTab)}
            className="mt-1"
          />
        }
        actions={hasToken ? (
          <Button asChild>
            <Link to="/settings/devices"><Laptop className="size-4" aria-hidden />{ra.connection.manageDevices}</Link>
          </Button>
        ) : undefined}
      />

      {!hasToken ? (
        <p className="text-sm text-fg-muted">{ra.guide.needToken}</p>
      ) : (
        <>
          {pairingIntent && !hasPairingGuide ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-accent-soft px-4 py-3">
              <div className="flex min-w-0 items-start gap-3">
                <Smartphone className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
                <div>
                  <p className="text-sm font-medium text-fg">{ra.mobilePairingFlow.title}</p>
                  <p className="mt-0.5 text-xs text-fg-muted">
                    {pairingReadiness.data?.ready
                      ? ra.mobilePairingFlow.ready
                      : ra.mobilePairingFlow.hint}
                  </p>
                </div>
              </div>
              <Button
                variant="primary"
                disabled={!pairingReadiness.data?.ready}
                onClick={() => navigate('/settings/devices?startDevicePairing=mobile')}
              >
                {pairingReadiness.data?.ready
                  ? ra.mobilePairingFlow.continue
                  : ra.mobilePairingFlow.waiting}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            </div>
          ) : null}
          <PageTabs
            items={tabItems}
            activeTab={activePrimaryTab}
            onChange={handlePrimaryTabChange}
            ariaLabel={ra.tabsAria}
            tabIdPrefix="remote-access-tab"
            panelIdPrefix="remote-access-panel"
            scrollActiveIntoView
          />

          <SettingsTabPanel
            id={activePrimaryTab}
            activeTab={activePrimaryTab}
            tabIdPrefix="remote-access-tab"
            panelIdPrefix="remote-access-panel"
            title={tabLabel(ra, activePrimaryTab)}
            showHeading={false}
            framed={false}
          >
            <RemoteAccessTabPanel
              tab={activeTab}
              showAdvanced={showAdvanced}
              onOpenTab={setActiveTab}
              onStartDualChannelPairing={() => setPairingWizardState({ open: true, preferDualChannel: true })}
              onStartQuickPairing={() => setPairingWizardState({ open: true, preferDualChannel: false })}
            />
          </SettingsTabPanel>

          <DevicePairingWizard
            open={pairingWizardState.open}
            onOpenChange={(open) => setPairingWizardState((prev) => ({ ...prev, open }))}
            targetKind="mobile"
            preferDualChannel={pairingWizardState.preferDualChannel}
          />
        </>
      )}
    </SettingsPageFrame>
  );
}
