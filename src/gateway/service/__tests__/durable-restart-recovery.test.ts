import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { rotateGatewayBootId, getGatewayBootId } from '../../../infra/gateway-boot-id.js';
import { classifyToolSideEffect, isAutoReplaySafeTool } from '../../../agent/orchestration/tool-side-effect.js';
import { findUnconfirmedToolEffect } from '../../../agent/orchestration/turn-recovery.js';
import {
  appendTranscriptEntry,
  beginToolExecutionJournal,
  claimNextSessionInput,
  claimResearchCheckpoint,
  closeXopcDatabase,
  createResearchCheckpoint,
  deleteRunStreamCheckpoint,
  ensureSessionRecord,
  findCompletedToolJournalEntry,
  getLatestRunStreamCheckpointForConversation,
  getRestartSentinel,
  getSessionInputById,
  getSessionInputState,
  insertSessionInput,
  openXopcDatabase,
  recoverSessionInputState,
  resetXopcDatabaseSingletonForTest,
  settleToolExecutionJournal,
  upsertRestartSentinel,
  upsertRunStreamCheckpoint,
} from '../../../storage/sqlite/index.js';
import { readSessionInputControl } from '../../../storage/sqlite/session-input-control-repository.js';
import { readCurrentTranscriptId } from '../../../storage/sqlite/session-instance-repository.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { TaskApplicationService } from '../../../tasks/task-application-service.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { registerSessionsRoutes } from '../../hono/routes/sessions.js';
import { SessionInputCoordinator } from '../session-input-coordinator.js';
import {
  getSessionRecoveryState,
  listPendingSessionRecoveries,
  reconcileRestartSentinels,
  resolveSessionRecovery,
  resolveSessionRecoveryBatch,
} from '../restart-recovery.js';

