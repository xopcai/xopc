// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const connectionData: {
    mode: 'local' | 'remote' | 'cloud';
    origin: string | undefined;
    remoteOrigin: string;
    hasCredential: boolean;
    endpointConnected: boolean;
    error: string | undefined;
  } = {
    mode: 'local',
    origin: 'http://127.0.0.1:18790',
    remoteOrigin: '',
    hasCredential: false,
    endpointConnected: true,
    error: undefined,
  };
  return {
    gatewayState: {
      baseUrl: 'http://127.0.0.1:18790',
      conversationId: undefined as string | undefined,
      tokenExpired: false,
      gatewayIdentityError: null as string | null,
      tunnelBrowser: false,
      credentialModeKnown: true,
      cloudMode: false,
      cloudBootstrap: null,
      setBrowserSession: vi.fn(),
    },
    connectionData,
    initGatewayFromWindow: vi.fn(),
  };
});

vi.mock('@/stores/gateway-store', () => {
  const useGatewayStore = Object.assign(
    (select: (snapshot: typeof mocks.gatewayState) => unknown) => select(mocks.gatewayState),
    { getState: () => mocks.gatewayState },
  );
  return {
    useGatewayStore,
    initGatewayFromWindow: mocks.initGatewayFromWindow,
  };
});

vi.mock('@/features/gateway/use-desktop-gateway-connection', () => ({
  useDesktopGatewayConnection: () => ({
    data: mocks.connectionData,
    mutate: vi.fn(),
  }),
}));

vi.mock('@/stores/locale-store', () => ({
  useLocaleStore: (select?: (s: { language: 'zh' | 'en' }) => unknown) =>
    select ? select({ language: 'zh' }) : 'zh',
}));

vi.mock('@/components/shell/preference-select-fields', () => ({
  PreferenceSelectFields: () => <div data-testid="preferences-toolbar" />,
}));

import { APP_CHROME_DRAG_CLASS } from '../app-chrome';
import { GatewayConnectLanding } from '../gateway-connect-landing';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe('GatewayConnectLanding (Electron desktop)', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.gatewayState.conversationId = undefined;
    mocks.gatewayState.tokenExpired = false;
    mocks.gatewayState.gatewayIdentityError = null;
    mocks.connectionData = {
      mode: 'local',
      origin: 'http://127.0.0.1:18790',
      remoteOrigin: '',
      hasCredential: false,
      endpointConnected: true,
      error: undefined,
    };
    mocks.initGatewayFromWindow.mockResolvedValue(undefined);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        gateway: {
          connection: vi.fn(),
          switchConnection: vi.fn(),
        },
      },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    delete window.electronAPI;
  });

  it('shows a reconnect action and window chrome toolbar when Electron connection is healthy', async () => {
    await act(async () => root.render(<GatewayConnectLanding />));

    expect(container.innerHTML).toContain(APP_CHROME_DRAG_CLASS);
    expect(container.querySelector('[data-testid="preferences-toolbar"]')).not.toBeNull();
    expect(container.textContent).toContain('客户端会话已断开');

    const reconnectButton = [...container.querySelectorAll('button')].find(
      (btn) => btn.textContent?.includes('重新连接并返回'),
    );
    expect(reconnectButton).toBeDefined();

    await act(async () => reconnectButton!.click());
    expect(mocks.initGatewayFromWindow).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('未能自动恢复当前连接的会话');
  });

  it('auto-attempts session recovery once when tokenExpired is true on a healthy Electron connection', async () => {
    mocks.gatewayState.tokenExpired = true;
    mocks.initGatewayFromWindow.mockImplementation(async () => {
      mocks.gatewayState.conversationId = 'restored-session';
    });

    await act(async () => root.render(<GatewayConnectLanding />));

    expect(mocks.initGatewayFromWindow).toHaveBeenCalledTimes(1);
  });

  it('hides the session recovery card when the Electron connection itself has an error', async () => {
    mocks.connectionData = {
      mode: 'remote',
      origin: undefined,
      remoteOrigin: 'https://offline.example',
      hasCredential: true,
      endpointConnected: false,
      error: 'ECONNREFUSED',
    };

    await act(async () => root.render(<GatewayConnectLanding />));

    expect(container.textContent).not.toContain('重新连接并返回');
    expect(container.querySelector('section[aria-label="桌面 Gateway 连接"]')).not.toBeNull();
  });

  it('displays gatewayIdentityError and suppresses auto-reconnect when identity verification fails', async () => {
    mocks.gatewayState.tokenExpired = true;
    mocks.gatewayState.gatewayIdentityError = 'Connected Gateway (other) does not match expected xopc-dev Gateway (dev-1).';

    await act(async () => root.render(<GatewayConnectLanding />));

    expect(container.textContent).toContain('does not match expected xopc-dev Gateway');
    expect(mocks.initGatewayFromWindow).not.toHaveBeenCalled();
  });
});
