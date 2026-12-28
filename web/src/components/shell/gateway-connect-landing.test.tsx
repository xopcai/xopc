import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayState } from '@/stores/gateway-store';

import { APP_CHROME_DRAG_CLASS } from './app-chrome';
import { GatewayConnectLanding } from './gateway-connect-landing';

const state = vi.hoisted(() => ({
  credentialModeKnown: true,
  tunnelBrowser: false,
  tokenExpired: false,
  cloudMode: false,
}));
vi.mock('@/stores/gateway-store', () => ({
  useGatewayStore: (select: (snapshot: Partial<GatewayState>) => unknown) => select(state),
  initGatewayFromWindow: vi.fn(),
}));

// Force English locale so assertions are locale-independent.
vi.mock('@/lib/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/storage')>();
  return {
    ...actual,
    getLanguage: (): 'en' | 'zh' => 'en',
  };
});

describe('GatewayConnectLanding', () => {
  beforeEach(() => {
    state.credentialModeKnown = true;
    state.tunnelBrowser = false;
    state.tokenExpired = false;
    state.cloudMode = false;
  });
  it('provides an Electron drag region while a gateway token is required', () => {
    const html = renderToStaticMarkup(<GatewayConnectLanding />);

    expect(html).toContain(APP_CHROME_DRAG_CLASS);
  });

  it('puts the token form before optional acquisition help', () => {
    const html = renderToStaticMarkup(<GatewayConnectLanding />);

    expect(html.indexOf('<form')).toBeLessThan(html.indexOf('<details'));
    expect(html).toContain('Where do I find my token?');
  });

  it('exposes the token field as the page primary form control', () => {
    const html = renderToStaticMarkup(<GatewayConnectLanding />);

    expect(html).toContain('id="gateway-token"');
    expect(html).toContain('name="gateway-token"');
    expect(html).not.toContain('Gateway URL</span><input');
  });
  it('asks for a browser pairing code and omits owner token instructions on FRP', () => {
    state.tunnelBrowser = true;
    const html = renderToStaticMarkup(<GatewayConnectLanding />);
    expect(html).toContain('Browser pairing code');
    expect(html).not.toContain('Where do I find my token?');
    expect(html).not.toContain('Enter your gateway token');
  });

  it('does not show the session-expired token prompt when the gateway is unreachable', () => {
    state.credentialModeKnown = false;
    state.tokenExpired = true;
    const html = renderToStaticMarkup(<GatewayConnectLanding />);
    expect(html).toContain('The gateway could not be reached');
    expect(html).not.toContain('Your session expired');
  });

  it('renders CloudAuthLanding when cloudMode is enabled in store state', () => {
    state.cloudMode = true;
    const html = renderToStaticMarkup(<GatewayConnectLanding />);
    expect(html).toContain('Sign in to XOPC Cloud');
    expect(html).not.toContain('The gateway could not be reached');
  });
});
