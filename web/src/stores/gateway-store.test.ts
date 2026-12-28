// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ElectronAPI } from '@/types/electron';
import { establishBrowserSession, initGatewayFromWindow, useGatewayStore } from './gateway-store';

describe('HttpOnly browser session bootstrap', () => {
  afterEach(() => { localStorage.clear(); delete window.electronAPI; useGatewayStore.setState({ conversationId: undefined, tunnelBrowser: false, credentialModeKnown: false }); vi.unstubAllGlobals(); });
  it('restores an existing cookie session without requesting the owner credential', async () => {
    const getCredential = vi.fn();
    window.electronAPI = { gateway: { getCredential } } as unknown as ElectronAPI;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ conversationId: 'browser:session' })));
    await initGatewayFromWindow();
    expect(useGatewayStore.getState().conversationId).toBe('browser:session'); expect(getCredential).not.toHaveBeenCalled();
  });
  it('exchanges the embedded credential without persisting it or using it as a cache key', async () => {
    window.electronAPI = { gateway: { getCredential: vi.fn().mockResolvedValue('embedded-secret') } } as unknown as ElectronAPI;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ code: 'missing_credential' }, { status: 401 })).mockResolvedValueOnce(Response.json({ conversationId: 'browser:session' }));
    vi.stubGlobal('fetch', fetch); await initGatewayFromWindow();
    expect(useGatewayStore.getState().conversationId).toBe('browser:session');
    expect(localStorage.getItem('xopc.token')).toBeNull();
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer embedded-secret');
  });
  it('does not exchange a retired LocalStorage credential', async () => {
    localStorage.setItem('xopc.token', 'stored-secret');
    const fetch = vi.fn().mockResolvedValue(new Response('', { status: 401 }));
    vi.stubGlobal('fetch', fetch); await initGatewayFromWindow();
    expect(fetch).toHaveBeenCalledOnce();
    expect(useGatewayStore.getState().conversationId).toBeUndefined();
    expect(JSON.stringify(useGatewayStore.getState())).not.toContain('stored-secret');
  });
  it('exchanges only browser pairing codes at the tunnel endpoint', async () => {
    const getCredential = vi.fn();
    window.electronAPI = { gateway: { getCredential } } as unknown as ElectronAPI;
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 'browser_pairing_required' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ conversationId: 'remote-session', tunnel: true }));
    vi.stubGlobal('fetch', fetch);
    await initGatewayFromWindow();
    expect(useGatewayStore.getState().tunnelBrowser).toBe(true);
    expect(getCredential).not.toHaveBeenCalled();
    expect((await establishBrowserSession('owner-value')).status).toBe(401);
    expect(fetch).toHaveBeenCalledOnce();
    const code = `xopc_web_${'a'.repeat(43)}`;
    expect((await establishBrowserSession(code)).ok).toBe(true);
    expect(fetch).toHaveBeenLastCalledWith('/api/browser-session/tunnel', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ code }),
      headers: expect.objectContaining({
        'Content-Type': 'application/json',
        'X-Xopc-Client-Kind': 'electron',
      }),
    }));
  });
  it('does not transmit an owner value before the listener identifies its sign-in mode', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 502 }));
    vi.stubGlobal('fetch', fetch);
    await initGatewayFromWindow();
    expect((await establishBrowserSession('owner-value')).status).toBe(503);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it('only marks tokenExpired on unauthorized when a session was previously active', () => {
    useGatewayStore.setState({ conversationId: undefined, tokenExpired: false });
    useGatewayStore.getState().onUnauthorized();
    expect(useGatewayStore.getState().tokenExpired).toBe(false);

    useGatewayStore.setState({ conversationId: 'gw:browser:1', tokenExpired: false });
    useGatewayStore.getState().onUnauthorized();
    expect(useGatewayStore.getState().conversationId).toBeUndefined();
    expect(useGatewayStore.getState().tokenExpired).toBe(true);
  });
});
