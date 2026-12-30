import { afterEach, describe, expect, it } from 'vitest';

import { CredentialResolver } from '../../auth/credentials.js';
import { resolveXopcModelRouterUrl } from '../../providers/xopc-cloud-config.js';
import {
  __resetCloudCellModelAuthForTests,
  getCloudCellOAuthTokenRecord,
  ingestCloudCellModelToken,
} from '../cloud-cell/cloud-cell-model-auth.js';

function fakeJwt(payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${h}.${p}.sig`;
}

describe('cloud-cell-model-auth', () => {
  const origCell = process.env.XOPC_CLOUD_CELL;
  const origToken = process.env.XOPC_CLOUD_MODEL_TOKEN;
  const origRouter = process.env.XOPC_MODEL_ROUTER_URL;

  afterEach(() => {
    __resetCloudCellModelAuthForTests();
    if (origCell === undefined) delete process.env.XOPC_CLOUD_CELL;
    else process.env.XOPC_CLOUD_CELL = origCell;
    if (origToken === undefined) delete process.env.XOPC_CLOUD_MODEL_TOKEN;
    else process.env.XOPC_CLOUD_MODEL_TOKEN = origToken;
    if (origRouter === undefined) delete process.env.XOPC_MODEL_ROUTER_URL;
    else process.env.XOPC_MODEL_ROUTER_URL = origRouter;
  });

  it('ignores injected tokens outside Cloud Cell mode', async () => {
    delete process.env.XOPC_CLOUD_CELL;
    const token = fakeJwt({ exp: Math.floor(Date.now() / 1_000) + 3600 });
    expect(ingestCloudCellModelToken(token, 'https://router.xopc.ai/v1')).toBe(false);
    expect(getCloudCellOAuthTokenRecord()).toBeNull();
  });

  it('exposes edge-injected xopc-cloud token through CredentialResolver and router URL', async () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    const expSec = Math.floor(Date.now() / 1_000) + 3600;
    const token = fakeJwt({ sub: 'u_1', exp: expSec });

    expect(ingestCloudCellModelToken(token, 'https://router.xopc.ai/v1/')).toBe(true);
    expect(ingestCloudCellModelToken(token, 'https://router.xopc.ai/v1')).toBe(false);

    const record = getCloudCellOAuthTokenRecord();
    expect(record).toMatchObject({
      type: 'oauth',
      provider: 'xopc-cloud',
      access: token,
      expiresAt: expSec * 1_000,
    });
    expect(resolveXopcModelRouterUrl()).toBe('https://router.xopc.ai/v1');

    const resolver = new CredentialResolver();
    expect(await resolver.resolveApiKeySource('xopc-cloud')).toBe('oauth');
    expect(await resolver.resolveApiKey('xopc-cloud')).toBe(token);
  });

  it('rejects expired injected JWT tokens', () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    const expired = fakeJwt({ sub: 'u_1', exp: Math.floor(Date.now() / 1_000) - 60 });
    ingestCloudCellModelToken(expired);
    expect(getCloudCellOAuthTokenRecord()).toBeNull();
  });
});
