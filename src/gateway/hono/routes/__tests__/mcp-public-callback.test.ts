import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';

import { registerMobileMcpCallbackRelay } from '../../../../agent/mcp/mobile-oauth-relay.js';
import { registerPublicGatewayRoutes } from '../public-gateway.js';
import type { GatewayService } from '../../../service.js';

it('forwards only a bounded native response using the configured origin and clears it from navigation', async () => {
  const relayCallback = vi.fn(() => '/#/mcp-setup/goal');
  const app = new Hono();
  registerPublicGatewayRoutes(app, { currentConfig: { gateway: { publicUrl: 'https://gateway.example.com' } }, mcpSetup: { relayCallback } } as unknown as GatewayService);
  const response = await app.request('https://attacker.example/mcp-setup/callback/goal?state=state&code=private-code', { headers: { Host: 'attacker.example', 'X-Forwarded-Host': 'attacker.example' } });
  expect(response.status).toBe(303);
  expect(response.headers.get('Location')).toBe('/#/mcp-setup/goal');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
  expect(relayCallback).toHaveBeenCalledWith('goal', 'https://gateway.example.com/mcp-setup/callback/goal?state=state&code=private-code');
  expect(await response.text()).not.toContain('private-code');
});

it('rejects duplicate or unrelated callback fields without calling native authorization', async () => {
  const relayCallback = vi.fn();
  const app = new Hono();
  registerPublicGatewayRoutes(app, { currentConfig: { gateway: { publicUrl: 'https://gateway.example.com' } }, mcpSetup: { relayCallback } } as unknown as GatewayService);
  for (const query of ['state=one&state=two&code=code', 'state=state&code=code&returnTo=https://attacker.example', `state=${'x'.repeat(8200)}`]) {
    expect((await app.request(`/mcp-setup/callback/goal?${query}`)).status).toBe(400);
  }
  expect(relayCallback).not.toHaveBeenCalled();
});

it.each([
  { target: 'standard', scheme: 'xopc', otherScheme: 'xopc-beta' },
  { target: 'android-beta', scheme: 'xopc-beta', otherScheme: 'xopc' },
] as const)('relays OAuth to the recorded $target app and prevents replay', async ({ target, scheme, otherScheme }) => {
  const onRedirect = vi.fn();
  const relay = registerMobileMcpCallbackRelay('https://gateway.example.com', onRedirect, { target });
  const app = new Hono();
  registerPublicGatewayRoutes(app, {
    currentConfig: { gateway: { publicUrl: 'https://gateway.example.com' } },
    mcpSetup: { relayCallback: vi.fn() },
  } as unknown as GatewayService);

  const response = await app.request(
    `https://attacker.example/mcp-setup/callback/mobile/${relay.token}?state=s1&code=secret-code`,
    { headers: { Host: 'attacker.example', 'X-Forwarded-Host': 'attacker.example' } },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
  const html = await response.text();
  expect(html).toContain(`${scheme}://mcp-callback?status=ok`);
  expect(html).not.toContain(`${otherScheme}://mcp-callback`);
  expect(html).not.toContain('secret-code');
  expect(onRedirect).toHaveBeenCalledExactlyOnceWith(
    `https://gateway.example.com/mcp-setup/callback/mobile/${relay.token}?state=s1&code=secret-code`,
  );

  const replay = await app.request(`/mcp-setup/callback/mobile/${relay.token}?state=s1&code=secret-code`);
  expect(replay.status).toBe(400);
  expect(await replay.text()).not.toContain('://mcp-callback');
});

it('rejects malformed or hostile mobile OAuth callback queries', async () => {
  const onRedirect = vi.fn();
  const relay = registerMobileMcpCallbackRelay('https://gateway.example.com', onRedirect);
  const app = new Hono();
  registerPublicGatewayRoutes(app, {
    currentConfig: { gateway: { publicUrl: 'https://gateway.example.com' } },
    mcpSetup: { relayCallback: vi.fn() },
  } as unknown as GatewayService);

  for (const query of ['state=a&state=b&code=c', 'code=c&returnTo=https://evil.example', 'code=c&callbackTarget=android-beta', `state=${'x'.repeat(8200)}`]) {
    expect((await app.request(`/mcp-setup/callback/mobile/${relay.token}?${query}`)).status).toBe(400);
  }
  expect(onRedirect).not.toHaveBeenCalled();
  relay.dispose();
});

it('returns an authorization error to the registered Beta app', async () => {
  const relay = registerMobileMcpCallbackRelay('https://gateway.example.com', () => {
    throw new Error('OAuth was declined');
  }, { target: 'android-beta' });
  const app = new Hono();
  registerPublicGatewayRoutes(app, {
    currentConfig: { gateway: { publicUrl: 'https://gateway.example.com' } },
  } as unknown as GatewayService);

  const response = await app.request(`/mcp-setup/callback/mobile/${relay.token}?error=access_denied`);
  expect(response.status).toBe(400);
  const html = await response.text();
  expect(html).toContain('xopc-beta://mcp-callback?status=error');
  expect(html).not.toContain('xopc://mcp-callback');
});
