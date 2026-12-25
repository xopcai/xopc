// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import { startP2pLink } from '@/features/remote-access/remote-access-api';
import {
  cancelDevicePairingSetup,
  createDevicePairingSetup,
  fetchDevicePairingReadiness,
  fetchDevicePairingSetup,
  type DevicePairingReadiness,
} from '../device-access-api';
import {
  fetchBrowserExtensionStatus,
  installBrowserExtension,
  openBrowserExtension,
} from '@/features/settings/browser/browser-control-api';
import { DevicePairingWizard } from '../device-pairing-wizard';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { encodeMobilePairQr } from '@/features/remote-access/mobile-pair-qr';
import {
  fetchTunnelStatus,
  patchTunnelConfig,
  recordTunnelConsent,
  startTunnel,
} from '@/features/remote-access/tunnel-api';

vi.mock('../device-access-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../device-access-api')>(),
  fetchDevicePairingReadiness: vi.fn(),
  fetchDevicePairingSetup: vi.fn().mockResolvedValue({ request: null, serverTime: Date.now() }),
  createDevicePairingSetup: vi.fn(),
  cancelDevicePairingSetup: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/features/settings/browser/browser-control-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/settings/browser/browser-control-api')>(),
  fetchBrowserExtensionStatus: vi.fn(),
  installBrowserExtension: vi.fn(),
  openBrowserExtension: vi.fn(),
}));

vi.mock('../device-pairing-route-setup', () => ({
  DevicePairingRouteSetup: () => <div data-testid="route-setup-mock" />,
}));

vi.mock('@/features/remote-access/mobile-pair-qr', () => ({
  encodeMobilePairQr: vi.fn().mockResolvedValue('data:image/png;base64,abc'),
}));

vi.mock('@/lib/copy-to-clipboard', () => ({
  copyTextToClipboard: vi.fn().mockResolvedValue(true),
  selectInputText: vi.fn(),
}));

vi.mock('@/features/remote-access/remote-access-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/remote-access/remote-access-api')>(),
  startP2pLink: vi.fn(),
}));

