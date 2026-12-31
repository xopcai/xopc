import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buckets } from '../../../rate-limit/index.js';
import { auth } from '../auth.js';

describe('auth middleware rate-limit enforcement', () => {
  beforeEach(() => buckets.resetAllForTests());
  afterEach(() => buckets.resetAllForTests());

  it('blocks a rate-limited IP even when a valid credential is subsequently presented', async () => {
    const validToken = 'test-owner-secret-token-1234567890';
    const app = new Hono();
    app.use(
      '/api/*',
      auth({
        isPublicTunnelEnabled: () => true,
        getTrustedProxyContext: () => ({ allowRealIpFallback: true }),
        getGatewayAuth: () => ({
          mode: 'token',
          token: validToken,
          rateLimit: {
            enabled: true,
            maxAttempts: 2,
            windowMs: 60_000,
            lockoutMs: 60_000,
            burstCoalesceMs: 0,
            exemptLoopback: false,
          },
        }),
        getResolvedAuth: () => ({
          mode: 'token',
          token: validToken,
        }),
      }),
    );
    app.get('/api/ping', (c) => c.json({ ok: true }));

    const connEnv = { incoming: { socket: { remoteAddress: '203.0.113.10' } } };

    // Two invalid attempts trigger lockout
    const fail1 = await app.request(
      '/api/ping',
      { headers: { Authorization: 'Bearer wrong-token-1' } },
      connEnv,
    );
    expect(fail1.status).toBe(401);

    const fail2 = await app.request(
      '/api/ping',
      { headers: { Authorization: 'Bearer wrong-token-2' } },
      connEnv,
    );
    expect(fail2.status).toBe(401);

    // A subsequent request with the VALID token must still be blocked with 429
    const blockedValid = await app.request(
      '/api/ping',
      { headers: { Authorization: `Bearer ${validToken}` } },
      connEnv,
    );
    expect(blockedValid.status).toBe(429);
    expect(Number(blockedValid.headers.get('Retry-After'))).toBeGreaterThan(0);
  });
});
