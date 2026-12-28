import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import {
  clientMetadataMiddleware,
  getRequestClientMetadata,
  overrideRequestClientKind,
} from '../client-metadata.js';

describe('clientMetadataMiddleware', () => {
  it('parses canonical X-Xopc-Client-* headers onto Hono context', async () => {
    const app = new Hono();
    app.use('*', clientMetadataMiddleware());
    app.get('/probe', (c) => c.json(getRequestClientMetadata(c)));

    const res = await app.request('/probe', {
      headers: {
        'X-Xopc-Client-Kind': 'ios',
        'X-Xopc-Client-Version': '0.1.37',
        'X-Xopc-Client-Build': '42',
        'X-Xopc-Client-Platform': 'ios',
      },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      kind: 'ios',
      version: '0.1.37',
      build: '42',
      platform: 'ios',
    });
  });

  it('drops invalid header values without rejecting external callers', async () => {
    const app = new Hono();
    app.use('*', clientMetadataMiddleware());
    app.get('/probe', (c) => c.json(getRequestClientMetadata(c)));

    const res = await app.request('/probe', {
      headers: {
        'X-Xopc-Client-Kind': 'mobile',
        'X-Xopc-Client-Version': '1',
      },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({});
  });

  it('allows trusted auth layers to override clientKind authoritatively', async () => {
    const app = new Hono();
    app.use('*', clientMetadataMiddleware());
    app.get('/probe', (c) => {
      overrideRequestClientKind(c, 'electron');
      return c.json(getRequestClientMetadata(c));
    });

    const res = await app.request('/probe', {
      headers: {
        'X-Xopc-Client-Kind': 'web',
        'X-Xopc-Client-Version': '0.0.606',
        'X-Xopc-Client-Platform': 'darwin',
      },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      kind: 'electron',
      version: '0.0.606',
      platform: 'darwin',
    });
  });
});
