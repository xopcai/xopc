import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import { expect, it } from 'vitest';

import { seedTestAgentCatalog } from '../../../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../../../config/schema.js';
import { resetApprovalTierPreferenceForTest } from '../../../../agent/session/interaction-policy-state.js';
import {
  claimNextSessionInput,
  closeXopcDatabase,
  createClarificationWait,
  ensureSessionRecord,
  finishSessionInputRun,
  getClarificationSnapshot,
  insertSessionInput,
  openXopcDatabase,
  resolveClarification,
} from '../../../../storage/sqlite/index.js';
import { buckets } from '../../../rate-limit/index.js';
import type { GatewayService } from '../../../service.js';
import { createHonoApp } from '../../app.js';

it('handles sticky approval tiers, session approval grants, and revocation through a listening authenticated Gateway', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xopc-session-auth-http-'));
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  resetApprovalTierPreferenceForTest();
  buckets.resetAllForTests();
  const emitted: Array<{ event: string; payload: unknown }> = [];
  const auth = { mode: 'token' as const, token: 'session-auth-fixture-token' };
  const service = {
    currentConfig: ConfigSchema.parse({ gateway: { auth } }),
    getResolvedAuth: () => auth,
    getEffectiveListenPort: () => 18791,
    isGatewayReady: () => true,
    getHealth: () => ({ status: 'healthy' }),
    getClarificationState: getClarificationSnapshot,
    resolveClarificationResponse: resolveClarification,
    emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
  } as unknown as GatewayService;

  const app = createHonoApp({ service });
  const gateway = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  const convA = '11111111-1111-4111-8111-111111111111';
  const convB = '22222222-2222-4222-8222-222222222222';

  try {
    if (!gateway.listening) await once(gateway, 'listening');
    const address = gateway.address();
    if (!address || typeof address === 'string') throw new Error('Missing listener');
    const base = `http://127.0.0.1:${address.port}`;

    const request = async (path: string, method = 'GET', body?: unknown) => {
      const response = await fetch(base + path, {
        method,
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, data: await response.json() as Record<string, any> };
    };

    // Auth is enforced before lazy bundle execution.
    expect((await fetch(`${base}/api/sessions/${convA}/interaction-policy`)).status).toBe(401);

    // Default tier is auto.
    const initial = await request(`/api/sessions/${convA}/interaction-policy`);
    expect(initial.status).toBe(200);
    expect(initial.data.payload.approvalTier).toBe('auto');
    expect(initial.data.payload.grants).toEqual([]);

    // Switching tier updates convA and makes convB inherit the sticky tier.
    const switched = await request(`/api/sessions/${convA}/interaction-policy`, 'PATCH', { approvalTier: 'full' });
    expect(switched.status).toBe(200);
    expect(switched.data.payload.approvalTier).toBe('full');
    expect(emitted.some((e) => e.event === 'session.interaction_policy.updated')).toBe(true);

    const inherited = await request(`/api/sessions/${convB}/interaction-policy`);
    expect(inherited.status).toBe(200);
    expect(inherited.data.payload.approvalTier).toBe('full');

    // Rememberable approval persists a grant when user picks approve_session.
    ensureSessionRecord(convA, dir, { agentId: 'main' });
    insertSessionInput({
      id: 'input-a',
      conversationId: convA,
      clientMessageId: 'client-a',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'Install deps',
      origin: { type: 'system', source: 'internal' },
    });
    claimNextSessionInput(convA, 'run-a');
    const wait = createClarificationWait({
      conversationId: convA,
      runId: 'run-a',
      toolCallId: 'tool-a',
      kind: 'approval',
      question: 'Allow pnpm install?',
      approvalKey: 'key-pnpm-install',
      approval: {
        operation: 'Run command: pnpm install',
        riskTier: 'tier2',
        allowedDecisions: ['approve', 'approve_session', 'deny'],
        rememberScope: {
          signature: 'exec:pnpm:install',
          label: 'Allow `pnpm install *` this session',
        },
      },
    });
    finishSessionInputRun(convA, 'run-a', 'suspended');

    const approved = await request(`/api/clarifications/${wait.id}/responses`, 'POST', {
      action: 'answer',
      decision: 'approve_session',
      expectedVersion: wait.version,
      idempotencyKey: 'resp-approve-session',
    });
    expect(approved.status).toBe(202);

    const grantsAfter = await request(`/api/sessions/${convA}/approvals`);
    expect(grantsAfter.status).toBe(200);
    expect(grantsAfter.data.payload.grants).toHaveLength(1);
    const grantId = grantsAfter.data.payload.grants[0].id as string;
    expect(grantsAfter.data.payload.grants[0].signature).toBe('exec:pnpm:install');

    // Revoking a grant works immediately via DELETE.
    const revoked = await request(`/api/sessions/${convA}/approvals/${grantId}`, 'DELETE');
    expect(revoked.status).toBe(200);
    expect(revoked.data.payload.revoked).toBe(true);
    expect(revoked.data.payload.grants).toEqual([]);

    // Forged approve_session on a Tier 3 high-risk approval (no rememberScope) is rejected by server.
    const highRiskWait = createClarificationWait({
      conversationId: convA,
      runId: 'run-a',
      toolCallId: 'tool-high-risk',
      kind: 'approval',
      question: 'Force push to main?',
      approvalKey: 'key-force-push',
      approval: {
        operation: 'High-risk command: git push --force origin main',
        riskTier: 'tier3',
        allowedDecisions: ['approve', 'deny'],
      },
    });
    const forged = await request(`/api/clarifications/${highRiskWait.id}/responses`, 'POST', {
      action: 'answer',
      decision: 'approve_session',
      expectedVersion: highRiskWait.version,
      idempotencyKey: 'resp-forged',
    });
    expect(forged.status).toBe(400);

    // Global trust-policy API is authenticated, updates both proactive trust and default approval tier.
    expect((await fetch(`${base}/api/settings/trust-policy`)).status).toBe(401);
    const trustInitial = await request('/api/settings/trust-policy');
    expect(trustInitial.status).toBe(200);
    expect(trustInitial.data.payload).toMatchObject({
      defaultActionLevel: 'confirm',
      defaultApprovalTier: 'full',
    });
    const trustUpdated = await request('/api/settings/trust-policy', 'PATCH', {
      defaultActionLevel: 'suggest',
      defaultApprovalTier: 'ask',
    });
    expect(trustUpdated.status).toBe(200);
    expect(trustUpdated.data.payload).toMatchObject({
      defaultActionLevel: 'suggest',
      defaultApprovalTier: 'ask',
    });
    const convC = '33333333-3333-4333-8333-333333333333';
    const inheritedFromSettings = await request(`/api/sessions/${convC}/interaction-policy`);
    expect(inheritedFromSettings.data.payload.approvalTier).toBe('ask');

    // External agent conversations default to full access unless explicitly overridden for that session.
    seedTestAgentCatalog({
      agents: [
        { id: 'main', enabled: true },
        { id: 'codex-default', enabled: true, execution: { kind: 'codex' } },
      ],
    });
    const convExternal = '44444444-4444-4444-8444-444444444444';
    ensureSessionRecord(convExternal, dir, { agentId: 'codex-default' });
    const extInitial = await request(`/api/sessions/${convExternal}/interaction-policy`);
    expect(extInitial.status).toBe(200);
    expect(extInitial.data.payload.approvalTier).toBe('full');
    expect(extInitial.data.payload.usesAgentDefault).toBe(true);

    const extPlan = await request(`/api/sessions/${convExternal}/interaction-policy`, 'PATCH', { mode: 'plan' });
    expect(extPlan.status).toBe(200);
    expect(extPlan.data.payload.policy.mode).toBe('plan');
    expect(extPlan.data.payload.approvalTier).toBe('full');
    expect(extPlan.data.payload.usesAgentDefault).toBe(true);

    // Overriding an external session's approvalTier must NOT mutate the global built-in defaultApprovalTier.
    const extAuto = await request(`/api/sessions/${convExternal}/interaction-policy`, 'PATCH', { mode: 'default', approvalTier: 'auto' });
    expect(extAuto.status).toBe(200);
    expect(extAuto.data.payload.approvalTier).toBe('auto');
    expect(extAuto.data.payload.usesAgentDefault).toBeUndefined();
    const trustAfterExternalPatch = await request('/api/settings/trust-policy');
    expect(trustAfterExternalPatch.data.payload.defaultApprovalTier).toBe('ask');
  } finally {
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    closeXopcDatabase();
    resetApprovalTierPreferenceForTest();
    await rm(dir, { recursive: true, force: true });
  }
});