vi.mock('@/features/remote-access/tunnel-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/remote-access/tunnel-api')>(),
  fetchTunnelStatus: vi.fn().mockResolvedValue({
    enabled: false,
    state: 'disconnected',
    subdomain: null,
    publicUrl: null,
    connectedSince: null,
    frpcPid: null,
    lastHeartbeatAt: null,
    lastError: null,
    consentRequired: true,
    registrationSecret: { configured: true, source: 'config' },
    config: { autoStart: false, brokerUrl: 'https://broker.example.com' },
  }),
  recordTunnelConsent: vi.fn().mockResolvedValue(undefined),
  startTunnel: vi.fn().mockResolvedValue({ publicUrl: 'https://demo.frp.xopc.ai', subdomain: 'demo' }),
  patchTunnelConfig: vi.fn().mockResolvedValue(undefined),
  provisionTunnelRegistrationKey: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/features/settings/oauth-authorization-window', () => ({
  reserveOAuthAuthorizationWindow: vi.fn(() => null),
  closeOAuthAuthorizationWindow: vi.fn(),
  openOAuthAuthorizationUrl: vi.fn(),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function renderWizard(readiness: DevicePairingReadiness, targetKind?: 'mobile') {
  vi.mocked(fetchDevicePairingReadiness).mockResolvedValue(readiness);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
          <DevicePairingWizard open onOpenChange={() => {}} targetKind={targetKind} />
        </SWRConfig>
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(async () => {
  act(() => root?.unmount());
  // Radix restores focus on the next timer tick after the dialog unmounts.
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  container?.remove();
  vi.clearAllMocks();
});

describe('DevicePairingWizard chooser & state awareness', () => {
  it('uses the v5 invitation and lists XOPC Link first while HTTPS is also configured', async () => {
    const routes: DevicePairingReadiness['routes'] = [
      { id: 'public', kind: 'xopc-secure-link', url: 'https://gateway.frp.xopc.ai' },
    ];
    const universalLinkV5 = 'https://link.xopc.ai/c#v5';
    vi.mocked(createDevicePairingSetup).mockResolvedValueOnce({
      kind: 'ready',
      setup: { id: 'p2p-setup', targetKind: 'mobile', universalLink: 'https://link.xopc.ai/c#v4',
        universalLinkV5, expiresAt: Date.now() + 600_000, routes },
    });

    await renderWizard({ protocolVersion: 3, ready: true, routes }, 'mobile');

    expect(encodeMobilePairQr).toHaveBeenCalledWith(universalLinkV5);
    const m = messages(useLocaleStore.getState().language);
    const routeSection = document.body.querySelector('section[aria-label="' + m.endpointToolsSettings.deviceAccess.mobileRoutes.title + '"]');
    expect(routeSection?.textContent).toContain(m.endpointToolsSettings.deviceAccess.mobileRoutes.dualChannelBadge);
    expect(routeSection?.querySelector('details')?.textContent).toContain(m.endpointToolsSettings.deviceAccess.dualChannel.directLabel);
    expect(routeSection?.querySelector('details')?.textContent).toContain(routes[0].url);
  });

  it('does not enter an infinite setup loop for remote Chrome when only P2P is active', async () => {
    await renderWizard({
      protocolVersion: 3,
      ready: true,
      mobileReady: true,
      browserReady: false,
      routes: [],
      devices: {
        mobileCount: 0,
        mobileOnlineCount: 0,
        localBrowserConnected: true,
        browserConnectedCount: 1,
        remoteBrowserConnectedCount: 0,
      },
    });
    const copy = messages(useLocaleStore.getState().language).endpointToolsSettings.deviceAccess;
    const remoteBrowserBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.remoteBrowserTitle),
    );
    expect(remoteBrowserBtn).toBeDefined();
    await act(async () => {
      remoteBrowserBtn!.click();
      await Promise.resolve();
    });
    const continueBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.browserReady),
    );
    expect(continueBtn).toBeDefined();
    await act(async () => {
      continueBtn!.click();
      await Promise.resolve();
    });
    expect(createDevicePairingSetup).not.toHaveBeenCalled();
    expect(document.body.querySelector('[data-testid="route-setup-mock"]')).not.toBeNull();
  });

  it('offers Cloud connection, Tailscale, and Custom web address under other connection options for mobile', async () => {
    const m = messages(useLocaleStore.getState().language);
    const copy = m.endpointToolsSettings.deviceAccess;
    await renderWizard({ protocolVersion: 3, ready: false, mobileReady: false, browserReady: false, routes: [] }, 'mobile');
    // Default mobile route setup keeps a single focused Direct connection flow without rendering Cloud setup inline.
    expect(document.body.querySelector('[data-testid="route-setup-mock"]')).toBeNull();
    const existingBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.flow.existing),
    );
    expect(existingBtn).toBeDefined();
    await act(async () => {
      existingBtn!.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain(copy.otherOptionsTitle);
    expect(document.body.textContent).toContain(copy.cloudOptionTitle);
    expect(document.body.textContent).toContain(copy.tailscaleOptionTitle);
    expect(document.body.textContent).toContain(copy.httpsOptionTitle);

    const cloudBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.cloudOptionTitle),
    );
    expect(cloudBtn).toBeDefined();
    await act(async () => {
      cloudBtn!.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector('[data-testid="route-setup-mock"]')).not.toBeNull();

    // Header Back steps cleanly from Cloud setup -> Other options -> Direct connection.
    const backToChoices = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.trim() === copy.flow.back,
    );
    expect(backToChoices).toBeDefined();
    await act(async () => {
      backToChoices!.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain(copy.otherOptionsTitle);

    const backToDirect = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.trim() === copy.flow.back,
    );
    expect(backToDirect).toBeDefined();
    await act(async () => {
      backToDirect!.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain(copy.directMethodTitle);
  });

  it('describes the routes encoded in the mobile invitation in their attempted order', async () => {
    const copy = messages(useLocaleStore.getState().language).endpointToolsSettings.deviceAccess;
    const routes: DevicePairingReadiness['routes'] = [
      { id: 'public', kind: 'xopc-secure-link', url: 'https://gateway.frp.xopc.ai' },
      { id: 'tailnet', kind: 'tailscale', url: 'https://gateway.example.ts.net' },
      { id: 'proxy', kind: 'custom-https', url: 'https://proxy.example.com' },
    ];
    vi.mocked(createDevicePairingSetup).mockResolvedValueOnce({
      kind: 'ready',
      setup: { id: 'setup-mobile', targetKind: 'mobile', universalLink: 'https://link.xopc.ai/c#test', expiresAt: Date.now() + 600_000, routes },
    });

    await renderWizard({ protocolVersion: 3, ready: true, routes: [routes[2]] }, 'mobile');

    expect(fetchDevicePairingSetup).toHaveBeenCalledWith('setup-mobile');
    const routeSection = document.body.querySelector(`section[aria-label="${copy.mobileRoutes.title}"]`);
    expect(routeSection?.querySelector('p')?.textContent).toContain(copy.mobileRoutes.kind['xopc-secure-link']);
    expect(routeSection?.textContent).toContain(copy.mobileRoutes.first);
    expect(routeSection?.textContent).toContain(routes[0].url);
    const fallbackRows = [...routeSection?.querySelectorAll('li') ?? []];
    expect(fallbackRows.map((row) => row.textContent)).toEqual([
      expect.stringContaining(routes[1].url),
      expect.stringContaining(routes[2].url),
    ]);
    expect(routeSection?.querySelector('details')?.textContent).toContain(copy.mobileRoutes.tailscaleHint);
    expect(document.body.querySelector(`img[alt="${copy.qrAlt}"]`)).not.toBeNull();
  });

  it('shows the same-network instruction when Tailscale is the only mobile pairing route', async () => {
    const copy = messages(useLocaleStore.getState().language).endpointToolsSettings.deviceAccess;
    const routes: DevicePairingReadiness['routes'] = [{ id: 'tailnet', kind: 'tailscale', url: 'https://gateway.example.ts.net' }];
    vi.mocked(createDevicePairingSetup).mockResolvedValueOnce({
      kind: 'ready',
      setup: { id: 'tailnet-setup', targetKind: 'mobile', universalLink: 'https://link.xopc.ai/c#test', expiresAt: Date.now() + 600_000, routes },
    });

    await renderWizard({ protocolVersion: 3, ready: true, routes }, 'mobile');

    const routeSection = document.body.querySelector(`section[aria-label="${copy.mobileRoutes.title}"]`);
    expect(routeSection?.textContent).toContain(copy.mobileRoutes.tailscaleHint);
    expect(routeSection?.textContent).toContain(routes[0].url);
    expect(routeSection?.querySelector('details')).toBeNull();
  });

  it('prioritizes Phone, shows local Chrome second, and demotes remote Chrome when local Chrome is not connected', async () => {
    const copy = messages(useLocaleStore.getState().language).endpointToolsSettings.deviceAccess;
    await renderWizard({
      protocolVersion: 3,
      ready: false,
      routes: [],
      devices: {
        mobileCount: 0,
        mobileOnlineCount: 0,
        localBrowserConnected: false,
        browserConnectedCount: 0,
        remoteBrowserConnectedCount: 0,
      },
    });

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const text = dialog?.textContent ?? '';
    expect(text).toContain(copy.recommendedBadge);
    expect(text).toContain(copy.localBrowserTitle);
    expect(text).toContain(copy.remoteBrowserFooterAction);
    expect(text).not.toContain(copy.localBrowserConnected);

    // Phone card appears before local Chrome card.
    const mobileIdx = text.indexOf(copy.mobileTitle);
    const localIdx = text.indexOf(copy.localBrowserTitle);
    expect(mobileIdx).toBeGreaterThan(-1);
    expect(localIdx).toBeGreaterThan(mobileIdx);

    // Clicking Phone enters route setup with the 2-step indicator and a Back button.
    const phoneBtn = Array.from(dialog?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.includes(copy.mobileTitle),
    );
    expect(phoneBtn).toBeDefined();
    await act(async () => {
      phoneBtn?.click();
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain(copy.stepSetupRoute);
    expect(document.body.textContent).toContain(copy.stepMobileScan);
    expect(document.body.textContent).toContain(copy.directMethodTitle);
    expect(document.body.querySelector('[data-testid="route-setup-mock"]')).toBeNull();

    const backBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.trim() === copy.flow.back,
    );
    expect(backBtn).toBeDefined();
    await act(async () => {
      backBtn?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain(copy.chooseTitle);
    expect(createDevicePairingSetup).not.toHaveBeenCalled();
    expect(cancelDevicePairingSetup).not.toHaveBeenCalled();
  });

  it('demotes local Chrome into a quiet connected footer bar once local Chrome is connected', async () => {
    const copy = messages(useLocaleStore.getState().language).endpointToolsSettings.deviceAccess;
    await renderWizard({
      protocolVersion: 3,
      ready: true,
      routes: [{ id: 'r1', kind: 'xopc-secure-link', url: 'https://demo.frp.xopc.ai' }],
      devices: {
        mobileCount: 1,
        mobileOnlineCount: 1,
        localBrowserConnected: true,
        browserConnectedCount: 1,
        remoteBrowserConnectedCount: 0,
      },
    });

    const dialog = document.body.querySelector('[role="dialog"]');
    const text = dialog?.textContent ?? '';
    expect(text).toContain(copy.connectedCountBadge.replace('{{count}}', '1'));
    expect(text).toContain(copy.remoteBrowserTitle);
    expect(text).toContain(copy.localBrowserConnected);
    expect(text).toContain(copy.manageBrowser);
    expect(text).not.toContain(copy.recommendedBadge);
    expect(text).not.toContain(copy.remoteBrowserFooterAction);
  });

  it('completes local Chrome preparation and opening inside the modal without leaving the page', async () => {
    const copy = messages(useLocaleStore.getState().language).endpointToolsSettings.deviceAccess;
    vi.mocked(fetchBrowserExtensionStatus)
      .mockResolvedValueOnce({
        running: true,
        socketConnected: false,
        connected: false,
        localConnected: false,
        localManagementAvailable: true,
        driverKind: 'extension',
        protocolVersion: null,
        expectedProtocolVersion: 3,
        extensionVersion: null,
        artifacts: { installed: false, bundledAvailable: true, needsRefresh: false, nativeHost: { installed: false, manifestPaths: [] } },
      })
      .mockResolvedValue({
        running: true,
        socketConnected: false,
        connected: false,
        localConnected: false,
        localManagementAvailable: true,
        driverKind: 'extension',
        protocolVersion: null,
        expectedProtocolVersion: 3,
        extensionVersion: null,
        artifacts: {
          installed: true,
          bundledAvailable: true,
          extensionDir: '/tmp/xopc-ext',
          needsRefresh: false,
          nativeHost: { installed: true, manifestPaths: ['/tmp/host.json'] },
        },
      });
    vi.mocked(installBrowserExtension).mockResolvedValue({
      ok: true,
      payload: {
        extensionDir: '/tmp/xopc-ext',
        xopcVersion: '1.0.0',
        copied: true,
        nativeHost: { installed: true, manifestPaths: ['/tmp/host.json'] },
        doctor: { installed: true, bundledAvailable: true, needsRefresh: false },
      },
    });
    vi.mocked(openBrowserExtension).mockResolvedValue({ ok: true, payload: { extensionDir: '/tmp/xopc-ext', browser: 'chrome' } });

    await renderWizard({
      protocolVersion: 3,
      ready: false,
      routes: [],
      devices: {
        mobileCount: 0,
        mobileOnlineCount: 0,
        localBrowserConnected: false,
        browserConnectedCount: 0,
        remoteBrowserConnectedCount: 0,
      },
    });

    const localChromeBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.localBrowserTitle),
    );
    expect(localChromeBtn).toBeDefined();
    await act(async () => {
      localChromeBtn?.click();
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain(copy.localBrowserFlowTitle);
    const prepareBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.localBrowserPrepareAction),
    );
    expect(prepareBtn).toBeDefined();
    await act(async () => {
      prepareBtn?.click();
      await Promise.resolve();
    });
    expect(installBrowserExtension).toHaveBeenCalledWith(false);

    const openChromeBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.localBrowserOpenChrome),
    );
    expect(openChromeBtn).toBeDefined();
    await act(async () => {
      openChromeBtn?.click();
      await Promise.resolve();
    });
    expect(openBrowserExtension).toHaveBeenCalledWith('chrome');
    expect(document.body.textContent).toContain(copy.localBrowserOpenedNotice);
  });

  it('guides remote console sessions to one-time invitation when local Chrome management is unavailable', async () => {
    const copy = messages(useLocaleStore.getState().language).endpointToolsSettings.deviceAccess;
    vi.mocked(fetchBrowserExtensionStatus).mockResolvedValue({
      running: true,
      socketConnected: false,
      connected: false,
      localConnected: false,
      localManagementAvailable: false,
      driverKind: 'extension',
      protocolVersion: null,
      expectedProtocolVersion: 3,
      extensionVersion: null,
    });

    await renderWizard({
      protocolVersion: 3,
      ready: true,
      routes: [{ id: 'r1', kind: 'xopc-secure-link', url: 'https://demo.frp.xopc.ai' }],
      devices: {
        mobileCount: 0,
        mobileOnlineCount: 0,
        localBrowserConnected: false,
        browserConnectedCount: 0,
        remoteBrowserConnectedCount: 0,
      },
    });

    const localChromeBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.localBrowserTitle),
    );
    await act(async () => {
      localChromeBtn?.click();
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain(copy.localBrowserRemoteOnlyHint);
    const switchBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.localBrowserSwitchRemote),
    );
    expect(switchBtn).toBeDefined();
    await act(async () => {
      switchBtn?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain(copy.browserPrepareTitle);
  });

  it('enables both local direct and cloud connection in 1 click and advances straight to dual-channel QR generation', async () => {
    const m = messages(useLocaleStore.getState().language);
    const copy = m.endpointToolsSettings.deviceAccess;
    const routes: DevicePairingReadiness['routes'] = [
      { id: 'public', kind: 'xopc-secure-link', url: 'https://demo.frp.xopc.ai' },
    ];
    vi.mocked(fetchDevicePairingReadiness)
      .mockResolvedValueOnce({
        protocolVersion: 3,
        ready: false,
        mobileReady: false,
        browserReady: false,
        routes: [],
        p2pLink: { active: false, endpointId: null, relayUrls: [], discoveryUrl: null },
      })
      .mockResolvedValue({
        protocolVersion: 3,
        ready: true,
        mobileReady: true,
        browserReady: false,
        routes,
        p2pLink: { active: true, endpointId: 'ab'.repeat(32), relayUrls: ['https://relay.xopc.ai/'], discoveryUrl: null },
      });
    vi.mocked(startP2pLink).mockResolvedValueOnce({
      enabled: true,
      state: 'running',
      endpointId: 'ab'.repeat(32),
      relayUrls: ['https://relay.xopc.ai/'],
      discoveryUrl: 'https://discovery.xopc.ai/pkarr',
      disableRelays: false,
      pid: 4321,
      startedAt: new Date().toISOString(),
      lastError: null,
      allowedPeerCount: 0,
      activePeers: [],
      binaryAvailable: true,
      config: {
        autoStart: true,
        relayUrls: ['https://relay.xopc.ai/'],
        discoveryUrl: 'https://discovery.xopc.ai/pkarr',
        disableRelays: false,
      },
    });
    const universalLinkV5 = 'https://link.xopc.ai/c#v5-oneclick';
    vi.mocked(createDevicePairingSetup).mockResolvedValueOnce({
      kind: 'ready',
      setup: {
        id: 'p2p-oneclick-setup',
        targetKind: 'mobile',
        universalLink: universalLinkV5,
        universalLinkV5,
        expiresAt: Date.now() + 600_000,
        routes,
      },
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <DevicePairingWizard open onOpenChange={() => {}} targetKind="mobile" />
          </SWRConfig>
        </MemoryRouter>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const dialog = document.body.querySelector('[role="dialog"]');
    const text = dialog?.textContent ?? '';
    expect(text).toContain(copy.directMethodTitle);
    expect(text).toContain(m.remoteAccess.guide.recommended);
    expect(document.body.querySelector('[data-testid="route-setup-mock"]')).toBeNull();

    const oneClickBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.dualChannel.enableAction),
    );
    expect(oneClickBtn).toBeDefined();

    await act(async () => {
      oneClickBtn!.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(startP2pLink).toHaveBeenCalledWith({ autoStart: true });
      expect(recordTunnelConsent).toHaveBeenCalledOnce();
      expect(startTunnel).toHaveBeenCalledWith(undefined);
      expect(patchTunnelConfig).toHaveBeenCalledWith({ autoStart: true });
      expect(createDevicePairingSetup).toHaveBeenCalledWith('mobile');
      expect(encodeMobilePairQr).toHaveBeenCalledWith(universalLinkV5);
    });
  });

  it('keeps local direct usable and lets user scan immediately when cloud connection fails during 1-click setup', async () => {
    const m = messages(useLocaleStore.getState().language);
    const copy = m.endpointToolsSettings.deviceAccess;
    vi.mocked(fetchDevicePairingReadiness)
      .mockResolvedValueOnce({
        protocolVersion: 3,
        ready: false,
        mobileReady: false,
        browserReady: false,
        routes: [],
        p2pLink: { active: false, endpointId: null, relayUrls: [], discoveryUrl: null },
      })
      .mockResolvedValue({
        protocolVersion: 3,
        ready: true,
        mobileReady: true,
        browserReady: false,
        routes: [],
        p2pLink: { active: true, endpointId: 'ab'.repeat(32), relayUrls: ['https://relay.xopc.ai/'], discoveryUrl: null },
      });
    vi.mocked(startP2pLink).mockResolvedValueOnce({
      enabled: true,
      state: 'running',
      endpointId: 'ab'.repeat(32),
      relayUrls: ['https://relay.xopc.ai/'],
      discoveryUrl: 'https://discovery.xopc.ai/pkarr',
      disableRelays: false,
      pid: 4321,
      startedAt: new Date().toISOString(),
      lastError: null,
      allowedPeerCount: 0,
      activePeers: [],
      binaryAvailable: true,
      config: {
        autoStart: true,
        relayUrls: ['https://relay.xopc.ai/'],
        discoveryUrl: 'https://discovery.xopc.ai/pkarr',
        disableRelays: false,
      },
    });
    vi.mocked(startTunnel).mockRejectedValueOnce(new Error('Broker unreachable'));
    vi.mocked(createDevicePairingSetup).mockResolvedValueOnce({
      kind: 'ready',
      setup: {
        id: 'p2p-partial-setup',
        targetKind: 'mobile',
        universalLink: 'https://link.xopc.ai/c#v5partial',
        universalLinkV5: 'https://link.xopc.ai/c#v5partial',
        expiresAt: Date.now() + 600_000,
        routes: [],
      },
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <DevicePairingWizard open onOpenChange={() => {}} targetKind="mobile" />
          </SWRConfig>
        </MemoryRouter>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const oneClickBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.dualChannel.enableAction),
    );
    expect(oneClickBtn).toBeDefined();

    await act(async () => {
      oneClickBtn!.click();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(copy.dualChannel.partialHint);
    });

    const skipBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.dualChannel.skipWaitAndScan),
    );
    expect(skipBtn).toBeDefined();
    await act(async () => {
      skipBtn!.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(createDevicePairingSetup).toHaveBeenCalledWith('mobile');
      expect(encodeMobilePairQr).toHaveBeenCalledWith('https://link.xopc.ai/c#v5partial');
    });
  });

  it('auto-starts local direct and offers 1-click completion or immediate QR scan in dual-channel mode', async () => {
    const m = messages(useLocaleStore.getState().language);
    const copy = m.endpointToolsSettings.deviceAccess;
    vi.mocked(fetchTunnelStatus).mockResolvedValue({
      enabled: false,
      state: 'disconnected',
      subdomain: null,
      publicUrl: null,
      connectedSince: null,
      frpcPid: null,
      lastHeartbeatAt: null,
      lastError: null,
      consentRequired: true,
      registrationSecret: { configured: true, source: 'config' },
      config: { autoStart: false, brokerUrl: 'https://broker.example.com' },
    });
    vi.mocked(fetchDevicePairingReadiness)
      .mockResolvedValueOnce({
        protocolVersion: 3,
        ready: false,
        mobileReady: false,
        browserReady: false,
        routes: [],
        p2pLink: { active: false, endpointId: null, relayUrls: [], discoveryUrl: null },
      })
      .mockResolvedValue({
        protocolVersion: 3,
        ready: true,
        mobileReady: true,
        browserReady: false,
        routes: [],
        p2pLink: { active: true, endpointId: 'ab'.repeat(32), relayUrls: ['https://relay.xopc.ai/'], discoveryUrl: null },
      });
    vi.mocked(startP2pLink).mockResolvedValueOnce({
      enabled: true,
      state: 'running',
      endpointId: 'ab'.repeat(32),
      relayUrls: ['https://relay.xopc.ai/'],
      discoveryUrl: 'https://discovery.xopc.ai/pkarr',
      disableRelays: false,
      pid: 123,
      startedAt: null,
      lastError: null,
      allowedPeerCount: 0,
      activePeers: [],
      binaryAvailable: true,
      config: { autoStart: true, relayUrls: ['https://relay.xopc.ai/'], discoveryUrl: 'https://discovery.xopc.ai/pkarr', disableRelays: false },
    });
    vi.mocked(createDevicePairingSetup).mockResolvedValueOnce({
      kind: 'ready',
      setup: {
        id: 'p2p-only-setup',
        targetKind: 'mobile',
        universalLink: 'https://link.xopc.ai/c#v5only',
        universalLinkV5: 'https://link.xopc.ai/c#v5only',
        expiresAt: Date.now() + 600_000,
        routes: [],
      },
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <DevicePairingWizard open onOpenChange={() => {}} targetKind="mobile" preferDualChannel />
          </SWRConfig>
        </MemoryRouter>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(startP2pLink).toHaveBeenCalledWith({ autoStart: true });
      expect(document.body.textContent).toContain(copy.dualChannel.title);
      expect(document.body.textContent).toContain(copy.dualChannel.upgradeAction);
    });

    // User can opt to skip waiting for cloud connection and immediately scan with local direct.
    const skipBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.dualChannel.skipWaitAndScan),
    );
    expect(skipBtn).toBeDefined();
    await act(async () => {
      skipBtn!.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(createDevicePairingSetup).toHaveBeenCalledWith('mobile');
      expect(encodeMobilePairQr).toHaveBeenCalledWith('https://link.xopc.ai/c#v5only');
    });
  });

  it('shows dual-channel bundled badge when both Direct P2P and HTTPS routes are encoded in QR', async () => {
    const m = messages(useLocaleStore.getState().language);
    const copy = m.endpointToolsSettings.deviceAccess;
    const routes: DevicePairingReadiness['routes'] = [
      { id: 'public', kind: 'xopc-secure-link', url: 'https://gateway.frp.xopc.ai' },
    ];
    vi.mocked(createDevicePairingSetup).mockResolvedValueOnce({
      kind: 'ready',
      setup: {
        id: 'dual-setup',
        targetKind: 'mobile',
        universalLink: 'https://link.xopc.ai/c#v4',
        universalLinkV5: 'https://link.xopc.ai/c#v5dual',
        expiresAt: Date.now() + 600_000,
        routes,
      },
    });

    await renderWizard({
      protocolVersion: 3,
      ready: true,
      mobileReady: true,
      routes,
      p2pLink: { active: true, endpointId: 'ab'.repeat(32), relayUrls: ['https://relay.xopc.ai/'], discoveryUrl: null },
    }, 'mobile');

    expect(document.body.textContent).toContain(copy.mobileRoutes.dualChannelBadge);
  });

  it('switches between QR code and pairing link via the card corner toggle and supports 1-click quick copy', async () => {
    const m = messages(useLocaleStore.getState().language);
    const copy = m.endpointToolsSettings.deviceAccess;
    const invitation = 'https://link.xopc.ai/c#unified-card-test';
    const routes: DevicePairingReadiness['routes'] = [
      { id: 'public', kind: 'xopc-secure-link', url: 'https://gateway.frp.xopc.ai' },
    ];
    vi.mocked(createDevicePairingSetup).mockResolvedValueOnce({
      kind: 'ready',
      setup: {
        id: 'unified-card-setup',
        targetKind: 'mobile',
        universalLink: invitation,
        universalLinkV5: invitation,
        expiresAt: Date.now() + 600_000,
        routes,
      },
    });

    await renderWizard({
      protocolVersion: 3,
      ready: true,
      mobileReady: true,
      routes,
      p2pLink: { active: true, endpointId: 'ab'.repeat(32), relayUrls: ['https://relay.xopc.ai/'], discoveryUrl: null },
    }, 'mobile');

    // Starts in QR mode with 1-click copy available immediately.
    expect(document.body.querySelector(`img[alt="${copy.qrAlt}"]`)).not.toBeNull();
    expect(document.body.querySelector(`input[aria-label="${copy.linkCardTitle}"]`)).toBeNull();

    const copyBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find((btn) =>
      btn.textContent?.includes(copy.copyLink),
    );
    expect(copyBtn).toBeDefined();
    await act(async () => {
      copyBtn!.click();
      await Promise.resolve();
    });
    expect(copyTextToClipboard).toHaveBeenCalledWith(invitation);
    expect(copyBtn?.textContent).toContain(copy.copied);

    // Top-right corner toggle flips the unified card to pairing link view and back to QR.
    const toLinkBtn = document.body.querySelector<HTMLButtonElement>(`button[aria-label="${copy.switchToLinkAria}"]`);
    expect(toLinkBtn).not.toBeNull();
    await act(async () => {
      toLinkBtn!.click();
      await Promise.resolve();
    });
    const linkInput = document.body.querySelector<HTMLInputElement>(`input[aria-label="${copy.linkCardTitle}"]`);
    expect(linkInput?.value).toBe(invitation);
    expect(document.body.querySelector(`img[alt="${copy.qrAlt}"]`)).toBeNull();

    const toQrBtn = document.body.querySelector<HTMLButtonElement>(`button[aria-label="${copy.switchToQrAria}"]`);
    expect(toQrBtn).not.toBeNull();
    await act(async () => {
      toQrBtn!.click();
      await Promise.resolve();
    });
    expect(document.body.querySelector(`img[alt="${copy.qrAlt}"]`)).not.toBeNull();
  });
});
