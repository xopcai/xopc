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
  reconcileRestartSentinels,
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

    // Record app-update restart sentinel before stopping
    upsertRestartSentinel({
      conversationId,
      runId: 'run-safe',
      inputId: input.id,
      transcriptId,
      bootId: 'boot-gen-1',
      reason: 'update',
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState();
    const summary = reconcileRestartSentinels();

    expect(summary.resumedConversations).toContain(conversationId);
    expect(summary.skippedConversations).toEqual([]);
    expect(getRestartSentinel(conversationId)?.status).toBe('resumed');

    const requeued = getSessionInputById(conversationId, input.id)!;
    expect(requeued.status).toBe('queued');
    expect(requeued.restartContinuation).toMatchObject({
      restartContinuation: true,
      previousRunId: 'run-safe',
      reason: 'update',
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

  it('skips automatic resume without pausing for review when an irreversible tool is left started in the journal', () => {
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
    expect(summary.skippedConversations).toContain(conversationId);
    expect(getRestartSentinel(conversationId)).toMatchObject({
      status: 'skipped',
      detail: expect.objectContaining({ skipReason: 'unconfirmed_irreversible_side_effect' }),
    });
    expect(readSessionInputControl(conversationId)).toMatchObject({ paused: false, reviewRequired: false });
    expect(getSessionInputById(conversationId, input.id)?.status).toBe('failed');

    const view = getSessionRecoveryState(conversationId);
    expect(view.pausedForReview).toBe(false);
    expect(view.unresolvedTools).toEqual([]);
    expect(view.interruptedInputId).toBeUndefined();

    // New user messages in the conversation are NOT blocked behind the skipped turn.
    const nextMsg = insertSessionInput({
      id: 'msg-after-l3', conversationId, clientMessageId: 'c-after-l3',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'continue manually', origin,
    });
    expect(claimNextSessionInput(conversationId, 'run-after-l3')?.id).toBe(nextMsg.id);
  });

  it('expires stale restart sentinels and settles their interrupted input instead of auto-resuming after prolonged downtime', () => {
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
      reason: 'update',
      now: 1_000,
      ttlMs: 5_000,
    });

    recoverSessionInputState();
    const summary = reconcileRestartSentinels(100_000);
    expect(summary.resumedConversations).toEqual([]);
    expect(summary.skippedConversations).toContain(conversationId);
    expect(getRestartSentinel(conversationId)?.status).toBe('expired');
    expect(getSessionInputById(conversationId, input.id)?.status).toBe('failed');
    expect(readSessionInputControl(conversationId)).toMatchObject({ paused: false, reviewRequired: false });
  });

  it('auto-resumes interrupted research checkpoints after an app update', () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    const cp = createResearchCheckpoint(conversationId, dir, 'Investigate competitor architecture');
    claimResearchCheckpoint(cp, 60_000);

    upsertRestartSentinel({
      conversationId,
      runId: 'run-research-parent',
      transcriptId,
      bootId: 'boot-gen-1',
      reason: 'update',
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

    // Simulate GatewayService.stop({ mode: 'restart', reason: 'update' }) sequence:
    // 1. fence new runs -> 2. record update sentinel for remaining active run -> 3. abort run -> 4. await settlement
    firstCoordinator.beginRestartShutdown();
    upsertRestartSentinel({
      conversationId,
      runId: firstRunId,
      inputId: activeInputId,
      transcriptId,
      bootId: getGatewayBootId(),
      reason: 'update',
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

  it('does not auto-resume conversations after a hard crash or non-update restart', () => {
    const now = Date.now();
    const recent = insertSessionInput({
      id: 'crash-recent', conversationId, clientMessageId: 'c-crash-recent',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'recent crash', origin,
    });
    claimNextSessionInput(conversationId, 'run-crash-recent');
    // Simulate sudden SIGKILL (no update sentinel) recovered 10s later
    recoverSessionInputState(now + 10_000);
    expect(getRestartSentinel(conversationId)).toBeUndefined();

    const summary = reconcileRestartSentinels(now + 10_000);
    expect(summary.resumedConversations).toEqual([]);
    expect(summary.skippedConversations).toContain(conversationId);
    expect(getSessionInputById(conversationId, recent.id)?.status).toBe('failed');
    expect(readSessionInputControl(conversationId)).toMatchObject({ paused: false, reviewRequired: false });
  });

  it('skips non-update graceful_restart sentinels without auto-resuming conversations or research checkpoints', () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    const cp = createResearchCheckpoint(conversationId, dir, 'Background research');
    claimResearchCheckpoint(cp, 60_000);
    const input = insertSessionInput({
      id: 'msg-graceful', conversationId, clientMessageId: 'c-graceful',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'manual restart task', origin,
    });
    claimNextSessionInput(conversationId, 'run-graceful');

    upsertRestartSentinel({
      conversationId,
      runId: 'run-graceful',
      inputId: input.id,
      transcriptId,
      bootId: 'boot-gen-1',
      reason: 'graceful_restart',
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState();
    const summary = reconcileRestartSentinels();

    expect(summary.resumedConversations).toEqual([]);
    expect(summary.resumedResearchCheckpoints).toEqual([]);
    expect(summary.skippedConversations).toContain(conversationId);
    expect(getRestartSentinel(conversationId)).toMatchObject({
      status: 'skipped',
      detail: expect.objectContaining({ skipReason: 'non_update_restart' }),
    });
    expect(getSessionInputById(conversationId, input.id)?.status).toBe('failed');
  });

  it('auto-resumes read-only shell commands like gh pr diff and git status after an app update', () => {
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
      reason: 'update',
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState();
    const summary = reconcileRestartSentinels();

    expect(summary.resumedConversations).toContain(conversationId);
    expect(summary.skippedConversations).toEqual([]);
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
      reason: 'update',
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState();
    const summary = reconcileRestartSentinels();

    expect(summary.resumedConversations).toContain(conversationId);
    expect(summary.skippedConversations).toEqual([]);
    expect(getSessionInputById(conversationId, input.id)?.status).toBe('queued');
  });

  it('auto-resumes reconcilable local edits with a workspace verification recovery note after an app update', () => {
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
      reason: 'update',
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState();
    const summary = reconcileRestartSentinels();

    expect(summary.resumedConversations).toContain(conversationId);
    expect(summary.skippedConversations).toEqual([]);
    const requeued = getSessionInputById(conversationId, input.id)!;
    expect(requeued.status).toBe('queued');
    expect(requeued.restartContinuation?.recoveryNote).toContain('edit_file');
    expect(getSessionRecoveryState(conversationId).unresolvedTools).toEqual([]);
  });

  it('skips re-running a turn that already persisted a visible assistant reply before an app update', () => {
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
    const input = insertSessionInput({
      id: 'msg-replied', conversationId, clientMessageId: 'c-replied',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'summarize status', origin,
    });
    claimNextSessionInput(conversationId, 'run-replied');
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      content: [{ type: 'text', text: 'Here is the completed summary.' }],
      stopReason: 'stop',
      turnId: 'run-replied',
    } as never);
    upsertRestartSentinel({
      conversationId,
      runId: 'run-replied',
      inputId: input.id,
      transcriptId,
      bootId: 'boot-gen-1',
      reason: 'update',
    });

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState();
    const summary = reconcileRestartSentinels();

    expect(summary.resumedConversations).toEqual([]);
    expect(summary.skippedConversations).toContain(conversationId);
    expect(getRestartSentinel(conversationId)).toMatchObject({
      status: 'skipped',
      detail: expect.objectContaining({ skipReason: 'already_replied' }),
    });
    expect(getSessionInputById(conversationId, input.id)?.status).toBe('completed');
    expect(readSessionInputControl(conversationId)).toMatchObject({ paused: false, reviewRequired: false });
  });

  it('cleans up legacy paused_for_review sentinels and stale restart-interrupted inputs on boot without manual confirmation', async () => {
    const convA = conversationId;
    const convB = 'a1b2c3d4-0000-4000-8000-000000000002';
    ensureSessionRecord(convB, dir, { agentId: 'main', name: 'Old interrupted session' });
    const transcriptA = readCurrentTranscriptId(getSqliteDatabase(), convA)!;

    // Session A: legacy paused_for_review sentinel + review_required pause from a previous version
    const inputA = insertSessionInput({
      id: 'msg-legacy-a', conversationId: convA, clientMessageId: 'c-legacy-a',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'deploy prod', origin,
    });
    claimNextSessionInput(convA, 'run-legacy-a');
    beginToolExecutionJournal({
      conversationId: convA,
      transcriptId: transcriptA,
      runId: 'run-legacy-a',
      toolCallId: 'call-legacy-a',
      toolName: 'exec_command',
      args: { cmd: 'curl -X POST https://api.example.com/deploy' },
      sideEffectLevel: 'irreversible',
    });
    upsertRestartSentinel({
      conversationId: convA,
      runId: 'run-legacy-a',
      inputId: inputA.id,
      transcriptId: transcriptA,
      bootId: 'boot-gen-1',
      reason: 'update',
    });
    getSqliteDatabase().prepare(`UPDATE session_inputs
      SET status = 'interrupted', error = 'Gateway restarted during delivery', updated_at_ms = 1000
      WHERE id = ?`).run(inputA.id);
    getSqliteDatabase().prepare(`UPDATE session_input_runtime SET active_run_id = NULL, active_input_id = NULL WHERE conversation_id = ?`).run(convA);
    getSqliteDatabase().prepare(`UPDATE restart_sentinels SET status = 'paused_for_review' WHERE conversation_id = ?`).run(convA);
    getSqliteDatabase().prepare(`INSERT INTO session_input_control(conversation_id, paused, review_required, version)
      VALUES (?, 1, 1, 1) ON CONFLICT(conversation_id) DO UPDATE SET paused = 1, review_required = 1`).run(convA);

    // Session B: stale restart-interrupted message from hours ago with no pending sentinel
    const inputB = insertSessionInput({
      id: 'msg-stale-b', conversationId: convB, clientMessageId: 'c-stale-b',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'old crash', origin,
    });
    claimNextSessionInput(convB, 'run-stale-b');
    getSqliteDatabase().prepare(`UPDATE session_inputs
      SET status = 'interrupted', error = 'Gateway restarted during delivery', updated_at_ms = 1000
      WHERE id = ?`).run(inputB.id);
    getSqliteDatabase().prepare(`UPDATE session_input_runtime SET active_run_id = NULL, active_input_id = NULL WHERE conversation_id = ?`).run(convB);

    rotateGatewayBootId('boot-gen-2');
    recoverSessionInputState(10_000_000);
    const summary = reconcileRestartSentinels(10_000_000);

    expect(summary.resumedConversations).toEqual([]);
    expect(new Set(summary.skippedConversations)).toEqual(new Set([convA, convB]));
    expect(getRestartSentinel(convA)?.status).toBe('skipped');
    expect(getSessionInputById(convA, inputA.id)?.status).toBe('failed');
    expect(getSessionInputById(convB, inputB.id)?.status).toBe('failed');
    expect(readSessionInputControl(convA)).toMatchObject({ paused: false, reviewRequired: false });
    expect(readSessionInputControl(convB)).toMatchObject({ paused: false, reviewRequired: false });
    expect(getSessionRecoveryState(convA).unresolvedTools).toEqual([]);

    // Read-only diagnostic GET /api/sessions/:key/recovery still succeeds cleanly
    const app = new Hono();
    registerSessionsRoutes(app, {
      service: {
        isGatewayReady: () => true,
        sessions: { getSession: async () => ({}) },
      } as never,
    });
    const res = await app.request(`/api/sessions/${convA}/recovery`);
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; payload: { pausedForReview: boolean; unresolvedTools: unknown[] } };
    expect(body.ok).toBe(true);
    expect(body.payload.pausedForReview).toBe(false);
    expect(body.payload.unresolvedTools).toEqual([]);
  });
});