describe('durable restart recovery (P0-P2)', () => {
  let dir: string;
  const conversationId = '78fcccd3-a14f-4a70-87d9-69d9471f63d7';
  const origin = { type: 'endpoint' as const, endpointId: 'endpoint-test' };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-durable-recovery-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    ensureSessionRecord(conversationId, dir, { agentId: 'main' });
    rotateGatewayBootId('boot-gen-1');
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('detects stale TaskRun leases immediately upon Gateway bootId rotation without waiting for lease TTL', () => {
    const created = new TaskApplicationService().create({
      idempotencyKey: 'boot-id-lease',
      title: 'Boot lease recovery',
      priority: 'normal',
      contract: {
        objective: 'Finish work',
        expectedOutputs: [],
        acceptanceCriteria: [],
        constraints: [],
        approvalRequired: [],
        assumptions: [],
        risks: [],
        acceptancePolicy: 'verified_auto',
        outputDestinations: [],
      },
      dependencies: [],
      context: [],
      authorityGrants: [],
      activation: { mode: 'start', executor: { kind: 'agent', agentId: 'main' } },
    });
    expect(created.ok && created.runId).toBeTruthy();
    const runs = new TaskRunRepository();
    const claimed = runs.claimNext({ owner: 'worker-1', leaseMs: 60_000, executorKind: 'agent' })!;
    runs.setStatus({ runId: claimed.id, expectedVersion: claimed.version, from: ['queued'], to: 'running' });

    // Same boot: not expired yet
    expect(runs.listExpiredLeasedRunning(Date.now(), 50, getGatewayBootId())).toEqual([]);

    // Rotate boot ID to simulate fresh Gateway process restart -> immediate detection!
    rotateGatewayBootId('boot-gen-2');
    const stale = runs.listExpiredLeasedRunning(Date.now(), 50, getGatewayBootId());
    expect(stale.map((r) => r.id)).toEqual([claimed.id]);
  });

  it('distinguishes restart-interrupted assistant aborts from user cancellations', () => {
    const restartAborted = [
      { role: 'user', content: 'run task' },
      { role: 'assistant', content: [], stopReason: 'aborted', metadata: { interruptedByRestart: true } },
    ];
    expect(findUnconfirmedToolEffect(restartAborted)).toBeUndefined();

    const userAborted = [
      { role: 'user', content: 'run task' },
      { role: 'assistant', content: [], stopReason: 'aborted' },
    ];
    expect(findUnconfirmedToolEffect(userAborted)).toEqual({ cause: 'aborted_turn' });
  });

  it('blocks queued follow-up messages behind an interrupted head-of-line message and pauses for review', () => {
    insertSessionInput({
      id: 'msg-1', conversationId, clientMessageId: 'c1',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'first', origin,
    });
    insertSessionInput({
      id: 'msg-2', conversationId, clientMessageId: 'c2',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'second', origin,
    });
    claimNextSessionInput(conversationId, 'run-1');

    // Crash without a graceful restart sentinel -> msg-1 becomes interrupted, msg-2 must NOT jump ahead
    recoverSessionInputState();
    expect(readSessionInputControl(conversationId)).toMatchObject({ paused: true, reviewRequired: true });
    expect(claimNextSessionInput(conversationId, 'run-2')).toBeUndefined();
  });

  it('auto-resumes safe interrupted sessions with a fresh restart sentinel and deduplicates completed journaled tools', () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    const input = insertSessionInput({
      id: 'msg-safe', conversationId, clientMessageId: 'c-safe',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'safe task', origin,
    });
    claimNextSessionInput(conversationId, 'run-safe');

    // A non-read-only tool completed cleanly before restart
    beginToolExecutionJournal({
      conversationId,
      transcriptId,
      runId: 'run-safe',
      toolCallId: 'call-1',
      toolName: 'write_file',
      args: { path: 'a.txt', content: 'hello' },
      sideEffectLevel: 'reconcilable',
    });
    settleToolExecutionJournal({
      conversationId,
      transcriptId,
      toolCallId: 'call-1',
      status: 'completed',
      result: [{ type: 'text', text: 'wrote a.txt' }],
    });

    // Record graceful restart sentinel before stopping
    upsertRestartSentinel({
      conversationId,
      runId: 'run-safe',
      inputId: input.id,
      transcriptId,
      bootId: 'boot-gen-1',
      reason: 'graceful_restart',
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState();
    const summary = reconcileRestartSentinels();

    expect(summary.resumedConversations).toContain(conversationId);
    expect(summary.pausedConversations).toEqual([]);
    expect(getRestartSentinel(conversationId)?.status).toBe('resumed');

    const requeued = getSessionInputById(conversationId, input.id)!;
    expect(requeued.status).toBe('queued');
    expect(requeued.restartContinuation).toMatchObject({
      restartContinuation: true,
      previousRunId: 'run-safe',
      reason: 'graceful_restart',
    });

    // Completed tool is found in durable journal regardless of argument key order
    const recorded = findCompletedToolJournalEntry({
      conversationId,
      transcriptId,
      toolName: 'write_file',
      args: { content: 'hello', path: 'a.txt' },
    });
    expect(recorded?.status).toBe('completed');
    expect(recorded?.result).toEqual([{ type: 'text', text: 'wrote a.txt' }]);
  });

  it('pauses for L3 review when an irreversible tool is left started in the journal, and resolves cleanly via user action', () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    const input = insertSessionInput({
      id: 'msg-l3', conversationId, clientMessageId: 'c-l3',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'send email', origin,
    });
    claimNextSessionInput(conversationId, 'run-l3');

    // L3 tool started but Gateway died before settlement!
    beginToolExecutionJournal({
      conversationId,
      transcriptId,
      runId: 'run-l3',
      toolCallId: 'call-l3',
      toolName: 'exec_command',
      args: { command: 'curl -X POST https://example.com/pay' },
      sideEffectLevel: classifyToolSideEffect('exec_command'),
    });
    expect(isAutoReplaySafeTool(classifyToolSideEffect('exec_command'))).toBe(false);
    expect(isAutoReplaySafeTool(classifyToolSideEffect('read_file'))).toBe(true);

    upsertRestartSentinel({
      conversationId,
      runId: 'run-l3',
      inputId: input.id,
      transcriptId,
      bootId: 'boot-gen-1',
      reason: 'update',
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState();
    const summary = reconcileRestartSentinels();

    expect(summary.resumedConversations).toEqual([]);
    expect(summary.pausedConversations).toContain(conversationId);
    expect(getRestartSentinel(conversationId)?.status).toBe('paused_for_review');

    const view = getSessionRecoveryState(conversationId);
    expect(view.pausedForReview).toBe(true);
    expect(view.unresolvedTools).toHaveLength(1);
    expect(view.unresolvedTools[0]?.toolName).toBe('exec_command');

    // User confirms the effect already applied and chooses to continue
    const resolved = resolveSessionRecovery({
      conversationId,
      action: 'mark_completed_and_resume',
    });
    expect(resolved).toEqual({ ok: true, shouldDrain: true });
    expect(readSessionInputControl(conversationId)).toMatchObject({ paused: false, reviewRequired: false });
    expect(getSessionInputById(conversationId, input.id)?.status).toBe('queued');
    expect(getSessionRecoveryState(conversationId).unresolvedTools).toEqual([]);
  });

  it('expires stale restart sentinels instead of auto-resuming after prolonged downtime', () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    const input = insertSessionInput({
      id: 'msg-expired', conversationId, clientMessageId: 'c-expired',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'old work', origin,
    });
    claimNextSessionInput(conversationId, 'run-old');
    upsertRestartSentinel({
      conversationId,
      runId: 'run-old',
      inputId: input.id,
      transcriptId,
      bootId: 'boot-gen-1',
      reason: 'graceful_restart',
      now: 1_000,
      ttlMs: 5_000,
    });

    recoverSessionInputState();
    const summary = reconcileRestartSentinels(100_000);
    expect(summary.resumedConversations).toEqual([]);
    expect(getRestartSentinel(conversationId)?.status).toBe('expired');
    expect(getSessionInputById(conversationId, input.id)?.status).toBe('interrupted');
  });

  it('auto-resumes interrupted research checkpoints after a fresh graceful restart', () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    const cp = createResearchCheckpoint(conversationId, dir, 'Investigate competitor architecture');
    claimResearchCheckpoint(cp, 60_000);

    upsertRestartSentinel({
      conversationId,
      runId: 'run-research-parent',
      transcriptId,
      bootId: 'boot-gen-1',
      reason: 'graceful_restart',
    });

    rotateGatewayBootId('boot-gen-2');
    const summary = reconcileRestartSentinels();
    expect(summary.resumedResearchCheckpoints).toEqual([cp.id]);
    expect(summary.resumedConversations).toContain(conversationId);
    expect(getSessionInputState(conversationId).inputs.some((row) => row.clientMessageId === `research-resume:${cp.id}`)).toBe(true);
  });

  it('persists and cleans up run stream checkpoints', () => {
    upsertRunStreamCheckpoint({
      runId: 'run-stream-1',
      conversationId,
      lastSeq: 42,
      snapshot: { phase: 'responding', textPreview: 'Partial answer...' },
    });
    const cp = getLatestRunStreamCheckpointForConversation(conversationId);
    expect(cp).toMatchObject({
      runId: 'run-stream-1',
      lastSeq: 42,
      snapshot: { phase: 'responding', textPreview: 'Partial answer...' },
    });
    deleteRunStreamCheckpoint('run-stream-1');
    expect(getLatestRunStreamCheckpointForConversation(conversationId)).toBeUndefined();
  });

  it('settles aborted runs as interrupted during graceful restart and auto-resumes on reboot', async () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    let finishFirst!: (result: { status: string; summary: string }) => void;
    let firstRunId = '';
    const firstCoordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      prepareAttachments: async () => undefined,
      prepareContexts: async () => [],
      steer: async () => false,
      emit: () => {},
      execute: async (input) => {
        firstRunId = input.runId;
        return new Promise<{ status: string; summary: string }>((resolve) => {
          finishFirst = resolve;
        });
      },
    });

    await firstCoordinator.submit({
      conversationId,
      clientMessageId: 'graceful-e2e',
      delivery: 'next',
      content: 'Finish my report',
      origin,
    });
    // Wait until the run is actively executing
    while (!firstRunId) await new Promise((r) => setTimeout(r, 10));
    const activeInputId = getSessionInputState(conversationId).activeInputId!;

    // Simulate GatewayService.stop({ mode: 'restart' }) sequence:
    // 1. fence new runs -> 2. record sentinel for remaining active run -> 3. abort run -> 4. await settlement
    firstCoordinator.beginRestartShutdown();
    upsertRestartSentinel({
      conversationId,
      runId: firstRunId,
      inputId: activeInputId,
      transcriptId,
      bootId: getGatewayBootId(),
      reason: 'graceful_restart',
    });
    finishFirst({ status: 'aborted', summary: 'gateway_restart' });
    await firstCoordinator.waitForActiveSettlements(1_000);

    // Must settle as 'interrupted', NOT 'cancelled'
    expect(getSessionInputById(conversationId, activeInputId)?.status).toBe('interrupted');

    // Simulate new Gateway process boot
    rotateGatewayBootId('boot-gen-2');
    const resumedExecutions: string[] = [];
    const secondCoordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      prepareAttachments: async () => undefined,
      prepareContexts: async () => [],
      steer: async () => false,
      emit: () => {},
      execute: async (input) => {
        resumedExecutions.push(input.content);
        return { status: 'ok', summary: 'done' };
      },
    });
    secondCoordinator.recover();
    await secondCoordinator.waitForCompletion(conversationId, 'graceful-e2e');

    expect(resumedExecutions).toEqual(['Finish my report']);
    expect(getRestartSentinel(conversationId)?.status).toBe('resumed');
  });

  it('scopes tool journal deduplication to the current turn window via sinceMs', () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    // Turn 1 wrote a.txt at t=1000
    beginToolExecutionJournal({
      conversationId,
      transcriptId,
      runId: 'turn-1',
      toolCallId: 'call-turn-1',
      toolName: 'write_file',
      args: { path: 'a.txt', content: 'v1' },
      sideEffectLevel: 'reconcilable',
      now: 1_000,
    });
    settleToolExecutionJournal({
      conversationId,
      transcriptId,
      toolCallId: 'call-turn-1',
      status: 'completed',
      result: [{ type: 'text', text: 'wrote v1' }],
      now: 1_100,
    });

    // Turn 5 started at t=5000: must NOT be blocked by Turn 1's historical entry
    expect(findCompletedToolJournalEntry({
      conversationId,
      transcriptId,
      toolName: 'write_file',
      args: { path: 'a.txt', content: 'v1' },
      sinceMs: 5_000,
    })).toBeUndefined();

    // Turn 5 completes at t=5200: recovery within Turn 5 MUST deduplicate it
    beginToolExecutionJournal({
      conversationId,
      transcriptId,
      runId: 'turn-5',
      toolCallId: 'call-turn-5',
      toolName: 'write_file',
      args: { path: 'a.txt', content: 'v1' },
      sideEffectLevel: 'reconcilable',
      now: 5_200,
    });
    settleToolExecutionJournal({
      conversationId,
      transcriptId,
      toolCallId: 'call-turn-5',
      status: 'completed',
      result: [{ type: 'text', text: 'wrote v1 again' }],
      now: 5_300,
    });
    expect(findCompletedToolJournalEntry({
      conversationId,
      transcriptId,
      toolName: 'write_file',
      args: { path: 'a.txt', content: 'v1' },
      sinceMs: 5_000,
    })?.toolCallId).toBe('call-turn-5');
  });

  it('auto-recovers a recent hard crash through the same safety gate, while leaving old crashes interrupted', () => {
    const now = Date.now();
    const recent = insertSessionInput({
      id: 'crash-recent', conversationId, clientMessageId: 'c-crash-recent',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'recent crash', origin,
    });
    claimNextSessionInput(conversationId, 'run-crash-recent');
    // Simulate sudden SIGKILL (no prior graceful sentinel) recovered 10s later
    recoverSessionInputState(now + 10_000);
    expect(getRestartSentinel(conversationId)).toMatchObject({ reason: 'crash', status: 'pending' });

    const summary = reconcileRestartSentinels(now + 10_000);
    expect(summary.resumedConversations).toContain(conversationId);
    expect(getSessionInputById(conversationId, recent.id)?.status).toBe('queued');
  });

  it('auto-resumes read-only shell commands like gh pr diff and git status without pausing for review', () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    expect(classifyToolSideEffect('exec_command', { cmd: 'gh pr diff 14499 | head -n 50' })).toBe('read_only');
    expect(classifyToolSideEffect('exec_command', { cmd: 'git status && git diff --stat' })).toBe('read_only');
    expect(classifyToolSideEffect('exec_command', { cmd: 'pnpm test' })).toBe('reconcilable');
    expect(classifyToolSideEffect('exec_command', { cmd: 'curl -X POST https://example.com/pay' })).toBe('irreversible');
    expect(classifyToolSideEffect('exec_command', { cmd: 'git diff > /tmp/out.txt' })).toBe('irreversible');

    const input = insertSessionInput({
      id: 'msg-pr-review', conversationId, clientMessageId: 'c-pr-review',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued',
      content: '/code-review https://github.com/org/repo/pull/14499', origin,
    });
    claimNextSessionInput(conversationId, 'run-pr-review');

    beginToolExecutionJournal({
      conversationId,
      transcriptId,
      runId: 'run-pr-review',
      toolCallId: 'call-gh-diff',
      toolName: 'exec_command',
      args: { cmd: 'gh pr diff 14499 | head -n 50' },
      sideEffectLevel: classifyToolSideEffect('exec_command', { cmd: 'gh pr diff 14499 | head -n 50' }),
    });

    upsertRestartSentinel({
      conversationId,
      runId: 'run-pr-review',
      inputId: input.id,
      transcriptId,
      bootId: 'boot-gen-1',
      reason: 'graceful_restart',
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState();
    const summary = reconcileRestartSentinels();

    expect(summary.resumedConversations).toContain(conversationId);
    expect(summary.pausedConversations).toEqual([]);
    expect(getSessionInputById(conversationId, input.id)?.status).toBe('queued');
  });

  it('does not falsely pause when an earlier failed tool call in the turn was already acknowledged by a later assistant turn', () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    const input = insertSessionInput({
      id: 'msg-ack-err', conversationId, clientMessageId: 'c-ack-err',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued',
      content: 'review PR 14499', origin,
    });
    claimNextSessionInput(conversationId, 'run-ack-err');

    // Transcript contains an earlier failed tool call followed by a later completed assistant step.
    appendTranscriptEntry(conversationId, { role: 'user', content: 'review PR 14499', timestamp: 1 });
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'tc-old', name: 'exec_command', arguments: { cmd: 'git show missing-ref' } }],
      stopReason: 'toolUse',
      timestamp: 2,
    });
    appendTranscriptEntry(conversationId, {
      role: 'toolResult',
      toolCallId: 'tc-old',
      toolName: 'exec_command',
      content: [{ type: 'text', text: 'fatal: bad object missing-ref' }],
      isError: true,
      timestamp: 3,
    });
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      content: [{ type: 'text', text: 'Ref not found locally, fetching diff via gh instead.' }],
      stopReason: 'stop',
      timestamp: 4,
    });
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      content: [],
      stopReason: 'aborted',
      metadata: { interruptedByRestart: true },
      timestamp: 5,
    });

    upsertRestartSentinel({
      conversationId,
      runId: 'run-ack-err',
      inputId: input.id,
      transcriptId,
      bootId: 'boot-gen-1',
      reason: 'graceful_restart',
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState();
    const summary = reconcileRestartSentinels();

    expect(summary.resumedConversations).toContain(conversationId);
    expect(summary.pausedConversations).toEqual([]);
    expect(getSessionInputById(conversationId, input.id)?.status).toBe('queued');
  });

  it('auto-resumes reconcilable local edits with a workspace verification recovery note', () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    const input = insertSessionInput({
      id: 'msg-edit', conversationId, clientMessageId: 'c-edit',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued',
      content: 'update README', origin,
    });
    claimNextSessionInput(conversationId, 'run-edit');

    beginToolExecutionJournal({
      conversationId,
      transcriptId,
      runId: 'run-edit',
      toolCallId: 'call-edit-1',
      toolName: 'edit_file',
      args: { path: 'README.md', oldText: 'a', newText: 'b' },
      sideEffectLevel: classifyToolSideEffect('edit_file'),
    });

    upsertRestartSentinel({
      conversationId,
      runId: 'run-edit',
      inputId: input.id,
      transcriptId,
      bootId: 'boot-gen-1',
      reason: 'graceful_restart',
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState();
    const summary = reconcileRestartSentinels();

    expect(summary.resumedConversations).toContain(conversationId);
    expect(summary.pausedConversations).toEqual([]);
    const requeued = getSessionInputById(conversationId, input.id)!;
    expect(requeued.status).toBe('queued');
    expect(requeued.restartContinuation?.recoveryNote).toContain('edit_file');
    expect(getSessionRecoveryState(conversationId).unresolvedTools).toEqual([]);
  });

  it('recovers long-running runs that had recent stream activity even when input was claimed over 2 minutes ago', () => {
    const startMs = 1_000_000;
    const input = insertSessionInput({
      id: 'msg-long', conversationId, clientMessageId: 'c-long',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued',
      content: 'long code review', origin,
    });
    claimNextSessionInput(conversationId, 'run-long');
    // Simulate input claimed 10 minutes ago, but stream checkpoint updated 30 seconds before crash.
    getSqliteDatabase()
      .prepare('UPDATE session_inputs SET updated_at_ms = ? WHERE id = ?')
      .run(startMs - 10 * 60_000, input.id);
    getSqliteDatabase()
      .prepare('UPDATE session_input_runtime SET updated_at_ms = ? WHERE conversation_id = ?')
      .run(startMs - 10 * 60_000, conversationId);
    upsertRunStreamCheckpoint({
      runId: 'run-long',
      conversationId,
      lastSeq: 99,
      snapshot: { phase: 'responding', textPreview: 'Still reviewing...' },
      now: startMs - 30_000,
    });

    recoverSessionInputState(startMs);
    expect(getRestartSentinel(conversationId)).toMatchObject({ reason: 'crash', status: 'pending' });
    const summary = reconcileRestartSentinels(startMs);
    expect(summary.resumedConversations).toContain(conversationId);
    expect(getSessionInputById(conversationId, input.id)?.status).toBe('queued');
  });

  it('lists all pending recoveries across sessions and resolves them in a single batch call and via HTTP routes', async () => {
    const convA = conversationId;
    const convB = 'a1b2c3d4-0000-4000-8000-000000000002';
    ensureSessionRecord(convB, dir, { agentId: 'main', name: 'PR #14499 Review' });
    const transcriptA = readCurrentTranscriptId(getSqliteDatabase(), convA)!;

    // Session A: paused for review due to irreversible curl POST
    const inputA = insertSessionInput({
      id: 'msg-a', conversationId: convA, clientMessageId: 'c-a',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'deploy prod', origin,
    });
    claimNextSessionInput(convA, 'run-a');
    beginToolExecutionJournal({
      conversationId: convA,
      transcriptId: transcriptA,
      runId: 'run-a',
      toolCallId: 'call-a',
      toolName: 'exec_command',
      args: { cmd: 'curl -X POST https://api.example.com/deploy' },
      sideEffectLevel: 'irreversible',
    });
    upsertRestartSentinel({
      conversationId: convA,
      runId: 'run-a',
      inputId: inputA.id,
      transcriptId: transcriptA,
      bootId: 'boot-gen-1',
      reason: 'update',
    });

    // Session B: interrupted input whose sentinel expired (no unconfirmed side effects)
    const inputB = insertSessionInput({
      id: 'msg-b', conversationId: convB, clientMessageId: 'c-b',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'review pull request', origin,
    });
    claimNextSessionInput(convB, 'run-b');
    upsertRestartSentinel({
      conversationId: convB,
      runId: 'run-b',
      inputId: inputB.id,
      transcriptId: readCurrentTranscriptId(getSqliteDatabase(), convB)!,
      bootId: 'boot-gen-1',
      reason: 'graceful_restart',
      now: 1_000,
      ttlMs: 5_000,
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState(100_000);
    reconcileRestartSentinels(100_000);

    const pending = listPendingSessionRecoveries();
    expect(pending).toHaveLength(2);
    const byId = new Map(pending.map((item) => [item.conversationId, item]));
    expect(byId.get(convA)).toMatchObject({
      hasUnconfirmedSideEffects: true,
      pausedForReview: true,
      unresolvedTools: [expect.objectContaining({ toolName: 'exec_command' })],
    });
    expect(byId.get(convB)).toMatchObject({
      title: 'PR #14499 Review',
      hasUnconfirmedSideEffects: false,
      unresolvedTools: [],
    });

    // Verify HTTP routes GET /api/session-recoveries & POST /api/session-recoveries/resolve
    const emit = vi.fn();
    const drainSessionInputs = vi.fn(async () => {});
    const app = new Hono();
    registerSessionsRoutes(app, {
      service: {
        isGatewayReady: () => true,
        emit,
        getSessionInputState: (key: string) => getSessionInputState(key),
        drainSessionInputs,
        sessions: { getSession: async () => ({}) },
      } as never,
    });

    const listRes = await app.request('/api/session-recoveries');
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json() as { ok: boolean; payload: { recoveries: unknown[] } };
    expect(listBody.ok).toBe(true);
    expect(listBody.payload.recoveries).toHaveLength(2);

    const batchRes = await app.request('/api/session-recoveries/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'mark_completed_and_resume' }),
    });
    expect(batchRes.status).toBe(200);
    const batchBody = await batchRes.json() as {
      ok: boolean;
      payload: { resolved: string[]; drained: string[]; recoveries: unknown[] };
    };
    expect(batchBody.ok).toBe(true);
    expect(new Set(batchBody.payload.resolved)).toEqual(new Set([convA, convB]));
    expect(new Set(batchBody.payload.drained)).toEqual(new Set([convA, convB]));
    expect(batchBody.payload.recoveries).toEqual([]);
    expect(drainSessionInputs).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenCalledWith('session.recovery.changed', expect.objectContaining({ pendingCount: 0 }));

    // Re-running batch resolve when empty is a clean no-op
    expect(resolveSessionRecoveryBatch({ action: 'retry_and_resume' })).toEqual({
      resolved: [],
      drained: [],
      failed: [],
    });
  });
});
