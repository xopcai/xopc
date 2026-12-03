import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import {
  EMBEDDED_BROWSER_LAUNCH_HEADER,
  embeddedBrowserGrantSigningPayload,
  embeddedBrowserLeaseSigningPayload,
  embeddedBrowserRevokeSigningPayload,
} from '@xopcai/browser-control-contract/embedded';

const mockState = vi.hoisted(() => ({
  publicKey: '',
  gatewayId: 'gw-test-1',
  session: { key: 'conv-1', transcriptId: 'tr-1', agentId: 'main' } as any,
  browserToolMode: 'allow' as 'allow' | 'deny',
}));

vi.mock('../../../../storage/sqlite/endpoint-principal-repository.js', () => ({
  getEndpointPrincipal: () => ({ id: 'desktop-principal-1', publicKey: mockState.publicKey }),
}));
vi.mock('../../../../storage/sqlite/gateway-identity-repository.js', () => ({
  getOrCreateGatewayIdentity: () => ({ id: mockState.gatewayId }),
}));
vi.mock('../../../../storage/sqlite/session-repository.js', () => ({
  getSessionMetadata: (id: string) => (id === mockState.session?.key ? mockState.session : null),
}));
vi.mock('../../../../config/agent-profile.js', () => ({
  resolveEffectiveAgentConfigForAgent: () => ({
    config: { tools: { browser_use: { mode: mockState.browserToolMode } } },
  }),
}));
vi.mock('../../../../endpoint-tools/turn-context.js', () => ({
  endpointClaimBelongsToPrincipal: () => true,
}));
vi.mock('../../../security/gateway-principal.js', () => ({
  getGatewayPrincipal: () => ({ kind: 'owner', principalId: 'gateway-owner', scopes: ['gateway.admin'] }),
}));

import { EmbeddedBrowserGrantRegistry } from '../../../../browser/embedded/grant-registry.js';
import { registerEmbeddedBrowserRoutes } from '../browser-embedded.js';

const VALID_TURN_TOKEN = 'a'.repeat(43);

function setupApp(browserEnabled = true) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  mockState.publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const launchSecret = 'desktop-launch-secret-xyz';
  const grants = new EmbeddedBrowserGrantRegistry(() => launchSecret);
  const app = new Hono();
  const service = {
    currentConfig: { browser: { enabled: browserEnabled } },
    embeddedBrowserGrants: grants,
    endpointTools: {
      registry: {
        verifyTurnClaim: (ep: string, tok: string) => ep === 'ep-1' && tok === VALID_TURN_TOKEN,
        get: (ep: string) => ep === 'ep-1' ? {
          endpointId: 'ep-1',
          principalId: 'desktop-principal-1',
          kind: 'desktop',
          connectionId: 'ws-1',
          connectionInstanceId: 'conn-1',
        } : undefined,
      },
    },
    agentRunner: { getActiveRunId: () => undefined, abortAgentRun: vi.fn(async () => {}) },
    resumeEmbeddedBrowserAssistance: vi.fn(),
  } as any;
  registerEmbeddedBrowserRoutes(app, { service } as any);
  return { app, privateKey, launchSecret, grants };
}

