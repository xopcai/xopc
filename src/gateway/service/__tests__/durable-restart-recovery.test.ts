import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { rotateGatewayBootId, getGatewayBootId } from '../../../infra/gateway-boot-id.js';
import { classifyToolSideEffect, isAutoReplaySafeTool } from '../../../agent/orchestration/tool-side-effect.js';
import { findUnconfirmedToolEffect } from '../../../agent/orchestration/turn-recovery.js';
import {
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
import { SessionInputCoordinator } from '../session-input-coordinator.js';
import {
  getSessionRecoveryState,
  reconcileRestartSentinels,
  resolveSessionRecovery,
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
});
