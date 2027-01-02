import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSessionContextForLlm, buildSessionDisplayMessages } from '../../../session/session-context-for-llm.js';
import { transcriptRowsToClientHistory } from '../../../session/client-history.js';
import { loadTranscriptRowsForSession } from '../transcript-repository.js';
import { getSqliteDatabase } from '../transaction.js';

import { DEFAULT_MOBILE_SCOPES } from '../../../gateway/security/gateway-scopes.js';
import {
  currentDeviceExecutionActor,
  recordDeviceExecutionActor,
} from '../../../endpoint-tools/execution-actor.js';
import {
  claimNextSessionInput,
  closeXopcDatabase,
  consumeClarificationResume,
  createClarificationWait,
  createDevice,
  ensureSessionRecord,
  finishSessionInputRun,
  getActiveClarification,
  getClarification,
  insertSessionInput,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  resolveClarification,
} from '../index.js';

describe('clarification wait repository', () => {
  let dir: string;
  const conversationId = "5f8923f9-52c1-47a6-8174-bfe092661681";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-clarification-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    ensureSessionRecord(conversationId, dir, { agentId: "main" });
    insertSessionInput({
      id: 'origin-input',
      conversationId,
      clientMessageId: 'origin-client',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'Prepare the release',
      origin: { type: 'system', source: 'internal' },
    });
    claimNextSessionInput(conversationId, 'origin-run');
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('uses structured choice identity even with identical labels and persists a display-only answer summary', () => {
    const wait = createClarificationWait({ conversationId, runId: 'origin-run', toolCallId: 'batch', kind: 'input', question: 'Choose', schemaVersion: 2,
      questions: [{ id: 'q', type: 'single_choice', header: 'Choice', question: 'Choose the target', choices: [{ id: 'a', label: 'Same' }, { id: 'b', label: 'Same' }] }] });
    finishSessionInputRun(conversationId, 'origin-run', 'suspended');
    const command = { id: wait.id, schemaVersion: 2 as const, action: 'answer' as const, expectedVersion: wait.version, idempotencyKey: 'batch-key', answers: [{ questionId: 'q', choiceId: 'a' }] };
    expect(resolveClarification(command).ok).toBe(true);
    expect(resolveClarification({ ...command, answers: [{ questionId: 'q', choiceId: 'b' }] })).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(resolveClarification(command)).toMatchObject({ ok: true, idempotent: true });
    const rows = loadTranscriptRowsForSession(conversationId);
    expect(buildSessionDisplayMessages(rows).some(message => JSON.stringify(message).includes('Choose the target'))).toBe(true);
    expect(buildSessionContextForLlm(rows).some(message => JSON.stringify(message).includes('Choose the target'))).toBe(false);
  });

  it('rolls back the wait and summary if creating the resume input fails', () => {
    const wait = createClarificationWait({ conversationId, runId: 'origin-run', toolCallId: 'batch', kind: 'input', question: 'Details', schemaVersion: 2,
      questions: [{ id: 'details', type: 'text', header: 'Details', question: 'What should we create?' }] });
    finishSessionInputRun(conversationId, 'origin-run', 'suspended');
    getSqliteDatabase().exec("CREATE TEMP TRIGGER fail_clarify_resume BEFORE INSERT ON session_inputs WHEN NEW.kind = 'clarification_resume' BEGIN SELECT RAISE(ABORT, 'injected resume failure'); END");
    expect(() => resolveClarification({ id: wait.id, schemaVersion: 2, action: 'answer', expectedVersion: wait.version, idempotencyKey: 'rollback', answers: [{ questionId: 'details', text: 'A report' }] })).toThrow('injected resume failure');
    expect(getClarification(wait.id)).toMatchObject({ status: 'open', version: wait.version });
    expect(loadTranscriptRowsForSession(conversationId).some(row => 'customType' in row && row.customType === 'clarification_answers')).toBe(false);
  });

  it.each([1, 2] as const)('keeps a personal quick choice visible across reloads without replaying it as model input (v%s)', schemaVersion => {
    getSqliteDatabase().prepare("UPDATE sessions SET custom_data_json = ? WHERE conversation_id = ?")
      .run(JSON.stringify({ assistant: true }), conversationId);
    const choices = [{ id: 'update', label: 'Update the page' }, { id: 'keep', label: 'Leave it as is' }];
    const presentation = schemaVersion === 1 ? { choiceDetails: choices } : { schemaVersion,
      questions: [{ id: 'q', type: 'single_choice' as const, header: 'Choice', question: 'Proceed?', choices }] };
    const wait = createClarificationWait({ conversationId, runId: 'origin-run', toolCallId: 'quick', kind: 'input',
      question: 'Proceed?', ...presentation });
    finishSessionInputRun(conversationId, 'origin-run', 'suspended');
    const command = { id: wait.id, action: 'answer' as const, expectedVersion: wait.version,
      idempotencyKey: 'quick-answer', ...(schemaVersion === 1 ? { response: { choiceId: 'update' } }
        : { schemaVersion, answers: [{ questionId: 'q', choiceId: 'update' }] }) };
    expect(resolveClarification(command).ok).toBe(true);
    expect(resolveClarification(command)).toMatchObject({ ok: true, idempotent: true });
    const rows = loadTranscriptRowsForSession(conversationId);
    expect(transcriptRowsToClientHistory(rows).filter(message => message.metadata?.clarificationChoice)).toMatchObject([
      { role: 'user', content: 'Update the page', metadata: { clarificationChoice: { question: 'Proceed?', choiceId: 'update', choices } } },
    ]);
    expect(buildSessionContextForLlm(rows).some(message => JSON.stringify(message).includes('Update the page'))).toBe(false);
  });

  it('persists an input wait and resumes it after an arbitrarily late answer', () => {
    const createdAt = 1_000;
    const wait = createClarificationWait({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'tool-1',
      kind: 'input',
      question: 'Which environment?',
      choiceDetails: [{ id: 'staging', label: 'staging' }, { id: 'production', label: 'production' }],
      now: createdAt,
    });
    expect(wait.expiresAt).toBeUndefined();
    expect(getActiveClarification(conversationId)?.id).toBe(wait.id);

    finishSessionInputRun(conversationId, 'origin-run', 'suspended');
    const resolved = resolveClarification({
      id: wait.id,
      expectedVersion: wait.version,
      idempotencyKey: 'answer-1',
      action: 'answer',
      response: { text: 'staging' },
      now: createdAt + 7 * 24 * 60 * 60_000,
    });
    expect(resolved).toMatchObject({ ok: true, queued: true, idempotent: false });

    const resume = claimNextSessionInput(conversationId, 'resume-run');
    expect(resume).toMatchObject({ kind: 'clarification_resume' });
    expect(resume?.content).toContain('User response: staging');
    expect(consumeClarificationResume(resume!)).toBe(true);
    expect(getClarification(wait.id)).toMatchObject({ status: 'resolved', answer: 'staging' });
  });

  it('deduplicates tool retries and response retries', () => {
    const first = createClarificationWait({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'tool-1',
      kind: 'input',
      question: 'Choose?',
    });
    const duplicate = createClarificationWait({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'tool-1',
      kind: 'input',
      question: 'Choose?',
    });
    expect(duplicate.id).toBe(first.id);
    finishSessionInputRun(conversationId, 'origin-run', 'suspended');

    const firstResponse = resolveClarification({
      id: first.id,
      expectedVersion: first.version,
      idempotencyKey: 'same-response',
      action: 'answer',
      response: { text: 'A' },
    });
    const retry = resolveClarification({
      id: first.id,
      expectedVersion: first.version,
      idempotencyKey: 'same-response',
      action: 'answer',
      response: { text: 'A' },
    });
    expect(firstResponse).toMatchObject({ ok: true, idempotent: false });
    expect(retry).toMatchObject({ ok: true, idempotent: true });
  });

  it('expires approvals but never auto-approves them', () => {
    const wait = createClarificationWait({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'approval-1',
      kind: 'approval',
      question: 'Allow delete?',
      approval: { operation: 'Run tool' },

      now: 1_000,
    });
    finishSessionInputRun(conversationId, 'origin-run', 'suspended');
    const result = resolveClarification({
      id: wait.id,
      expectedVersion: wait.version,
      idempotencyKey: 'late-approval',
      action: 'answer',
      decision: 'approve',
      now: wait.expiresAt! + 1,
    });
    expect(result).toMatchObject({ ok: false, code: 'EXPIRED' });
    expect(getClarification(wait.id)).toMatchObject({ status: 'expired', resolution: 'cancelled' });
  });

  it('rejects concurrent answers using the wait version', () => {
    const wait = createClarificationWait({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'tool-1',
      kind: 'input',
      question: 'Choose?',
    });
    finishSessionInputRun(conversationId, 'origin-run', 'suspended');
    expect(resolveClarification({
      id: wait.id,
      expectedVersion: wait.version,
      idempotencyKey: 'answer-a',
      action: 'answer',
      response: { text: 'A' },
    })).toMatchObject({ ok: true });
    expect(resolveClarification({
      id: wait.id,
      expectedVersion: wait.version,
      idempotencyKey: 'answer-b',
      action: 'answer',
      response: { text: 'B' },
    })).toMatchObject({ ok: false, code: 'CONFLICT' });
  });

  it('keeps cancel separate from letting the agent decide', () => {
    const cancelled = createClarificationWait({
      conversationId,
      runId: 'origin-run',
      toolCallId: 'tool-cancel',
      kind: 'input',
      question: 'Choose?',

    });
    finishSessionInputRun(conversationId, 'origin-run', 'suspended');
    expect(resolveClarification({
      id: cancelled.id,
      expectedVersion: cancelled.version,
      idempotencyKey: 'cancel-1',
      action: 'cancel',
    })).toMatchObject({ ok: true, queued: false });
    expect(claimNextSessionInput(conversationId, 'after-cancel')).toBeUndefined();

    insertSessionInput({
      id: 'second-origin-input',
      conversationId,
      clientMessageId: 'second-origin-client',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'Continue planning',
      origin: { type: 'system', source: 'internal' },
    });
    claimNextSessionInput(conversationId, 'second-origin-run');
    const delegated = createClarificationWait({
      conversationId,
      runId: 'second-origin-run',
      toolCallId: 'tool-decide',
      kind: 'input',
      question: 'Choose again?',
    });
    finishSessionInputRun(conversationId, 'second-origin-run', 'suspended');
    expect(resolveClarification({
      id: delegated.id,
      expectedVersion: delegated.version,
      idempotencyKey: 'decide-1',
      action: 'agent_decide',
    })).toMatchObject({ ok: true, queued: true });
    expect(claimNextSessionInput(conversationId, 'after-decide')?.content)
      .toContain('Use your best judgment');
  });

  it('preserves authenticated actor and endpoint origin when the same device approves a normal tool wait', () => {
    finishSessionInputRun(conversationId, 'origin-run', 'completed');
    createDevice({
      id: 'phone-1',
      displayName: 'Test Phone',
      platform: 'android',
      publicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'fixture-x', y: 'fixture-y' },
      scopes: DEFAULT_MOBILE_SCOPES,
    });
    const phonePrincipal = { kind: 'device' as const, principalId: 'phone-1', deviceId: 'phone-1', scopes: [...DEFAULT_MOBILE_SCOPES] };
    const otherPrincipal = { kind: 'owner' as const, principalId: 'gateway-owner', scopes: ['gateway.admin'] };
    const phoneOrigin = { type: 'endpoint' as const, endpointId: 'android:phone-1' };
    recordDeviceExecutionActor(conversationId, 'phone-msg-1', phonePrincipal);
    insertSessionInput({
      id: 'phone-input-1',
      conversationId,
      clientMessageId: 'phone-msg-1',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'Read photos',
      origin: phoneOrigin,
    });
    claimNextSessionInput(conversationId, 'phone-run-1');
    const wait = createClarificationWait({
      conversationId,
      runId: 'phone-run-1',
      toolCallId: 'tool-approve-1',
      kind: 'approval',
      question: 'Allow command?',
      approval: { operation: 'Run command' },
    });
    finishSessionInputRun(conversationId, 'phone-run-1', 'suspended');

    const resolved = resolveClarification({
      id: wait.id,
      expectedVersion: wait.version,
      idempotencyKey: 'approve-same-device',
      action: 'answer',
      decision: 'approve',
      responseActor: phonePrincipal,
    });
    expect(resolved).toMatchObject({ ok: true, queued: true });
    const resumed = claimNextSessionInput(conversationId, 'phone-resume-1');
    expect(resumed?.origin).toEqual(phoneOrigin);
    expect(currentDeviceExecutionActor(conversationId, 'phone-resume-1')).toMatchObject({
      kind: 'device',
      principalId: 'gateway-owner',
      deviceId: 'phone-1',
    });

    finishSessionInputRun(conversationId, 'phone-resume-1', 'completed');

    // A different responder keeps its own actor identity without inheriting the original endpoint origin.
    recordDeviceExecutionActor(conversationId, 'phone-msg-2', phonePrincipal);
    insertSessionInput({
      id: 'phone-input-2',
      conversationId,
      clientMessageId: 'phone-msg-2',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'Read photos again',
      origin: phoneOrigin,
    });
    claimNextSessionInput(conversationId, 'phone-run-2');
    const wait2 = createClarificationWait({
      conversationId,
      runId: 'phone-run-2',
      toolCallId: 'tool-approve-2',
      kind: 'approval',
      question: 'Allow command?',
      approval: { operation: 'Run command' },
    });
    finishSessionInputRun(conversationId, 'phone-run-2', 'suspended');

    resolveClarification({
      id: wait2.id,
      expectedVersion: wait2.version,
      idempotencyKey: 'approve-other-actor',
      action: 'answer',
      decision: 'approve',
      responseActor: otherPrincipal,
    });
    const resumed2 = claimNextSessionInput(conversationId, 'phone-resume-2');
    expect(resumed2?.origin).toEqual({ type: 'system', source: 'internal' });
    expect(currentDeviceExecutionActor(conversationId, 'phone-resume-2')).toMatchObject({
      kind: 'owner',
      principalId: 'gateway-owner',
    });
  });
});