describe('Embedded browser Gateway routes', () => {
  it('rejects requests without matching launch secret (reuse/remote/web fail-closed)', async () => {
    const { app, privateKey } = setupApp();
    const now = Date.now();
    const grant = {
      grantId: randomUUID(), gatewayId: 'gw-test-1', principalId: 'desktop-principal-1', endpointId: 'ep-1',
      connectionInstanceId: 'conn-1', conversationId: 'conv-1', transcriptId: 'tr-1', tabId: 'tab-1',
      documentGeneration: 1, origin: 'https://app.example.com', mode: 'act' as const, epoch: 1,
      issuedAt: now, expiresAt: now + 60_000, maxExpiresAt: now + 600_000,
    };
    const signature = sign('sha256', Buffer.from(embeddedBrowserGrantSigningPayload(grant)), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const res = await app.request('/api/browser/embedded/grants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: { type: 'endpoint', endpointId: 'ep-1', token: VALID_TURN_TOKEN }, grant, signature }),
    });
    expect(res.status).toBe(403);
    const body = await res.json() as any;
    expect(body.error.code).toBe('EMBEDDED_GATEWAY_REQUIRED');
  });

  it('creates, renews lease, and revokes a signed grant and enforces browser_use agent policy', async () => {
    const { app, privateKey, launchSecret, grants } = setupApp();
    const now = Date.now();
    const grant = {
      grantId: randomUUID(), gatewayId: 'gw-test-1', principalId: 'desktop-principal-1', endpointId: 'ep-1',
      connectionInstanceId: 'conn-1', conversationId: 'conv-1', transcriptId: 'tr-1', tabId: 'tab-1',
      documentGeneration: 1, origin: 'https://app.example.com', mode: 'act' as const, epoch: 1,
      issuedAt: now, expiresAt: now + 60_000, maxExpiresAt: now + 600_000,
    };
    const signature = sign('sha256', Buffer.from(embeddedBrowserGrantSigningPayload(grant)), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');

    // Deny when agent denies browser_use
    mockState.browserToolMode = 'deny';
    const deniedRes = await app.request('/api/browser/embedded/grants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [EMBEDDED_BROWSER_LAUNCH_HEADER]: launchSecret },
      body: JSON.stringify({ origin: { type: 'endpoint', endpointId: 'ep-1', token: VALID_TURN_TOKEN }, grant, signature }),
    });
    expect(deniedRes.status).toBe(403);
    mockState.browserToolMode = 'allow';

    // Create succeeds
    const createdRes = await app.request('/api/browser/embedded/grants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [EMBEDDED_BROWSER_LAUNCH_HEADER]: launchSecret },
      body: JSON.stringify({ origin: { type: 'endpoint', endpointId: 'ep-1', token: VALID_TURN_TOKEN }, grant, signature }),
    });
    expect(createdRes.status).toBe(201);

    // Renew lease
    const leaseSig = sign('sha256', Buffer.from(embeddedBrowserLeaseSigningPayload({
      grantId: grant.grantId, gatewayId: 'gw-test-1', principalId: 'desktop-principal-1',
      endpointId: 'ep-1', connectionInstanceId: 'conn-1', epoch: 1, signedAt: now + 1000,
    })), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const leaseRes = await app.request(`/api/browser/embedded/grants/${grant.grantId}/lease`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [EMBEDDED_BROWSER_LAUNCH_HEADER]: launchSecret },
      body: JSON.stringify({ origin: { type: 'endpoint', endpointId: 'ep-1', token: VALID_TURN_TOKEN }, epoch: 1, signedAt: now + 1000, signature: leaseSig }),
    });
    expect(leaseRes.status).toBe(200);

    // Revoke
    const revokeSig = sign('sha256', Buffer.from(embeddedBrowserRevokeSigningPayload({
      grantId: grant.grantId, gatewayId: 'gw-test-1', principalId: 'desktop-principal-1',
      endpointId: 'ep-1', connectionInstanceId: 'conn-1', epoch: 2, reason: 'user_stop', signedAt: now + 2000,
    })), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const revokeRes = await app.request(`/api/browser/embedded/grants/${grant.grantId}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', [EMBEDDED_BROWSER_LAUNCH_HEADER]: launchSecret },
      body: JSON.stringify({ origin: { type: 'endpoint', endpointId: 'ep-1', token: VALID_TURN_TOKEN }, epoch: 2, reason: 'user_stop', signedAt: now + 2000, signature: revokeSig }),
    });
    expect(revokeRes.status).toBe(200);
    expect(grants.get(grant.grantId)?.status).toBe('revoked');
  });
});
