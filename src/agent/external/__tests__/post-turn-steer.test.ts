import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectStore } from '../../../projects/project-store.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../storage/sqlite/connection.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import type { ExternalAgentDriver } from '../types.js';

const checkpointGate = vi.hoisted(() => ({
  onBeforeStart: undefined as (() => void) | undefined,
  beforePromise: undefined as Promise<void> | undefined,
  onAfterStart: undefined as (() => void) | undefined,
  afterPromise: undefined as Promise<void> | undefined,
}));

const mockDrivers = vi.hoisted(() => new Map<string, ExternalAgentDriver>());

vi.mock('../checkpoint.js', () => ({
  captureTurnCheckpoint: vi.fn(async (input: { stage: 'before' | 'after' }) => {
    if (input.stage === 'before') {
      checkpointGate.onBeforeStart?.();
      if (checkpointGate.beforePromise) await checkpointGate.beforePromise;
    }
    if (input.stage === 'after') {
      checkpointGate.onAfterStart?.();
      if (checkpointGate.afterPromise) await checkpointGate.afterPromise;
    }
    return { ref: `refs/xopc/checkpoints/test/${input.stage}`, treeSha: 'tree-sha', commitSha: 'commit-sha' };
  }),
  computeTurnCheckpointDiff: vi.fn(async () => ({
    files: [], added: 0, removed: 0, diff: '', diffTruncated: false, beforeRef: 'before', afterRef: 'after',
  })),
}));

vi.mock('../registry.js', () => ({
  getExternalAgentDriver: (kind: string) => {
    const driver = mockDrivers.get(kind);
    if (!driver) throw new Error(`Missing mock driver for ${kind}`);
    return driver;
  },
}));

import { runExternalProjectTurn, steerExternalTurn } from '../turn-runner.js';

let root = '';

afterEach(() => {
  closeXopcDatabase();
  mockDrivers.clear();
  checkpointGate.onBeforeStart = undefined;
  checkpointGate.beforePromise = undefined;
  checkpointGate.onAfterStart = undefined;
  checkpointGate.afterPromise = undefined;
  if (root) {
    rmSync(root, { recursive: true, force: true });
    root = '';
  }
});

