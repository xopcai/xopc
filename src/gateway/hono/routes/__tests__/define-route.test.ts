import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  clearDefinedGatewayRoutesForTests,
  defineGatewayRoute,
  gatewayOk,
  getDefinedGatewayRoutes,
  materializeGatewayRoutePath,
} from '../define-route.js';

describe('defineGatewayRoute', () => {
  it('supports envelope, legacy error formats, custom onInvalidRequest, and bodyParseMode', async () => {
    clearDefinedGatewayRoutesForTests();
    const app = new Hono();

    defineGatewayRoute(app, {
      method: 'post',
      path: '/api/test/envelope',
      bundleId: 'test-bundle',
      bodySchema: z.object({ name: z.string().min(1, 'name is required') }),
      handler: ({ c, body }) => gatewayOk(c, { greeted: body.name }),
    });

    defineGatewayRoute(app, {
      method: 'post',
      path: '/api/test/legacy-string',
      bundleId: 'test-bundle',
      bodySchema: z.object({
        text: z.string({ message: 'Missing required field: text' }).trim().min(1, 'Missing required field: text'),
      }),
      bodyParseMode: 'lenient-json',
      errorFormat: 'legacy-error-string',
      handler: ({ c, body }) => c.json({ text: body.text }, 201),
    });

    defineGatewayRoute(app, {
      method: 'patch',
      path: '/api/test/legacy-ok-string',
      bundleId: 'test-bundle',
      bodySchema: z.object({ enabled: z.boolean({ message: 'Expected boolean' }) }),
      errorFormat: 'legacy-ok-error-string',
      handler: ({ c, body }) => c.json({ ok: true, enabled: body.enabled }),
    });

    defineGatewayRoute(app, {
      method: 'post',
      path: '/api/test/legacy-object/:id',
      bundleId: null,
      bodySchema: z.object({ count: z.number().int().min(1, 'count must be positive') }),
      bodyParseMode: 'optional-json',
      errorFormat: 'legacy-error-object',
      handler: ({ c, body }) => c.json({ ok: true, payload: { id: c.req.param('id'), count: body.count } }),
    });

    defineGatewayRoute(app, {
      method: 'get',
      path: '/api/test/custom-error',
      middleware: [
        undefined,
        async (c, next) => {
          c.header('x-test-mw', 'applied');
          await next();
        },
      ],
      querySchema: z.object({ limit: z.coerce.number().int().min(1) }),
      onInvalidRequest: (c, failure) =>
        c.json({ ok: false, code: 'CUSTOM_INVALID', kind: failure.kind }, 422),
      handler: ({ c, query }) => c.json({ ok: true, limit: query.limit }),
    });

    // 1. Default envelope success & invalid JSON / body
    const envOk = await app.request('/api/test/envelope', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Alice' }),
    });
    expect(envOk.status).toBe(200);
    expect(await envOk.json()).toEqual({ ok: true, payload: { greeted: 'Alice' } });

    const envBadJson = await app.request('/api/test/envelope', {
      method: 'POST',
      body: '{invalid',
    });
    expect(envBadJson.status).toBe(400);
    expect(await envBadJson.json()).toEqual({
      ok: false,
      error: { code: 'INVALID_JSON', message: 'Invalid JSON request body' },
    });

    // 2. legacy-error-string + lenient-json (empty body falls back to {} -> body validation error)
    const legacyMissing = await app.request('/api/test/legacy-string', { method: 'POST' });
    expect(legacyMissing.status).toBe(400);
    expect(await legacyMissing.json()).toEqual({ error: 'Missing required field: text' });

    // 3. legacy-ok-error-string invalid JSON -> { ok: false, error: 'Invalid JSON' }
    const legacyOkBadJson = await app.request('/api/test/legacy-ok-string', {
      method: 'PATCH',
      body: '{bad',
    });
    expect(legacyOkBadJson.status).toBe(400);
    expect(await legacyOkBadJson.json()).toEqual({ ok: false, error: 'Invalid JSON' });

    // 4. legacy-error-object + optional-json
    const optMalformed = await app.request('/api/test/legacy-object/item-1', {
      method: 'POST',
      body: '{bad',
    });
    expect(optMalformed.status).toBe(400);
    expect(await optMalformed.json()).toEqual({ ok: false, error: { message: 'Invalid JSON' } });

    // 5. Custom onInvalidRequest + middleware
    const customErr = await app.request('/api/test/custom-error?limit=0');
    expect(customErr.status).toBe(422);
    expect(customErr.headers.get('x-test-mw')).toBe('applied');
    expect(await customErr.json()).toEqual({
      ok: false,
      code: 'CUSTOM_INVALID',
      kind: 'invalid_query',
    });

    // 6. Introspection metadata
    const registered = getDefinedGatewayRoutes(app);
    expect(registered).toHaveLength(5);
    expect(registered[3]).toEqual({
      method: 'post',
      path: '/api/test/legacy-object/:id',
      samplePath: '/api/test/legacy-object/sample-id',
      bundleId: null,
      hasBodySchema: true,
      hasQuerySchema: false,
    });
    expect(materializeGatewayRoutePath('/api/notes/:id/shares/:shareId/refresh')).toBe(
      '/api/notes/sample-id/shares/sample-shareId/refresh',
    );
  });
});
