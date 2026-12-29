import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerPublicGatewayRoutes } from '../../gateway/hono/routes/public-gateway.js';
import { registerSignalHookRoutes } from '../../gateway/hono/routes/signal-hooks.js';
import { admitSignalAtGate1, claimDueCoalescedSignals } from '../../proactive-hub/repository.js';
import { formatUntrustedSignalEnvelope } from '../../proactive-hub/preflight.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import {
  buildInboundHookSignal,
  claimInboundHookDelivery,
  createInboundHook,
  extractCanonicalSignalEntity,
  getSignalEntityWatermark,
  resetInboundHookRateLimitsForTest,
  rotateInboundHookSecret,
  verifyInboundHookSignature,
} from '../index.js';

describe('SignalFeeds Phase 1: InboundHook Push Ingress & SignalFold', () => {
  let tempDir: string | undefined;

  beforeEach(() => {
    resetInboundHookRateLimitsForTest();
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-signal-feeds-'));
    openXopcDatabase(join(tempDir, 'xopc.db'));
  });

  afterEach(() => {
    closeXopcDatabase();
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it('extracts identical canonical EntityKey for GitHub PR across webhook and connector shapes', () => {
    const fromWebhook = extractCanonicalSignalEntity({
      sourceFamily: 'github',
      payload: { repository: { full_name: 'acme/app-core' }, pull_request: { number: 412 } },
    });
    const fromConnector = extractCanonicalSignalEntity({
      sourceFamily: 'github',
      payload: { repositoryFullName: 'acme/app-core', prNumber: 412 },
    });
    expect(fromWebhook.entityKey).toBe('github:pr:acme/app-core#412');
    expect(fromConnector.entityKey).toBe(fromWebhook.entityKey);
  });

  it('supports HMAC-SHA256 verification, replay window rejection, and graceful dual-secret rotation', () => {
    const now = 1_750_000_000_000;
    const { hook, secret: oldSecret } = createInboundHook('owner-1', {
      name: 'CI Alerts',
      providerPreset: 'generic',
      authMode: 'hmac_sha256',
      defaultRoute: 'triage',
      foldWindowMs: 120_000,
      rateLimitPerMin: 60,
      enabled: true,
    }, now);

    const rawBody = JSON.stringify({ title: 'Build failed' });
    const tsSec = String(Math.floor(now / 1_000));
    const oldSig = `sha256=${createHmac('sha256', oldSecret).update(`${tsSec}.${rawBody}`).digest('hex')}`;

    expect(verifyInboundHookSignature({
      hook,
      headers: { 'x-xopc-timestamp': tsSec, 'x-xopc-signature': oldSig },
      rawBody,
      now,
    })).toEqual({ ok: true });

    // Expired timestamp rejected.
    const expiredTs = String(Math.floor((now - 600_000) / 1_000));
    const expiredSig = `sha256=${createHmac('sha256', oldSecret).update(`${expiredTs}.${rawBody}`).digest('hex')}`;
    expect(verifyInboundHookSignature({
      hook,
      headers: { 'x-xopc-timestamp': expiredTs, 'x-xopc-signature': expiredSig },
      rawBody,
      now,
    }).ok).toBe(false);

    // Rotate secret with 1-hour grace window: both old and new secrets verify.
    const rotated = rotateInboundHookSecret('owner-1', hook.hookId, { gracePeriodMs: 3_600_000 }, now + 1_000)!;
    const newSig = `sha256=${createHmac('sha256', rotated.secret).update(`${tsSec}.${rawBody}`).digest('hex')}`;
    expect(verifyInboundHookSignature({
      hook: rotated.hook,
      headers: { 'x-xopc-timestamp': tsSec, 'x-xopc-signature': oldSig },
      rawBody,
      now: now + 10_000,
    })).toEqual({ ok: true });
    expect(verifyInboundHookSignature({
      hook: rotated.hook,
      headers: { 'x-xopc-timestamp': tsSec, 'x-xopc-signature': newSig },
      rawBody,
      now: now + 10_000,
    })).toEqual({ ok: true });

    // After grace window expires, old secret is rejected.
    expect(verifyInboundHookSignature({
      hook: rotated.hook,
      headers: { 'x-xopc-timestamp': tsSec, 'x-xopc-signature': oldSig },
      rawBody,
      now: now + 4_000_000,
    }).ok).toBe(false);
  });

  it('folds two GitHub push waves (review + follow-up comment) into one SignalFold entry preserving recentUpdates', () => {
    const t1 = 1_750_000_000_000;
    const t2 = t1 + 120_000;
    const { hook } = createInboundHook('owner-1', {
      name: 'app-core PRs',
      providerPreset: 'github',
      defaultRoute: 'force_scout',
      foldWindowMs: 300_000,
      rateLimitPerMin: 60,
      enabled: true,
    }, t1);

    const wave1Body = {
      action: 'submitted',
      repository: { full_name: 'acme/app-core' },
      pull_request: { number: 412, title: 'Update auth scopes' },
      review: { state: 'changes_requested', body: 'Fix scope check before merge', submitted_at: new Date(t1).toISOString() },
      sender: { login: 'alice' },
    };
    const wave2Body = {
      action: 'created',
      repository: { full_name: 'acme/app-core' },
      issue: { number: 412, title: 'Update auth scopes', pull_request: { url: 'https://github.com/acme/app-core/pull/412' } },
      comment: { body: 'Tested reset endpoint, still returns 200', updated_at: new Date(t2).toISOString() },
      sender: { login: 'alice' },
    };

    const sig1 = buildInboundHookSignal({
      hook,
      headers: { 'x-github-event': 'pull_request_review', 'x-github-delivery': 'del-1' },
      body: wave1Body,
      rawBody: JSON.stringify(wave1Body),
      nowMs: t1,
    });
    const sig2 = buildInboundHookSignal({
      hook,
      headers: { 'x-github-event': 'issue_comment', 'x-github-delivery': 'del-2' },
      body: wave2Body,
      rawBody: JSON.stringify(wave2Body),
      nowMs: t2,
    });

    expect(sig1.entityKey).toBe('github:pr:acme/app-core#412');
    expect(sig2.entityKey).toBe(sig1.entityKey);

    const first = admitSignalAtGate1('owner-1', {
      ...sig1.envelope,
      schemaVersion: 1,
      ingestedAtMs: t1,
      rootEventId: sig1.envelope.id,
      chainDepth: 0,
    }, t1);
    const second = admitSignalAtGate1('owner-1', {
      ...sig2.envelope,
      schemaVersion: 1,
      ingestedAtMs: t2,
      rootEventId: sig2.envelope.id,
      chainDepth: 0,
    }, t2);

    expect(first.outcome).toBe('buffered');
    expect(second.outcome).toBe('coalesced');
    expect(second.coalesceKey).toBe(first.coalesceKey);
    expect(second.eventCount).toBe(2);

    const claimed = claimDueCoalescedSignals(t2 + 600_000, 10, 30_000, { ownerId: 'owner-1', digestOnly: false });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]!.routeHint).toBe('force_scout');
    expect(claimed[0]!.eventIds).toEqual([sig1.envelope.id, sig2.envelope.id]);
    const updates = claimed[0]!.payload.recentUpdates as Array<{ summary?: string; actor?: string }>;
    expect(updates).toHaveLength(2);
    expect(updates[0]!.summary).toContain('Fix scope check');
    expect(updates[1]!.summary).toContain('Tested reset endpoint');

    // Verify formatUntrustedSignalEnvelope preserves recentUpdates[] for LLM while stripping internal _hook* fields.
    const promptEnvelope = formatUntrustedSignalEnvelope({
      source: claimed[0]!.source,
      eventType: claimed[0]!.eventType,
      trust: claimed[0]!.trust,
      coalescedCount: claimed[0]!.eventCount,
      payload: claimed[0]!.payload,
    });
    expect(promptEnvelope).toContain('recentUpdates');
    expect(promptEnvelope).toContain('Fix scope check');
    expect(promptEnvelope).toContain('Tested reset endpoint');
    expect(promptEnvelope).not.toContain('_hookDefaultRoute');
    expect(promptEnvelope).not.toContain('_hookFoldWindowMs');
  });

  it('reclaims stale in_flight hook deliveries after the 5-minute lease expires', () => {
    const t0 = 1_750_000_000_000;
    const { hook } = createInboundHook('owner-1', {
      name: 'Crash Recovery Hook',
      providerPreset: 'generic',
      defaultRoute: 'triage',
      foldWindowMs: 60_000,
      rateLimitPerMin: 60,
      enabled: true,
    }, t0);

    expect(claimInboundHookDelivery({ hookId: hook.hookId, deliveryId: 'd-crash', payloadHash: 'h1', now: t0 })).toBe('claimed');
    // Within 5-minute lease -> still duplicate_in_flight.
    expect(claimInboundHookDelivery({ hookId: hook.hookId, deliveryId: 'd-crash', payloadHash: 'h1', now: t0 + 60_000 })).toBe('duplicate_in_flight');
    // After 5-minute lease -> safely reclaimed.
    expect(claimInboundHookDelivery({ hookId: hook.hookId, deliveryId: 'd-crash', payloadHash: 'h1', now: t0 + 6 * 60_000 })).toBe('claimed');
  });

  it('serves POST /api/signals/in/:hookId end-to-end with GitHub signature, idempotency, rate limiting, and watermarks', async () => {
    const app = new Hono();
    const ingestedEvents: Array<Record<string, unknown>> = [];
    const mockService = {
      currentConfig: { gateway: { publicUrl: 'https://my.xopc.example' } },
      emit: vi.fn(),
      getHealth: () => ({ ready: true }),
      getResolvedAuth: () => ({}),
      ingestAutomationEvent: vi.fn((event: Record<string, unknown>) => {
        ingestedEvents.push(event);
        return { event: { id: String(event.id) }, created: true, deliveryCount: 1 };
      }),
    };
    registerPublicGatewayRoutes(app, mockService as never);

    const { hook, secret } = createInboundHook('owner-1', {
      name: 'GitHub Push Hook',
      providerPreset: 'github',
      defaultRoute: 'triage',
      foldWindowMs: 120_000,
      rateLimitPerMin: 2,
      enabled: true,
    });

    const body = JSON.stringify({
      action: 'submitted',
      repository: { full_name: 'org/repo' },
      pull_request: { number: 42, title: 'Add SignalFeed' },
      review: { state: 'changes_requested', body: 'Please verify edge cases' },
      sender: { login: 'reviewer' },
    });
    const sig = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

    // 1) Invalid signature -> 401
    const badRes = await app.request(`/api/signals/in/${hook.hookId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request_review',
        'x-github-delivery': 'gh-del-1',
        'x-hub-signature-256': 'sha256=deadbeef',
      },
      body,
    });
    expect(badRes.status).toBe(401);

    // 2) Valid request -> 202 Accepted + watermark recorded
    const okRes = await app.request(`/api/signals/in/${hook.hookId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request_review',
        'x-github-delivery': 'gh-del-1',
        'x-hub-signature-256': sig,
      },
      body,
    });
    expect(okRes.status).toBe(202);
    const okJson = await okRes.json() as { ok: boolean; entityKey: string; duplicate: boolean };
    expect(okJson).toMatchObject({ ok: true, entityKey: 'github:pr:org/repo#42', duplicate: false });
    expect(ingestedEvents).toHaveLength(1);
    expect(getSignalEntityWatermark('owner-1', 'github:pr:org/repo#42')?.lastChannel).toBe('push');

    // 3) Duplicate delivery -> 200 duplicate without re-ingesting
    // Wait: rateLimitPerMin=2 consumed 2 tokens (badRes + okRes), so reset bucket to test duplicate cleanly
    resetInboundHookRateLimitsForTest();
    const dupRes = await app.request(`/api/signals/in/${hook.hookId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request_review',
        'x-github-delivery': 'gh-del-1',
        'x-hub-signature-256': sig,
      },
      body,
    });
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toMatchObject({ ok: true, duplicate: true });
    expect(ingestedEvents).toHaveLength(1);

    // 4) Rate limit exceeded -> 429
    await app.request(`/api/signals/in/${hook.hookId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-delivery': 'gh-del-2', 'x-hub-signature-256': sig },
      body,
    });
    const limitedRes = await app.request(`/api/signals/in/${hook.hookId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-delivery': 'gh-del-3', 'x-hub-signature-256': sig },
      body,
    });
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.headers.get('retry-after')).toBeTruthy();
  });

  it('supports Feishu url_verification challenge and authenticated /api/signal-hooks management CRUD', async () => {
    const pub = new Hono();
    const auth = new Hono();
    const mockService = {
      currentConfig: { gateway: { publicUrl: 'https://gw.example.com' } },
      projects: { get: vi.fn(() => ({ projectId: 'proj-1' })) },
      emit: vi.fn(),
      getHealth: () => ({ ready: true }),
      getResolvedAuth: () => ({}),
      ingestAutomationEvent: vi.fn((event: Record<string, unknown>) => ({
        event: { id: String(event.id) },
        created: true,
        deliveryCount: 1,
      })),
    };
    registerPublicGatewayRoutes(pub, mockService as never);
    auth.use('*', async (c, next) => {
      c.set('gatewayPrincipal' as never, { principalId: 'owner-1', role: 'owner', kind: 'owner' } as never);
      await next();
    });
    registerSignalHookRoutes(auth, { service: mockService } as never);

    // Create hook via authenticated API
    const createRes = await auth.request('/api/signal-hooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Feishu Bot', providerPreset: 'feishu', projectId: 'proj-1' }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json() as { hook: { hookId: string; ingestUrl: string; publicReachable: boolean }; secret: string };
    expect(created.hook.ingestUrl).toBe(`https://gw.example.com/api/signals/in/${created.hook.hookId}`);
    expect(created.hook.publicReachable).toBe(true);

    // Feishu URL challenge handshake via public Push API
    const challengeRes = await pub.request(`/api/signals/in/${created.hook.hookId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'url_verification', token: created.secret, challenge: 'chal-xyz' }),
    });
    expect(challengeRes.status).toBe(200);
    expect(await challengeRes.json()).toEqual({ challenge: 'chal-xyz' });

    // Synthetic test endpoint
    const testRes = await auth.request(`/api/signal-hooks/${created.hook.hookId}/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entityKind: 'pr', entityId: 'org/repo#9' }),
    });
    expect(testRes.status).toBe(202);
    expect(await testRes.json()).toMatchObject({ ok: true, created: true });
  });
});
