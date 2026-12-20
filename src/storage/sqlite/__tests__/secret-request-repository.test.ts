import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  appendTranscriptEntry,
  cancelActiveSecretRequests,
  claimNextSessionInput,
  closeXopcDatabase,
  consumeSecretResume,
  createSecretRequest,
  ensureSessionRecord,
  finishSessionInputRun,
  getSecretRequest,
  getSecretResumeInput,
  getSessionInputById,
  getSessionInputState,
  insertSessionInput,
  isSecretRequestSuspended,
  listSecretRequests,
  openXopcDatabase,
  recoverSessionInputState,
  resetXopcDatabaseSingletonForTest,
  resetSessionRecord,
  resolveSecretRequest,
} from '../index.js';
import { getSqliteDatabase } from '../transaction.js';

describe('secret request SQLite repository', () => {
  let dir: string;
  const conversationId = '5f8923f9-52c1-47a6-8174-bfe092661691';

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-secret-repo-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    ensureSessionRecord(conversationId, dir, { agentId: 'main' });
    insertSessionInput({
      id: 'origin-input',
      conversationId,
      clientMessageId: 'origin-client',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'Deploy app',
      origin: { type: 'system', source: 'internal' },
    });
    claimNextSessionInput(conversationId, 'origin-run');
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates metadata-only requests, deduplicates by (transcriptId, runId, toolCallId), and resumes cleanly', () => {
    const first = createSecretRequest({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'tc-1',
      label: 'API Key',
      reason: 'Call API',
      delivery: 'tool',
      supportsReference: true,
    });
    const dup = createSecretRequest({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'tc-1',
      label: 'API Key',
      reason: 'Call API',
      delivery: 'tool',
      supportsReference: true,
    });
    expect(dup.requestId).toBe(first.requestId);
    expect(isSecretRequestSuspended(conversationId, 'origin-run')).toBe(true);
    expect(listSecretRequests(conversationId)).toHaveLength(1);

    finishSessionInputRun(conversationId, 'origin-run', 'suspended');

    const resolved = resolveSecretRequest({
      requestId: first.requestId,
      status: 'saved',
      deliveryResult: { ref: 'secret-ref:0123456789abcdef0123456789abcdef' },
    });
    expect(resolved.ok).toBe(true);
    expect(isSecretRequestSuspended(conversationId, 'origin-run')).toBe(false);

    // Internal secret_resume is hidden from client-visible pending inputs list.
    expect(getSessionInputState(conversationId).inputs).toEqual([]);

    const claimed = claimNextSessionInput(conversationId, 'resume-run')!;
    expect(claimed.kind).toBe('secret_resume');
    expect(claimed.content).toContain('secret-ref:0123456789abcdef0123456789abcdef');
    expect(getSecretResumeInput(conversationId, 'resume-run')?.id).toBe(claimed.id);
    expect(consumeSecretResume(claimed)).toBe(true);

    // Simulate gateway restart interrupting secret_resume mid-delivery -> recover re-queues it.
    getSqliteDatabase()
      .prepare(`UPDATE session_inputs SET status = 'interrupted', error = 'Gateway restarted during delivery' WHERE id = ?`)
      .run(claimed.id);
    recoverSessionInputState();
    const reQueued = getSqliteDatabase()
      .prepare(`SELECT status FROM session_inputs WHERE id = ?`)
      .get(claimed.id) as { status: string };
    expect(reQueued.status).toBe('queued');
  });

  it('cancels pending requests on steering/abort and isolates across transcript resets', () => {
    const req = createSecretRequest({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'tc-cancel',
      label: 'Token',
      reason: 'Auth',
      delivery: 'file',
      supportsReference: false,
    });
    const cancelled = cancelActiveSecretRequests(conversationId, 'origin-run');
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]!.status).toBe('cancelled');
    expect(getSecretRequest(req.requestId)?.view.status).toBe('cancelled');

    const resolvedAfterCancel = resolveSecretRequest({
      requestId: req.requestId,
      status: 'saved',
      deliveryResult: { file: '/tmp/secret' },
    });
    expect(resolvedAfterCancel).toEqual({ ok: false, reason: 'agent_stopped' });

    // Create another pending request, then reset session -> new transcript has empty list & old request cannot resolve.
    const req2 = createSecretRequest({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'tc-reset',
      label: 'Token 2',
      reason: 'Auth 2',
      delivery: 'tool',
      supportsReference: false,
    });
    appendTranscriptEntry(conversationId, { role: 'user', content: 'hi', timestamp: Date.now() });
    resetSessionRecord(conversationId, dir);
    expect(listSecretRequests(conversationId)).toEqual([]);
    expect(resolveSecretRequest({ requestId: req2.requestId, status: 'declined' })).toEqual({
      ok: false,
      reason: 'not_found',
    });
  });

  it('rejects non-http(s) URLs in createSecretRequest and normalizes valid URLs', () => {
    expect(() =>
      createSecretRequest({
        conversationId,
        runId: 'origin-run',
        toolCallId: 'tc-bad-url',
        label: 'Token',
        reason: 'Auth',
        url: 'javascript:alert(1)',
        delivery: 'tool',
        supportsReference: false,
      }),
    ).toThrow(/http\(s\) URL/i);

    const created = createSecretRequest({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'tc-good-url',
      label: 'Token',
      reason: 'Auth',
      url: 'https://example.com',
      delivery: 'tool',
      supportsReference: false,
    });
    expect(created.url).toBe('https://example.com/');
  });

  it('queues multi-field tool secret_resume content with per-field secret handles', () => {
    const created = createSecretRequest({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'tc-multi-tool',
      label: 'Account Form',
      reason: 'Fill registration form',
      url: 'https://portal.example/signup',
      delivery: 'tool',
      fields: [
        { id: 'email', label: 'Email', secret: false },
        { id: 'password', label: 'Password', secret: true },
      ],
      supportsReference: false,
    });

    const refs = {
      email: 'secret-ref:0123456789abcdef0123456789abcdef',
      password: 'secret-ref:fedcba9876543210fedcba9876543210',
    };
    const resolved = resolveSecretRequest({
      requestId: created.requestId,
      status: 'saved',
      deliveryResult: { refs },
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error('expected resolved');

    const queued = getSessionInputById(conversationId, resolved.resumeInputId);
    expect(queued?.kind).toBe('secret_resume');
    expect(queued?.content).toContain(JSON.stringify(refs));
    expect(queued?.content).toContain('One-use secret handles:');
  });
});
