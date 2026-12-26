import { createPrivateKey, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { resolveGatewayAuth, assertGatewayAuthConfigured } from '../../auth.js';
import { auth } from '../../hono/middleware/auth.js';
import { getAssistantOwnerId, getGatewayPrincipal } from '../gateway-principal.js';
import { checkBrowserOrigin } from '../origin-check.js';
import {
  EDGE_ASSERTION_HEADER,
  resolveCloudEdgeAuthFromEnv,
  verifyCloudEdgeAssertion,
  type EdgeAssertionClaims,
} from '../cloud-edge-assertion.js';

function signTestAssertion(
  claims: EdgeAssertionClaims,
  privateKeyPem: string,
  kid?: string,
): string {
  const headerObj: Record<string, string> = { alg: 'EdDSA', typ: 'xopc-edge+jwt' };
  if (kid) headerObj.kid = kid;
  const header = Buffer.from(JSON.stringify(headerObj)).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = cryptoSign(
    null,
    Buffer.from(`${header}.${payload}`, 'utf8'),
    createPrivateKey(privateKeyPem),
  ).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

describe('cloud-edge-assertion', () => {
  const keyA = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const keyB = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const baseClaims: EdgeAssertionClaims = {
    iss: 'xopc-cloud-edge',
    aud: 'xopc-cell',
    jti: 'jti-1',
    iat: 1_000,
    exp: 1_030,
    sub: 'user_alpha',
    tid: 'ws_alpha',
    iid: 'cw_ws_alpha:cell',
    gen: 2,
    sid: 'sess_123',
    kind: 'web',
    scp: ['gateway:http', 'gateway:ws'],
  };

  it('verifies valid Ed25519 assertions with kid rotation and rejects mismatches', () => {
    const config = {
      tenantId: 'ws_alpha',
      instanceId: 'cw_ws_alpha:cell',
      generation: 2,
      publicKeysByKid: { k1: keyA.publicKey, k2: keyB.publicKey },
    };

    const valid = signTestAssertion(baseClaims, keyA.privateKey, 'k1');
    expect(verifyCloudEdgeAssertion({ token: valid, config, nowSeconds: 1_010 })).toEqual({
      ok: true,
      claims: baseClaims,
    });

    // Wrong tenant / instance / generation
    expect(verifyCloudEdgeAssertion({
      token: signTestAssertion({ ...baseClaims, tid: 'ws_beta' }, keyA.privateKey, 'k1'),
      config,
      nowSeconds: 1_010,
    })).toEqual({ ok: false, reason: 'edge_assertion_tenant_mismatch' });

    expect(verifyCloudEdgeAssertion({
      token: signTestAssertion({ ...baseClaims, iid: 'cw_other:cell' }, keyA.privateKey, 'k1'),
      config,
      nowSeconds: 1_010,
    })).toEqual({ ok: false, reason: 'edge_assertion_instance_mismatch' });

    expect(verifyCloudEdgeAssertion({
      token: signTestAssertion({ ...baseClaims, gen: 1 }, keyA.privateKey, 'k1'),
      config,
      nowSeconds: 1_010,
    })).toEqual({ ok: false, reason: 'edge_assertion_generation_mismatch' });

    // Expired or overlong TTL
    expect(verifyCloudEdgeAssertion({ token: valid, config, nowSeconds: 1_040 })).toEqual({
      ok: false,
      reason: 'edge_assertion_expired',
    });

    expect(verifyCloudEdgeAssertion({
      token: signTestAssertion({ ...baseClaims, exp: 1_120 }, keyA.privateKey, 'k1'),
      config,
      nowSeconds: 1_010,
    })).toEqual({ ok: false, reason: 'edge_assertion_ttl_exceeded' });

    // Wrong key signature
    expect(verifyCloudEdgeAssertion({
      token: signTestAssertion(baseClaims, keyB.privateKey, 'k1'),
      config,
      nowSeconds: 1_010,
    })).toEqual({ ok: false, reason: 'edge_assertion_bad_signature' });
  });

  it('resolves cloud-cell mode from env and authenticates requests through Hono auth middleware', async () => {
    const env: NodeJS.ProcessEnv = {
      XOPC_CLOUD_CELL: 'true',
      XOPC_CLOUD_TENANT_ID: 'ws_alpha',
      XOPC_CLOUD_INSTANCE_ID: 'cw_ws_alpha:cell',
      XOPC_CLOUD_GENERATION: '3',
      XOPC_CLOUD_EDGE_PUBLIC_KEY_PEM: keyA.publicKey.replace(/\n/g, '\\n'),
    };
    const resolved = resolveGatewayAuth({ env });
    expect(resolved.mode).toBe('trusted-proxy');
    expect(resolved.cloudEdge).toMatchObject(resolveCloudEdgeAuthFromEnv(env));
    expect(() => assertGatewayAuthConfigured(resolved)).not.toThrow();

    const app = new Hono();
    app.use('/api/*', auth({ getResolvedAuth: () => resolved }));
    app.get('/api/me', (c) => c.json({
      principal: getGatewayPrincipal(c),
      assistantOwnerId: getAssistantOwnerId(c),
    }));

    // Missing assertion rejected
    const missing = await app.request('/api/me');
    expect(missing.status).toBe(401);

    // Valid assertion sets owner principal (tenant owns their dedicated Cloud Cell)
    const nowSec = Math.floor(Date.now() / 1_000);
    const token = signTestAssertion(
      { ...baseClaims, gen: 3, iat: nowSec, exp: nowSec + 30 },
      keyA.privateKey,
    );
    const okRes = await app.request('/api/me', {
      headers: { [EDGE_ASSERTION_HEADER]: token },
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      principal: {
        kind: 'owner',
        principalId: 'user_alpha',
        accessSessionId: 'sess_123',
        scopes: ['gateway.admin'],
      },
      assistantOwnerId: 'local-owner',
    });

    // Verified cloud-edge forwarded host allows same-host browser Origin; mismatched Origin is still rejected
    expect(
      checkBrowserOrigin({
        requestHost: 'app.xopc.ai',
        origin: 'https://app.xopc.ai',
        allowedOrigins: ['https://app.xopc.ai', 'http://app.xopc.ai'],
        autoAllowSameHostFromTrustedProxy: true,
        isLocalClient: false,
      }),
    ).toMatchObject({ ok: true });

    expect(
      checkBrowserOrigin({
        requestHost: 'app.xopc.ai',
        origin: 'https://evil.example',
        allowedOrigins: ['https://app.xopc.ai', 'http://app.xopc.ai'],
        autoAllowSameHostFromTrustedProxy: true,
        isLocalClient: false,
      }),
    ).toMatchObject({ ok: false });
  });
});
