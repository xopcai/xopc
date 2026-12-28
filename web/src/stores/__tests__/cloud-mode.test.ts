// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildCloudBillingUrl, formatCloudCredits, isCloudModeEnabled } from '@/lib/cloud-mode';
import { __resetAuthBarrierForTests, apiFetch } from '@/lib/fetch';
import { isSettingsTabVisibleInMode } from '@/navigation/settings-nav-visibility';
import { initGatewayFromWindow, useGatewayStore } from '../gateway-store';

describe('xopc web Cloud Mode (VITE_XOPC_CLOUD_MODE)', () => {
  beforeEach(() => {
    window.__XOPC_CLOUD_MODE__ = true;
    __resetAuthBarrierForTests();
    useGatewayStore.setState({
      conversationId: undefined,
      realtimeCursors: undefined,
      tokenDialogOpen: false,
      tokenExpired: false,
      gatewayIdentityError: null,
      tunnelBrowser: false,
      credentialModeKnown: false,
      cloudMode: true,
      cloudBootstrap: null,
      cloudWaking: false,
      cloudWakeRetryAfterMs: null,
      cloudInsufficientCredits: false,
    });
  });

  afterEach(() => {
    delete window.__XOPC_CLOUD_MODE__;
    vi.unstubAllGlobals();
  });

  it('bootstraps directly from /api/cloud/bootstrap without calling /api/browser-session and prewarms wakeable Cells', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === '/api/cloud/bootstrap') {
        return Response.json({
          ok: true,
          user: { id: 'u-1', name: 'Alice', email: 'alice@example.com' },
          tenant: { organizationId: 'org-1', workspaceId: 'ws-1', principalId: 'p-1', roles: ['owner'] },
          credits: { availableCreditMicro: '500000', reservedCreditMicro: '0', minWakeCreditMicro: '30000' },
          cell: {
            endpointId: 'cw_ws-1:cell',
            lifecycle: 'wakeable',
            activeGeneration: 0,
            onlineSince: null,
            hibernatedAt: null,
            nextWakeAtMs: null,
            wakeRequired: true,
          },
          consoleUrl: 'https://console.xopc.ai',
        });
      }
      if (url === '/api/cloud/prewarm?wait=false') {
        return Response.json({ ok: true, status: 'waking' }, { status: 202 });
      }
      return new Response('unexpected', { status: 500 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await initGatewayFromWindow();

    expect(calls).toContain('/api/cloud/bootstrap');
    expect(calls).not.toContain('/api/browser-session');
    expect(calls).toContain('/api/cloud/prewarm?wait=false');
    expect(useGatewayStore.getState().conversationId).toBe('cw_ws-1:cell');
    expect(useGatewayStore.getState().cloudBootstrap?.credits.availableCreditMicro).toBe('500000');
  });

  it('leaves conversationId empty on 401 so CloudAuthLanding is shown', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ok: false, error: { code: 'unauthorized' } }, { status: 401 })),
    );

    await initGatewayFromWindow();

    expect(useGatewayStore.getState().conversationId).toBeUndefined();
    expect(useGatewayStore.getState().credentialModeKnown).toBe(true);
    expect(useGatewayStore.getState().cloudBootstrap).toBeNull();
  });

  it('transparently retries 503 instance_waking in apiFetch and clears cloudWaking once online', async () => {
    let attempts = 0;
    const seenWakingStates: boolean[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        attempts += 1;
        if (attempts <= 6) {
          return Response.json(
            { ok: false, error: { code: 'instance_waking', retryAfterMs: 1 } },
            { status: 503 },
          );
        }
        seenWakingStates.push(useGatewayStore.getState().cloudWaking);
        return Response.json({ ok: true, sessions: [] }, { status: 200 });
      }),
    );

    const res = await apiFetch('/api/sessions');
    expect(res.status).toBe(200);
    expect(attempts).toBe(7);
    expect(seenWakingStates).toEqual([true]);
    expect(useGatewayStore.getState().cloudWaking).toBe(false);
  });

  it('latches cloudInsufficientCredits on 402 insufficient_credits, formats credits, and hides local-only settings tabs', async () => {
    expect(formatCloudCredits('10000000')).toBe('1000.0');
    expect(formatCloudCredits('7010000')).toBe('701.0');
    expect(formatCloudCredits('500000')).toBe('50.00');
    expect(formatCloudCredits('84320')).toBe('8.43');
    expect(formatCloudCredits('5000')).toBe('0.50');
    expect(formatCloudCredits('0')).toBe('0.00');
    expect(formatCloudCredits('-100')).toBe('0.00');
    expect(formatCloudCredits(null)).toBe('0.00');

    expect(isSettingsTabVisibleInMode('settingsGateway', 'advanced')).toBe(false);
    expect(isSettingsTabVisibleInMode('settingsTunnel', 'advanced')).toBe(false);
    expect(isSettingsTabVisibleInMode('settingsAppearance', 'advanced')).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { ok: false, error: { code: 'insufficient_credits', message: 'Top up required' } },
          { status: 402 },
        ),
      ),
    );
    const res = await apiFetch('/api/sessions');
    expect(res.status).toBe(402);
    expect(useGatewayStore.getState().cloudInsufficientCredits).toBe(true);
  });

  it('builds returnTo billing URLs and auto-clears cloudInsufficientCredits when refreshCloudBootstrap sees topped-up balance', async () => {
    const purchaseUrl = buildCloudBillingUrl('https://console.xopc.ai', '/models/billing?pane=topup');
    expect(purchaseUrl).toContain('https://console.xopc.ai/models/billing?pane=topup&returnTo=');

    useGatewayStore.setState({ cloudInsufficientCredits: true });
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url === '/api/cloud/bootstrap') {
          return Response.json({
            ok: true,
            user: { id: 'u-1', name: 'Alice', email: 'alice@example.com' },
            tenant: { organizationId: 'org-1', workspaceId: 'ws-1', principalId: 'p-1', roles: ['owner'] },
            credits: { availableCreditMicro: '10000000', reservedCreditMicro: '0', minWakeCreditMicro: '30000' },
            cell: {
              endpointId: 'cw_ws-1:cell',
              lifecycle: 'wakeable',
              activeGeneration: 1,
              onlineSince: null,
              hibernatedAt: 1000,
              nextWakeAtMs: null,
              wakeRequired: true,
            },
            consoleUrl: 'https://console.xopc.ai',
          });
        }
        return Response.json({ ok: true, status: 'waking' }, { status: 202 });
      }),
    );

    const refreshed = await useGatewayStore.getState().refreshCloudBootstrap();
    expect(refreshed?.credits.availableCreditMicro).toBe('10000000');
    expect(useGatewayStore.getState().cloudInsufficientCredits).toBe(false);
    expect(calls).toContain('/api/cloud/prewarm?wait=false');
  });

  it('holds uninvited users at CloudInviteGate without prewarming until access is allowed', async () => {
    const calls: string[] = [];
    let allowed = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url === '/api/cloud/bootstrap') {
          return Response.json({
            ok: true,
            user: { id: 'u-2', name: 'Bob', email: 'bob@example.com' },
            tenant: { organizationId: 'org-2', workspaceId: 'ws-2', principalId: 'p-2', roles: ['owner'] },
            access: allowed
              ? { allowed: true, mode: 'invite_only', status: 'active', source: 'invite_code' }
              : { allowed: false, mode: 'invite_only', status: 'invite_required', waitlistStatus: 'none' },
            credits: { availableCreditMicro: allowed ? '5000000' : '0', reservedCreditMicro: '0', minWakeCreditMicro: '30000' },
            cell: {
              endpointId: 'cw_ws-2:cell',
              lifecycle: 'wakeable',
              activeGeneration: 0,
              onlineSince: null,
              hibernatedAt: null,
              nextWakeAtMs: null,
              wakeRequired: allowed,
            },
            consoleUrl: 'https://console.xopc.ai',
          });
        }
        return Response.json({ ok: true, status: 'waking' }, { status: 202 });
      }),
    );

    await initGatewayFromWindow();
    expect(useGatewayStore.getState().conversationId).toBeUndefined();
    expect(useGatewayStore.getState().cloudBootstrap?.access?.allowed).toBe(false);
    expect(calls).not.toContain('/api/cloud/prewarm?wait=false');

    // Once invite is redeemed / waitlist approved, refreshCloudBootstrap unlocks session and prewarms
    allowed = true;
    await useGatewayStore.getState().refreshCloudBootstrap();
    expect(useGatewayStore.getState().conversationId).toBe('cw_ws-2:cell');
    expect(calls).toContain('/api/cloud/prewarm?wait=false');
  });

  it('detects Cloud Mode from <meta name="xopc-cloud-mode" content="true">', () => {
    delete window.__XOPC_CLOUD_MODE__;
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'xopc-cloud-mode');
    meta.setAttribute('content', 'true');
    document.head.appendChild(meta);
    try {
      expect(isCloudModeEnabled()).toBe(true);
    } finally {
      meta.remove();
    }
  });

  it('auto-switches to Cloud Mode when /api/browser-session hits unauthenticated cloud-edge 401', async () => {
    delete window.__XOPC_CLOUD_MODE__;
    useGatewayStore.setState({ cloudMode: false, credentialModeKnown: false, conversationId: undefined });
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url === '/api/browser-session') {
          return Response.json(
            { ok: false, error: { code: 'unauthorized', message: 'Authentication required' } },
            { status: 401 },
          );
        }
        if (url === '/api/cloud/auth/providers') {
          return Response.json({
            ok: true,
            emailOtp: true,
            passkey: true,
            providers: ['google'],
            consoleUrl: 'https://console.xopc.ai',
          });
        }
        if (url === '/api/cloud/bootstrap') {
          return Response.json(
            { ok: false, error: { code: 'unauthorized', message: 'Authentication required' } },
            { status: 401 },
          );
        }
        return new Response('unexpected', { status: 500 });
      }),
    );

    await initGatewayFromWindow();

    expect(calls).toEqual(['/api/browser-session', '/api/cloud/auth/providers', '/api/cloud/bootstrap']);
    expect(isCloudModeEnabled()).toBe(true);
    expect(useGatewayStore.getState().cloudMode).toBe(true);
    expect(useGatewayStore.getState().credentialModeKnown).toBe(true);
    expect(useGatewayStore.getState().conversationId).toBeUndefined();
  });

  it('auto-switches to Cloud Mode when authenticated /api/browser-session returns cloud: true', async () => {
    delete window.__XOPC_CLOUD_MODE__;
    useGatewayStore.setState({ cloudMode: false, credentialModeKnown: false, conversationId: undefined });
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url === '/api/browser-session') {
          return Response.json({ conversationId: 'cell-gw:u-1', cloud: true });
        }
        if (url === '/api/cloud/bootstrap') {
          return Response.json({
            ok: true,
            user: { id: 'u-1', name: 'Alice', email: 'alice@example.com' },
            tenant: { organizationId: 'org-1', workspaceId: 'ws-1', principalId: 'p-1', roles: ['owner'] },
            credits: { availableCreditMicro: '500000', reservedCreditMicro: '0', minWakeCreditMicro: '30000' },
            cell: {
              endpointId: 'cw_ws-1:cell',
              lifecycle: 'online',
              activeGeneration: 1,
              onlineSince: 1000,
              hibernatedAt: null,
              nextWakeAtMs: null,
              wakeRequired: false,
            },
            consoleUrl: 'https://console.xopc.ai',
          });
        }
        return new Response('unexpected', { status: 500 });
      }),
    );

    await initGatewayFromWindow();

    expect(calls).toEqual(['/api/browser-session', '/api/cloud/bootstrap']);
    expect(isCloudModeEnabled()).toBe(true);
    expect(useGatewayStore.getState().cloudMode).toBe(true);
    expect(useGatewayStore.getState().conversationId).toBe('cw_ws-1:cell');
  });
});