describe('external turn post-reply steering cutoff', () => {
  it.each(['interrupt_restart', 'native'] as const)(
    'rejects steers immediately during post-turn checkpointing in %s mode',
    async (steeringMode) => {
      root = mkdtempSync(join(tmpdir(), `xopc-post-turn-steer-${steeringMode}-`));
      openXopcDatabase({ path: join(root, 'xopc.db') });
      const project = new ProjectStore().create({ name: 'Post-turn Steer', workspaceRoot: root });
      const session = createConversation({ agentId: 'claude', projectId: project.id }, root);

      let releaseAfterCheckpoint!: () => void;
      let afterStartedResolve!: () => void;
      const afterStarted = new Promise<void>((resolve) => { afterStartedResolve = resolve; });
      checkpointGate.afterPromise = new Promise<void>((resolve) => { releaseAfterCheckpoint = resolve; });
      checkpointGate.onAfterStart = afterStartedResolve;

      mockDrivers.set('claude', {
        kind: 'claude',
        label: 'Mock External',
        capabilities: {
          steeringMode,
          supportsAttachments: false,
          supportsCompaction: false,
          supportsFork: false,
          supportsRollback: false,
          supportsThinking: false,
          supportsModelSelection: false,
          supportsServiceTier: false,
          supportsPlanMode: false,
          supportsMcp: false,
        },
        probe: vi.fn(),
        runTurn: vi.fn(async ({ emit, registerSteerHandler }) => {
          if (steeringMode === 'native') {
            registerSteerHandler?.(async () => {});
          }
          emit({ type: 'text_delta', messageId: 'm1', delta: 'Finished reply.' });
          emit({ type: 'message_end', messageId: 'm1' });
          registerSteerHandler?.(null);
          emit({ type: 'turn_done', status: 'completed' });
        }),
      } as unknown as ExternalAgentDriver);

      const turn = Array.fromAsync(runExternalProjectTurn({
        conversationId: session.key,
        transcriptId: session.transcriptId!,
        agentId: 'claude',
        execution: { kind: 'claude' },
        runId: `run-${steeringMode}`,
        content: 'Do the review',
        hasAttachmentsOrContext: false,
        signal: new AbortController().signal,
      }));

      await afterStarted;

      const startedAt = Date.now();
      const accepted = await steerExternalTurn(session.key, 'Fix and push', `run-${steeringMode}`, {
        clientMessageId: `steer-${steeringMode}`,
      });
      const elapsedMs = Date.now() - startedAt;

      expect(accepted).toBe(false);
      // Must fail fast instead of blocking on NATIVE_STEER_READY_TIMEOUT_MS (5000ms).
      expect(elapsedMs).toBeLessThan(1_000);

      releaseAfterCheckpoint();
      const events = await turn;
      expect(events.some((event) => event.type === 'user_message' && event.content === 'Fix and push')).toBe(false);
    },
  );

  it('absorbs interrupt_restart steers queued during pre-turn checkpointing before the first attempt starts', async () => {
    root = mkdtempSync(join(tmpdir(), 'xopc-pre-attempt-steer-'));
    openXopcDatabase({ path: join(root, 'xopc.db') });
    const project = new ProjectStore().create({ name: 'Pre-attempt Steer', workspaceRoot: root });
    const session = createConversation({ agentId: 'agy', projectId: project.id }, root);

    let releaseBeforeCheckpoint!: () => void;
    let beforeStartedResolve!: () => void;
    const beforeStarted = new Promise<void>((resolve) => { beforeStartedResolve = resolve; });
    checkpointGate.beforePromise = new Promise<void>((resolve) => { releaseBeforeCheckpoint = resolve; });
    checkpointGate.onBeforeStart = beforeStartedResolve;

    const seenPrompts: string[] = [];
    mockDrivers.set('agy', {
      kind: 'agy',
      label: 'Mock AGY',
      capabilities: {
        steeringMode: 'interrupt_restart',
        supportsAttachments: true,
        supportsCompaction: false,
        supportsFork: false,
        supportsRollback: false,
        supportsThinking: false,
        supportsModelSelection: false,
        supportsServiceTier: false,
        supportsPlanMode: false,
        supportsMcp: false,
      },
      probe: vi.fn(),
      runTurn: vi.fn(async ({ content, emit }) => {
        seenPrompts.push(content);
        emit({ type: 'text_delta', messageId: 'm1', delta: 'Handled both.' });
        emit({ type: 'message_end', messageId: 'm1' });
        emit({ type: 'turn_done', status: 'completed' });
      }),
    } as unknown as ExternalAgentDriver);

    const turn = Array.fromAsync(runExternalProjectTurn({
      conversationId: session.key,
      transcriptId: session.transcriptId!,
      agentId: 'agy',
      execution: { kind: 'agy' },
      runId: 'run-pre-attempt',
      content: 'Initial task',
      hasAttachmentsOrContext: false,
      signal: new AbortController().signal,
    }));

    await beforeStarted;

    let handled = false;
    const accepted = await steerExternalTurn(session.key, 'Focus on PR comment', 'run-pre-attempt', {
      clientMessageId: 'steer-pre-1',
      onHandled: () => { handled = true; },
    });
    expect(accepted).toBe(true);

    releaseBeforeCheckpoint();
    const events = await turn;

    expect(handled).toBe(true);
    expect(seenPrompts).toHaveLength(1);
    expect(seenPrompts[0]).toContain('Initial task');
    expect(seenPrompts[0]).toContain('Focus on PR comment');
    expect(events.some((event) =>
      event.type === 'user_message'
      && event.content === 'Focus on PR comment'
      && (event.metadata as { steered?: boolean; clientMessageId?: string } | undefined)?.steered === true
      && (event.metadata as { clientMessageId?: string } | undefined)?.clientMessageId === 'steer-pre-1',
    )).toBe(true);
  });

  it('carries forward the initial prompt when an interrupt_restart steer cancels attempt 0 before any runtime output', async () => {
    root = mkdtempSync(join(tmpdir(), 'xopc-pre-output-steer-'));
    openXopcDatabase({ path: join(root, 'xopc.db') });
    const project = new ProjectStore().create({ name: 'Pre-output Steer', workspaceRoot: root });
    const session = createConversation({ agentId: 'agy', projectId: project.id }, root);

    let attempt0StartedResolve!: () => void;
    const attempt0Started = new Promise<void>((resolve) => { attempt0StartedResolve = resolve; });
    const seenPrompts: string[] = [];
    let attempt = 0;

    mockDrivers.set('agy', {
      kind: 'agy',
      label: 'Mock AGY',
      transcriptProvider: 'google-antigravity',
      transcriptApi: 'acp',
      defaultModelName: 'antigravity',
      capabilities: {
        steeringMode: 'interrupt_restart',
        supportsAttachments: true,
        managesOwnModel: true,
        requiresWorkspace: true,
        requiresWorkspaceWrite: true,
      },
      probe: vi.fn(),
      runTurn: vi.fn(async ({ content, emit, signal }) => {
        attempt += 1;
        seenPrompts.push(content);
        if (attempt === 1) {
          // Simulate ACP binding/loading session before session/prompt produces any output.
          emit({ type: 'session_bound', nativeSessionId: 'native-agy-1', model: 'gemini-4-neon' });
          attempt0StartedResolve();
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          emit({ type: 'turn_done', status: 'interrupted' });
          return;
        }
        emit({ type: 'text_delta', itemId: 'm1', delta: 'Saw both parts.' });
        emit({ type: 'text_done', itemId: 'm1', text: 'Saw both parts.' });
        emit({ type: 'turn_done', status: 'completed' });
      }),
    } as unknown as ExternalAgentDriver);

    const turn = Array.fromAsync(runExternalProjectTurn({
      conversationId: session.key,
      transcriptId: session.transcriptId!,
      agentId: 'agy',
      execution: { kind: 'agy' },
      runId: 'run-pre-output',
      content: 'First half of sentence',
      hasAttachmentsOrContext: false,
      signal: new AbortController().signal,
    }));

    await attempt0Started;

    const accepted = await steerExternalTurn(session.key, 'second half of sentence', 'run-pre-output', {
      clientMessageId: 'steer-second-half',
    });
    expect(accepted).toBe(true);

    const events = await turn;
    expect(seenPrompts).toEqual([
      'First half of sentence',
      'First half of sentence\n\nsecond half of sentence',
    ]);
    expect(events.some((event) => event.type === 'user_message' && event.content === 'second half of sentence')).toBe(true);
  });

  it('preserves the first steer when two consecutive interrupt_restart steers arrive across a pre-output restart', async () => {
    root = mkdtempSync(join(tmpdir(), 'xopc-consecutive-steer-'));
    openXopcDatabase({ path: join(root, 'xopc.db') });
    const project = new ProjectStore().create({ name: 'Consecutive Steer', workspaceRoot: root });
    const session = createConversation({ agentId: 'agy', projectId: project.id }, root);

    let attempt0StreamingResolve!: () => void;
    const attempt0Streaming = new Promise<void>((resolve) => { attempt0StreamingResolve = resolve; });
    let attempt1BootingResolve!: () => void;
    const attempt1Booting = new Promise<void>((resolve) => { attempt1BootingResolve = resolve; });

    const seenPrompts: string[] = [];
    let attempt = 0;

    mockDrivers.set('agy', {
      kind: 'agy',
      label: 'Mock AGY',
      transcriptProvider: 'google-antigravity',
      transcriptApi: 'acp',
      defaultModelName: 'antigravity',
      capabilities: {
        steeringMode: 'interrupt_restart',
        supportsAttachments: true,
        managesOwnModel: true,
        requiresWorkspace: true,
        requiresWorkspaceWrite: true,
      },
      probe: vi.fn(),
      runTurn: vi.fn(async ({ content, emit, signal }) => {
        attempt += 1;
        seenPrompts.push(content);
        if (attempt === 1) {
          emit({ type: 'session_bound', nativeSessionId: 'native-agy-2', model: 'gemini-4-neon' });
          emit({ type: 'text_delta', itemId: 'm0', delta: 'Working on initial task...' });
          attempt0StreamingResolve();
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          emit({ type: 'turn_done', status: 'interrupted' });
          return;
        }
        if (attempt === 2) {
          // Attempt 1 (carrying steer 1) is still booting / waiting for first token when steer 2 arrives.
          attempt1BootingResolve();
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          emit({ type: 'turn_done', status: 'interrupted' });
          return;
        }
        emit({ type: 'text_delta', itemId: 'm2', delta: 'Handled both steers.' });
        emit({ type: 'text_done', itemId: 'm2', text: 'Handled both steers.' });
        emit({ type: 'turn_done', status: 'completed' });
      }),
    } as unknown as ExternalAgentDriver);

    const turn = Array.fromAsync(runExternalProjectTurn({
      conversationId: session.key,
      transcriptId: session.transcriptId!,
      agentId: 'agy',
      execution: { kind: 'agy' },
      runId: 'run-consecutive-steer',
      content: 'Initial task',
      hasAttachmentsOrContext: false,
      signal: new AbortController().signal,
    }));

    await attempt0Streaming;
    expect(await steerExternalTurn(session.key, 'First steer', 'run-consecutive-steer', {
      clientMessageId: 'steer-1',
    })).toBe(true);

    await attempt1Booting;
    expect(await steerExternalTurn(session.key, 'Second steer', 'run-consecutive-steer', {
      clientMessageId: 'steer-2',
    })).toBe(true);

    await turn;
    // Attempt 0 already produced output so Initial task is not repeated,
    // while Attempt 1 produced no output so First steer is carried forward with Second steer.
    expect(seenPrompts).toEqual([
      'Initial task',
      'First steer',
      'First steer\n\nSecond steer',
    ]);
  });

  it('surfaces an explicit failure instead of silently succeeding when a steered attempt returns unexpected interrupted', async () => {
    root = mkdtempSync(join(tmpdir(), 'xopc-unexpected-interrupted-steer-'));
    openXopcDatabase({ path: join(root, 'xopc.db') });
    const project = new ProjectStore().create({ name: 'Unexpected Interrupted Steer', workspaceRoot: root });
    const session = createConversation({ agentId: 'agy', projectId: project.id }, root);

    let attempt0StreamingResolve!: () => void;
    const attempt0Streaming = new Promise<void>((resolve) => { attempt0StreamingResolve = resolve; });
    let attempt = 0;

    mockDrivers.set('agy', {
      kind: 'agy',
      label: 'Mock AGY',
      transcriptProvider: 'google-antigravity',
      transcriptApi: 'acp',
      defaultModelName: 'antigravity',
      capabilities: {
        steeringMode: 'interrupt_restart',
        supportsAttachments: true,
        managesOwnModel: true,
        requiresWorkspace: true,
        requiresWorkspaceWrite: true,
      },
      probe: vi.fn(),
      runTurn: vi.fn(async ({ emit, signal }) => {
        attempt += 1;
        if (attempt === 1) {
          emit({ type: 'session_bound', nativeSessionId: 'native-agy-unexp', model: 'gemini-4-neon' });
          emit({ type: 'text_delta', itemId: 'm0', delta: 'Working on task...' });
          attempt0StreamingResolve();
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          emit({ type: 'turn_done', status: 'interrupted' });
          return;
        }
        // Attempt 1 is NOT aborted by the outer signal, yet the runtime returns interrupted unexpectedly.
        emit({ type: 'turn_done', status: 'interrupted' });
      }),
    } as unknown as ExternalAgentDriver);

    const turn = Array.fromAsync(runExternalProjectTurn({
      conversationId: session.key,
      transcriptId: session.transcriptId!,
      agentId: 'agy',
      execution: { kind: 'agy' },
      runId: 'run-unexpected-interrupted',
      content: 'Initial task',
      hasAttachmentsOrContext: false,
      signal: new AbortController().signal,
    }));

    await attempt0Streaming;
    expect(await steerExternalTurn(session.key, 'review and fix', 'run-unexpected-interrupted', {
      clientMessageId: 'steer-unexp-1',
    })).toBe(true);

    const events = await turn;
    const outcome = events.find(e => e.type === 'turn_outcome')?.outcome as { status?: string; summary?: string } | undefined;
    expect(outcome?.status).toBe('failed');
    expect(outcome?.summary).toContain('cancelled the turn unexpectedly');
    expect(events.some(e => e.type === 'error' && String(e.content ?? '').includes('cancelled the turn unexpectedly'))).toBe(true);
  });
});
