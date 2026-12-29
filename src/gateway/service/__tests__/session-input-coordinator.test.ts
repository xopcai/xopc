import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getExternalTurnReplacement, replaceLatestSessionTurnAndQueueInput, updateExternalTurnReplacement,
} from '../../../storage/sqlite/session-turn-replace-repository.js';
import { SessionInputCoordinator } from '../session-input-coordinator.js';
import { appContextToAgentContext } from '../../../agent/source-context/app-context.js';
import {
  appendTranscriptEntry,
  claimNextSessionInput,
  finishSessionInputRun,
  closeXopcDatabase,
  ensureSessionRecord,
  getSessionInputById,
  insertSessionInput,
  loadTranscriptRowsForSession,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';

describe('SessionInputCoordinator', () => {
  let dir: string;
  const conversationId = "78fcccd3-a14f-4a70-87d9-69d9471f63d7";
  const origin = { type: 'channel' as const, channel: 'webchat' };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-input-coordinator-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('notifies predictions once after a successful interactive run is idle, never on failure or replay', async () => {
    const onTurnCompleted = vi.fn();
    const execute = vi.fn().mockResolvedValueOnce({ status: 'ok', summary: '' }).mockResolvedValue({ status: 'error', summary: '' });
    const coordinator = new SessionInputCoordinator({
      onTurnCompleted, sessionExists: async () => true, execute, emit: () => {},
      prepareAttachments: async () => [], prepareContexts: async () => [], steer: async () => false,
    });
    const input = { conversationId, clientMessageId: 'completed', delivery: 'next' as const, content: 'Explain', origin };
    await coordinator.submit(input);
    await coordinator.waitForCompletion(conversationId, 'completed');
    expect(coordinator.snapshot(conversationId).activeRunId).toBeUndefined();
    await coordinator.submit(input);
    await coordinator.submit({ ...input, clientMessageId: 'failed' });
    await expect(coordinator.waitForCompletion(conversationId, 'failed')).rejects.toThrow();
    expect(onTurnCompleted).toHaveBeenCalledExactlyOnceWith(conversationId, execute.mock.calls[0][0].runId, expect.any(Number));
  });

  it('reports turn completion time rather than input submission time for long-running turns', async () => {
    const onTurnCompleted = vi.fn();
    let finish!: (value: { status: string; summary: string }) => void;
    const execute = vi.fn(() => new Promise<{ status: string; summary: string }>(resolve => { finish = resolve; }));
    const coordinator = new SessionInputCoordinator({
      onTurnCompleted, sessionExists: async () => true, execute, emit: () => {},
      prepareAttachments: async () => [], prepareContexts: async () => [], steer: async () => false,
    });
    const baseNow = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(baseNow - 20 * 60_000);
    try {
      await coordinator.submit({ conversationId, clientMessageId: 'long-turn', delivery: 'next', content: 'Run deep audit', origin });
      await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
      nowSpy.mockReturnValue(baseNow);
      finish({ status: 'ok', summary: '' });
      await coordinator.waitForCompletion(conversationId, 'long-turn');
      expect(onTurnCompleted).toHaveBeenCalledExactlyOnceWith(conversationId, execute.mock.calls[0][0].runId, baseNow);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('prioritizes accepted personal input with attachments while preserving explicit deferral and deduplication', async () => {
    let finish!: (value: { status: string; summary: string }) => void;
    const execute = vi.fn((_input: unknown) => new Promise<{ status: string; summary: string }>(resolve => { finish = resolve; }));
    const interrupt = vi.fn(async () => { finish({ status: 'aborted', summary: '' }); });
    const emit = vi.fn();
    const coordinator = new SessionInputCoordinator({
      prioritizeInput: input => input.origin.type !== 'system', interrupt, coalesceWindowMs: 5,
      sessionExists: async () => true, execute, emit,
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => [], steer: async () => true,
    });
    await coordinator.submit({ conversationId, clientMessageId: 'active', delivery: 'next', content: 'Explain', origin });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    await coordinator.submit({ conversationId, clientMessageId: 'deferred', delivery: 'next', interrupt: false, content: 'Later', origin });
    expect(interrupt).not.toHaveBeenCalled();
    const attachments = [{ id: 'file', type: 'file' as const, uri: 'media://inbound/file', mimeType: 'text/plain' }];
    await coordinator.submit({ conversationId, clientMessageId: 'priority', delivery: 'next', content: 'Just the cost', attachments, origin });
    await coordinator.submit({ conversationId, clientMessageId: 'priority', delivery: 'next', content: 'Just the cost', attachments, origin });
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('session.input-interrupt', expect.objectContaining({ conversationId }));
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    expect(execute.mock.calls[1]![0]).toMatchObject({ content: 'Just the cost', attachments });
    finish({ status: 'ok', summary: '' });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(3));
    expect(execute.mock.calls[2]![0]).toMatchObject({ content: 'Later' });
    finish({ status: 'ok', summary: '' });
    await vi.waitFor(() => expect(coordinator.snapshot(conversationId).activeRunId).toBeUndefined());
  });

  it('starts idle Personal priority input without waiting for its coalescing window', async () => {
    const execute = vi.fn(async () => ({ status: 'ok', summary: '' }));
    const interrupt = vi.fn(async () => {});
    const coordinator = new SessionInputCoordinator({
      prioritizeInput: () => true, interrupt, coalesceWindowMs: 200,
      sessionExists: async () => true, execute, emit: () => {},
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => [], steer: async () => false,
    });
    const accepted = await coordinator.submit({
      conversationId, clientMessageId: 'idle', delivery: 'next', content: 'Explain', origin,
    });
    expect(accepted.ok).toBe(true);
    expect(execute).toHaveBeenCalledOnce();
    expect(interrupt).not.toHaveBeenCalled();
    await coordinator.waitForCompletion(conversationId, 'idle');
  });

  it('coalesces a burst after interrupting a Personal run without dropping its durable inputs', async () => {
    let finish!: (result: { status: string; summary: string }) => void;
    const execute = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue({ status: 'ok', summary: '' });
    const interrupt = vi.fn(async () => { finish({ status: 'aborted', summary: '' }); });
    const coordinator = new SessionInputCoordinator({
      prioritizeInput: () => true, interrupt, coalesceWindowMs: 200,
      sessionExists: async () => true, execute, emit: () => {},
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => [], steer: async () => false,
    });
    await coordinator.submit({ conversationId, clientMessageId: 'active', delivery: 'next', content: 'Initial reply', origin });
    await coordinator.submit({ conversationId, clientMessageId: 'first', delivery: 'next', content: 'Plan a trip', origin });
    const second = await coordinator.submit({ conversationId, clientMessageId: 'second', delivery: 'next', content: 'Under 500', origin });
    const secondId = second.ok ? second.state.inputs.find(input => input.clientMessageId === 'second')!.id : '';
    expect(interrupt).toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
    await coordinator.waitForCompletion(conversationId, 'second');
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1]![0]).toMatchObject({ content: 'Plan a trip\n\nUnder 500' });
    expect(getSessionInputById(conversationId, secondId)).toMatchObject({ content: 'Under 500', status: 'completed' });
  });

  it('rejects invalid personal context without interrupting the current reply', async () => {
    let finish!: (value: { status: string; summary: string }) => void;
    const interrupt = vi.fn(async () => {});
    const coordinator = new SessionInputCoordinator({
      prioritizeInput: () => true, interrupt, coalesceWindowMs: 0,
      sessionExists: async () => true,
      execute: () => new Promise(resolve => { finish = resolve; }), emit: () => {},
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async (_key, refs) => { if (refs?.length) throw new Error('Revoked'); return []; },
      steer: async () => false,
    });
    await coordinator.submit({ conversationId, clientMessageId: 'active', delivery: 'next', content: 'Explain', origin });
    const result = await coordinator.submit({ conversationId, clientMessageId: 'invalid', delivery: 'next', content: 'New',
      contextRefs: [{ kind: 'note', sourceId: 'revoked' }], origin });
    expect(result).toMatchObject({ ok: false, code: 'CONTEXT_UNAVAILABLE' });
    expect(interrupt).not.toHaveBeenCalled();
    finish({ status: 'ok', summary: '' });
    await coordinator.waitForCompletion(conversationId, 'active');
  });

  it('fails closed on preflight exceptions and continues draining later inputs', async () => {
    let finishFirst!: (value: { status: string; summary: string }) => void;
    const execute = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
      .mockResolvedValue({ status: 'ok', summary: 'done' });
    const received = vi.fn();
    const coordinator = new SessionInputCoordinator({
      onInputReceived: received,
      sessionExists: async () => true, execute,
      beforeExecute: async input => {
        if (input.clientMessageId === 'revoked') throw new Error('Resource no longer accessible');
        return input.clientMessageId !== 'denied';
      },
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => [], steer: async () => false, emit: () => {},
    });
    const ids = new Map<string, string>();
    for (const key of ['active', 'revoked', 'denied', 'allowed']) {
      await coordinator.submit({ conversationId, clientMessageId: key, delivery: 'next', content: key, origin });
      ids.set(key, coordinator.snapshot(conversationId).inputs.find(row => row.clientMessageId === key)!.id);
    }
    expect(received).toHaveBeenCalledTimes(4);
    expect(received).toHaveBeenLastCalledWith(conversationId);
    finishFirst({ status: 'ok', summary: 'done' });
    await vi.waitFor(() => expect(coordinator.snapshot(conversationId).inputs).toEqual([]));
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1]![0]).toMatchObject({ inputReceivedAtMs:
      getSessionInputById(conversationId, ids.get('allowed')!)!.createdAtMs });
    expect(getSessionInputById(conversationId, ids.get('revoked')!)?.status).toBe('failed');
    expect(getSessionInputById(conversationId, ids.get('denied')!)?.status).toBe('cancelled');
    expect(getSessionInputById(conversationId, ids.get('allowed')!)?.status).toBe('completed');
  });

  it('keeps one active run and publishes revisioned full snapshots', async () => {
    const completions: Array<(value: { status: string; summary: string }) => void> = [];
    const execute = vi.fn(() => new Promise<{ status: string; summary: string }>((resolve) => {
      completions.push(resolve);
    }));
    const emitted: unknown[] = [];
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute,
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => undefined,
      steer: async () => false,
      emit: (_type, payload) => emitted.push(payload),
    });

    const first = await coordinator.submit({
      conversationId, clientMessageId: 'client-1', delivery: 'next', content: 'one', origin,
    });
    const second = await coordinator.submit({
      conversationId, clientMessageId: 'client-2', delivery: 'next', content: 'two', origin,
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(coordinator.snapshot(conversationId).inputs.map((row) => row.status)).toEqual(['running', 'queued']);

    completions.shift()?.({ status: 'ok', summary: 'done' });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    completions.shift()?.({ status: 'ok', summary: 'done' });
    await vi.waitFor(() => expect(coordinator.snapshot(conversationId).inputs).toEqual([]));

    const revisions = emitted.map((value) => (value as { revision: number }).revision);
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
    expect(new Set(revisions).size).toBeGreaterThan(2);
  });

  it('deduplicates retries and falls back from unavailable steer to FIFO next delivery', async () => {
    let complete!: (value: { status: string; summary: string }) => void;
    const execute = vi.fn(() => new Promise<{ status: string; summary: string }>((resolve) => {
      complete = resolve;
    }));
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute,
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => undefined,
      steer: async () => false,
      emit: () => {},
    });

    await coordinator.submit({ conversationId, clientMessageId: 'active', delivery: 'next', content: 'active', origin });
    const fallback = await coordinator.submit({
      conversationId, clientMessageId: 'steer-retry', delivery: 'steer', content: 'guide', origin,
    });
    const duplicate = await coordinator.submit({
      conversationId, clientMessageId: 'steer-retry', delivery: 'steer', content: 'duplicate', origin,
    });

    expect(fallback.ok && fallback.effectiveDelivery).toBe('next');
    expect(duplicate.ok && duplicate.state.inputs.filter((row) => row.clientMessageId === 'steer-retry')).toHaveLength(1);
    expect(coordinator.snapshot(conversationId).inputs.map((row) => row.status)).toEqual(['running', 'queued']);

    complete({ status: 'ok', summary: 'done' });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    complete({ status: 'ok', summary: 'done' });
    await vi.waitFor(() => expect(coordinator.snapshot(conversationId).inputs).toEqual([]));
  });

  it('tracks an accepted steer against the active run until that run completes', async () => {
    let complete!: (value: { status: string; summary: string }) => void;
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute: () => new Promise<{ status: string; summary: string }>((resolve) => { complete = resolve; }),
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => undefined,
      steer: async () => true,
      emit: () => {},
    });

    await coordinator.submit({ conversationId, clientMessageId: 'active', delivery: 'next', content: 'active', origin });
    const steered = await coordinator.submit({
      conversationId, clientMessageId: 'steer-1', delivery: 'steer', content: 'adjust', origin,
    });

    expect(steered.ok && steered.effectiveDelivery).toBe('steer');
    expect(coordinator.snapshot(conversationId).inputs.map((row) => row.status)).toEqual(['running', 'injecting']);

    complete({ status: 'ok', summary: 'done' });
    await expect(coordinator.waitForCompletion(conversationId, 'steer-1')).resolves.toBeUndefined();
    expect(coordinator.snapshot(conversationId).inputs).toEqual([]);
  });

  it('publishes session.input-state when onHandled marks an injecting steer completed', async () => {
    let complete!: (value: { status: string; summary: string }) => void;
    let triggerHandled: (() => void) | undefined;
    const emitted: Array<{ type: string; inputs?: Array<{ clientMessageId: string; status: string }> }> = [];
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute: () => new Promise<{ status: string; summary: string }>((resolve) => { complete = resolve; }),
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => undefined,
      steer: async (_id, _text, _runId, options) => {
        triggerHandled = options?.onHandled;
        return true;
      },
      emit: (type, payload) => {
        emitted.push({
          type,
          inputs: (payload as { inputs?: Array<{ clientMessageId: string; status: string }> }).inputs,
        });
      },
    });

    const endpointOrigin = { type: 'endpoint' as const, endpointId: 'browser-1' };
    await coordinator.submit({ conversationId, clientMessageId: 'active', delivery: 'next', content: 'active', origin: endpointOrigin });
    await coordinator.submit({ conversationId, clientMessageId: 'steer-handled', delivery: 'steer', content: 'adjust', origin: endpointOrigin });

    expect(triggerHandled).toBeTypeOf('function');
    const beforeCount = emitted.filter((e) => e.type === 'session.input-state').length;
    triggerHandled?.();
    const stateEvents = emitted.filter((e) => e.type === 'session.input-state');
    expect(stateEvents.length).toBeGreaterThan(beforeCount);
    expect(stateEvents.at(-1)?.inputs?.some((row) => row.clientMessageId === 'steer-handled')).toBe(false);

    complete({ status: 'ok', summary: 'done' });
    await expect(coordinator.waitForCompletion(conversationId, 'steer-handled')).resolves.toBeUndefined();
  });

  it('preserves generated native voice provenance when steering an active run', async () => {
    let complete!: (value: { status: string; summary: string }) => void;
    const steer = vi.fn(async () => true);
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute: () => new Promise<{ status: string; summary: string }>(resolve => { complete = resolve; }),
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => undefined,
      steer, emit: () => {},
    });
    await coordinator.submit({ conversationId, clientMessageId: 'active', delivery: 'next', content: 'active', origin });
    const clientMessageId = 'voice-action:transcript:tool';
    await coordinator.submit({ conversationId, clientMessageId, delivery: 'steer', content: 'Generated task',
      origin: { type: 'channel', channel: 'voice' } });
    expect(steer).toHaveBeenCalledWith(conversationId, 'Generated task', coordinator.snapshot(conversationId).activeRunId,
      expect.objectContaining({ voiceAgentInstruction: true }));
    complete({ status: 'ok', summary: 'done' });
    await coordinator.waitForCompletion(conversationId, clientMessageId);
  });

  it('allows a verified endpoint submission to steer an active run', async () => {
    ensureSessionRecord(conversationId, '/tmp/workspace', { agentId: 'main' });
    let complete!: (value: { status: string; summary: string }) => void;
    const steer = vi.fn(async () => true);
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute: () => new Promise<{ status: string; summary: string }>((resolve) => { complete = resolve; }),
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => undefined,
      steer,
      emit: () => {},
    });

    await coordinator.submit({ conversationId, clientMessageId: 'active', delivery: 'next', content: 'active', origin });
    const steered = await coordinator.submit({
      conversationId,
      clientMessageId: 'endpoint-steer',
      delivery: 'steer',
      content: 'adjust',
      origin: { type: 'endpoint', endpointId: 'mobile' },
    });

    expect(steered.ok && steered.effectiveDelivery).toBe('steer');
    const runId = coordinator.snapshot(conversationId).activeRunId;
    expect(steer).toHaveBeenCalledWith(conversationId, 'adjust', runId,
      expect.objectContaining({ clientMessageId: 'endpoint-steer' }));
    appendTranscriptEntry(conversationId, { role: 'user', content: 'adjust', timestamp: Date.now(), turnId: runId,
      metadata: { clientMessageId: 'endpoint-steer', steered: true } } as Parameters<typeof appendTranscriptEntry>[1]);
    complete({ status: 'ok', summary: 'done' });
    await coordinator.waitForCompletion(conversationId, 'endpoint-steer');
  });

  it('dispatches an accepted endpoint command as steer', async () => {
    let complete!: (value: { status: string; summary: string }) => void;
    const steer = vi.fn(async () => true);
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute: () => new Promise<{ status: string; summary: string }>((resolve) => { complete = resolve; }),
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => undefined,
      steer,
      emit: () => {},
    });

    await coordinator.submit({ conversationId, clientMessageId: 'active', delivery: 'next', content: 'active', origin });
    const prepared = await coordinator.prepareInput({
      conversationId,
      clientMessageId: 'accepted-endpoint-steer',
      delivery: 'steer',
      content: 'adjust accepted command',
      origin: { type: 'endpoint', endpointId: 'mobile' },
    });
    const row = insertSessionInput({
      ...prepared,
      id: crypto.randomUUID(),
      conversationId,
      clientMessageId: 'accepted-endpoint-steer',
    });

    await coordinator.dispatchAcceptedInput(conversationId, row.id);

    expect(steer).toHaveBeenCalledWith(conversationId, 'adjust accepted command', coordinator.snapshot(conversationId).activeRunId,
      expect.objectContaining({ clientMessageId: 'accepted-endpoint-steer' }));
    expect(getSessionInputById(conversationId, row.id)?.effectiveDelivery).toBe('steer');
    expect(getSessionInputById(conversationId, row.id)?.status).toBe('injecting');
    complete({ status: 'ok', summary: 'done' });
    await expect(coordinator.waitForCompletion(conversationId, 'accepted-endpoint-steer'))
      .rejects.toThrow('Current reply ended before steer delivery was confirmed');
  });

  it('dispatches cross-device endpoint steer carrying device_context directly without queuing', async () => {
    let complete!: (value: { status: string; summary: string }) => void;
    const steer = vi.fn(async () => true);
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute: () => new Promise<{ status: string; summary: string }>((resolve) => { complete = resolve; }),
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => undefined,
      steer,
      emit: () => {},
    });

    await coordinator.submit({
      conversationId,
      clientMessageId: 'desktop-active',
      delivery: 'next',
      content: 'Start on desktop',
      origin: { type: 'endpoint', endpointId: 'desktop-1' },
      sourceContexts: [{ kind: 'device_context', sourceId: 'desktop-1', version: 'v1', title: 'Desktop', text: '{"name":"Mac"}' }],
    });
    const prepared = await coordinator.prepareInput({
      conversationId,
      clientMessageId: 'mobile-cross-steer',
      delivery: 'steer',
      content: 'Adjust from phone',
      origin: { type: 'endpoint', endpointId: 'mobile-1' },
      sourceContexts: [{ kind: 'device_context', sourceId: 'mobile-1', version: 'v1', title: 'Phone', text: '{"name":"iPhone"}' }],
    });
    const row = insertSessionInput({
      ...prepared,
      id: crypto.randomUUID(),
      conversationId,
      clientMessageId: 'mobile-cross-steer',
    });

    await coordinator.dispatchAcceptedInput(conversationId, row.id);

    expect(steer).toHaveBeenCalledOnce();
    expect(steer.mock.calls[0]?.[0]).toBe(conversationId);
    expect(steer.mock.calls[0]?.[1]).toContain('Adjust from phone');
    expect(getSessionInputById(conversationId, row.id)?.effectiveDelivery).toBe('steer');
    expect(getSessionInputById(conversationId, row.id)?.status).toBe('injecting');
    complete({ status: 'ok', summary: 'done' });
    await expect(coordinator.waitForCompletion(conversationId, 'mobile-cross-steer'))
      .rejects.toThrow('Current reply ended before steer delivery was confirmed');
  });

  it.each(['text-and-attachment', 'attachment-only', 'reference-only'])('steers %s into the current run', async kind => {
    let complete!: (value: { status: string; summary: string }) => void;
    const execute = vi.fn(() => new Promise<{ status: string; summary: string }>((resolve) => { complete = resolve; }));
    const steer = vi.fn(async () => true);
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute,
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async (_id, refs) => refs?.length ? [{ kind: 'note', sourceId: 'note', version: 'v1', title: 'Note', text: 'Frozen note' }] : undefined,
      steer,
      emit: () => {},
    });

    await coordinator.submit({ conversationId, clientMessageId: 'active', delivery: 'next', content: 'active', origin });
    const queued = await coordinator.submit({
      conversationId,
      clientMessageId: 'endpoint-rich-steer',
      delivery: 'steer',
      content: kind === 'text-and-attachment' ? 'see image' : '',
      attachments: kind === 'reference-only' ? undefined : [{ type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }],
      contextRefs: kind === 'reference-only' ? [{ kind: 'note', sourceId: 'note', expectedVersion: 'v1' }] : undefined,
      origin: { type: 'endpoint', endpointId: 'mobile' },
    });

    expect(queued.ok && queued.effectiveDelivery).toBe('steer');
    expect(steer).toHaveBeenCalledWith(conversationId, kind === 'reference-only' ? expect.stringContaining('Frozen note') : kind === 'attachment-only' ? '' : 'see image', coordinator.snapshot(conversationId).activeRunId, expect.objectContaining({
      clientMessageId: 'endpoint-rich-steer',
      attachments: kind === 'reference-only' ? undefined : [{ type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }],
      sourceContexts: kind === 'reference-only' ? [expect.objectContaining({ text: 'Frozen note', version: 'v1' })] : [],
    }));
    expect(coordinator.snapshot(conversationId).inputs.map(row => row.status)).toEqual(['running', 'injecting']);
    complete({ status: 'ok', summary: 'done' });
    await coordinator.waitForCompletion(conversationId, 'active');
    expect(execute).toHaveBeenCalledOnce();
  });

  it('keeps the frozen Note snapshot when queued text is edited without changing its refs', async () => {
    const completions: Array<(value: { status: string; summary: string }) => void> = [];
    const execute = vi.fn(() => new Promise<{ status: string; summary: string }>((resolve) => {
      completions.push(resolve);
    }));
    const prepareContexts = vi.fn(async (_conversationId: string, refs?: Array<{
      kind: 'note'; sourceId: string; expectedVersion?: string;
    }>) => (
      refs?.length
        ? [{
            kind: 'note' as const,
            sourceId: refs[0]!.sourceId,
            version: refs[0]!.expectedVersion ?? 'v1',
            title: 'Frozen note',
            text: 'original snapshot',
          }]
        : undefined
    ));
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute,
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts,
      steer: async () => false,
      emit: () => {},
    });

    await coordinator.submit({
      conversationId, clientMessageId: 'active', delivery: 'next', content: 'active', origin,
    });
    await coordinator.submit({
      conversationId,
      clientMessageId: 'queued-note',
      delivery: 'next',
      content: 'before edit',
      contextRefs: [{ kind: 'note', sourceId: 'note-1', expectedVersion: 'v1' }],
      origin,
    });

    const queued = coordinator.snapshot(conversationId).inputs.find((input) => input.clientMessageId === 'queued-note');
    expect(queued).toBeDefined();
    const updated = await coordinator.update(conversationId, queued!.id, {
      version: queued!.version,
      content: 'after edit',
      contextRefs: [{ kind: 'note', sourceId: 'note-1', expectedVersion: 'v1' }],
    });

    expect(updated.ok).toBe(true);
    expect(prepareContexts).toHaveBeenCalledTimes(2);
    expect(prepareContexts).toHaveBeenLastCalledWith(conversationId, [
      { kind: 'note', sourceId: 'note-1', expectedVersion: 'v1' },
    ]);
    expect(getSessionInputById(conversationId, queued!.id)).toMatchObject({
      content: 'after edit',
      contextSnapshots: [{ sourceId: 'note-1', version: 'v1', text: 'original snapshot' }],
    });

    completions.shift()?.({ status: 'ok', summary: 'done' });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    expect(execute.mock.calls[1]?.[0]).toMatchObject({
      content: 'after edit',
      sourceContexts: [{ sourceId: 'note-1', version: 'v1', text: 'original snapshot' }],
    });
    completions.shift()?.({ status: 'ok', summary: 'done' });
    await vi.waitFor(() => expect(coordinator.snapshot(conversationId).inputs).toEqual([]));
  });

  it('runs replacement cleanup before atomically queuing the edited latest turn', async () => {
    ensureSessionRecord(conversationId, '/tmp/workspace', { agentId: "main" });
    const originalOrigin = { type: 'endpoint' as const, endpointId: 'original-phone' };
    const deviceContext = { kind: 'device_context' as const, sourceId: 'original-phone', version: 'v1', text: '{\"name\":\"Phone\"}' };
    insertSessionInput({ id: crypto.randomUUID(), conversationId, clientMessageId: 'old-client',
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'old',
      origin: originalOrigin, contextSnapshots: [deviceContext] });
    claimNextSessionInput(conversationId, 'turn-1');
    finishSessionInputRun(conversationId, 'turn-1', 'completed');
    appendTranscriptEntry(conversationId, { role: 'user', content: 'old', turnId: 'turn-1' } as never);
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      content: 'partial',
      turnId: 'turn-1',
    } as never);

    let complete!: (value: { status: string; summary: string }) => void;
    const execute = vi.fn(() => new Promise<{ status: string; summary: string }>((resolve) => {
      complete = resolve;
    }));
    const beforeReplace = vi.fn(async () => {});
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute,
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => undefined,
      steer: async () => false,
      emit: () => {},
    });

    const result = await coordinator.replaceLatestTurn({
      conversationId,
      targetTurnId: 'turn-1',
      clientMessageId: 'edited-client',
      delivery: 'next',
      content: 'edited',
      origin,
    }, beforeReplace);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`Replacement failed: ${result.code}`);
    expect(result.state.activeRunId).toBeTruthy();
    expect(result.state.inputs.find((input) => input.id === result.state.activeInputId))
      .toMatchObject({ clientMessageId: 'edited-client', status: 'running' });
    expect(beforeReplace).toHaveBeenCalledOnce();
    expect(loadTranscriptRowsForSession(conversationId)).toEqual([]);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
    expect(execute.mock.calls[0]?.[0]).toMatchObject({ content: 'edited', origin: originalOrigin, sourceContexts: [deviceContext] });

    complete({ status: 'ok', summary: 'done' });
    await vi.waitFor(() => expect(coordinator.snapshot(conversationId).inputs).toEqual([]));
  });

  it.each(['rolling_back', 'rolled_back'] as const)('recovers external replacements in state %s', async (state) => {
    ensureSessionRecord(conversationId, dir, { agentId: 'main' });
    appendTranscriptEntry(conversationId, { role: 'user', content: 'Old request', turnId: 'original', timestamp: Date.now() });
    const replacement = { conversationId, targetTurnId: 'original', clientMessageId: 'edit', content: 'New request', origin };
    expect(replaceLatestSessionTurnAndQueueInput(replacement, 'reserve')).toMatchObject({ ok: true });
    updateExternalTurnReplacement(getExternalTurnReplacement(conversationId)!.input.expectedTranscriptId, state);
    const execute = vi.fn(async () => ({ status: 'ok', summary: 'done' }));
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true, execute, emit: () => {},
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => [], steer: async () => false,
    });

    coordinator.recover();

    if (state === 'rolling_back') {
      expect(execute).not.toHaveBeenCalled();
      expect(getExternalTurnReplacement(conversationId)?.state).toBe('rolling_back');
      expect(loadTranscriptRowsForSession(conversationId)).toHaveLength(1);
      const retry = await coordinator.replaceLatestTurn({
        conversationId, targetTurnId: 'original', clientMessageId: 'edit', delivery: 'next', content: 'New request', origin,
      }, async () => {});
      expect(retry).toEqual({
        ok: false,
        code: 'ROLLBACK_FAILED',
        message: 'External rollback could not be confirmed. Reset the session before continuing.',
      });
    } else {
      await coordinator.waitForCompletion(conversationId, 'edit');
      expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: 'New request' }));
      expect(getExternalTurnReplacement(conversationId)).toBeUndefined();
    }
  });

  it('freezes browser page context before a turn executes', async () => {
    let complete!: (value: { status: string; summary: string }) => void;
    const execute = vi.fn(() => new Promise<{ status: string; summary: string }>((resolve) => {
      complete = resolve;
    }));
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true,
      execute,
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => undefined,
      steer: async () => false,
      emit: () => {},
    });
    const browserContext = {
      kind: 'browser_page' as const,
      sourceId: 'page-1',
      version: 'digest',
      title: 'Page',
      text: 'Frozen page body',
      url: 'https://example.com/',
      capturedAt: 1,
      documentId: 'doc-1',
    };

    const submission = coordinator.submit({
      conversationId,
      clientMessageId: 'page-turn',
      delivery: 'next',
      content: 'summarize',
      sourceContexts: [browserContext],
      origin,
    });
    browserContext.text = 'mutated while submit awaits session lookup';
    await submission;

    const stored = getSessionInputById(conversationId, coordinator.snapshot(conversationId).activeInputId!);
    expect(stored?.contextSnapshots).toEqual([expect.objectContaining({ text: 'Frozen page body' })]);
    browserContext.text = 'mutated after submit';
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
    expect(execute.mock.calls[0]?.[0].sourceContexts).toEqual([
      expect.objectContaining({ text: 'Frozen page body' }),
    ]);
    complete({ status: 'ok', summary: 'done' });
    await vi.waitFor(() => expect(coordinator.snapshot(conversationId).inputs).toEqual([]));
  });

  it('does not clean up or replace the transcript when context preparation fails', async () => {
    ensureSessionRecord(conversationId, '/tmp/workspace', { agentId: 'main' });
    appendTranscriptEntry(conversationId, { role: 'user', content: 'Keep me', turnId: 'turn-1' } as never);
    const beforeReplace = vi.fn(async () => {});
    const execute = vi.fn(async () => ({ status: 'ok', summary: 'done' }));
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true, execute,
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => { throw new Error('Revision changed'); },
      steer: async () => false, emit: () => {},
    });
    const before = loadTranscriptRowsForSession(conversationId);
    expect(await coordinator.replaceLatestTurn({
      conversationId, targetTurnId: 'turn-1', clientMessageId: 'failed-edit',
      delivery: 'next', content: 'Replace', origin,
      contextRefs: [{ kind: 'note', sourceId: 'changed', expectedVersion: '1' }],
    }, beforeReplace)).toEqual({ ok: false, code: 'CONTEXT_UNAVAILABLE' });
    expect(beforeReplace).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(loadTranscriptRowsForSession(conversationId)).toEqual(before);
    expect(coordinator.snapshot(conversationId).inputs).toEqual([]);
  });

  it('persists the exact application envelope and executes its original resolved content', async () => {
    const completions: Array<(value: { status: string; summary: string }) => void> = [];
    const execute = vi.fn(() => new Promise<{ status: string; summary: string }>(resolve => completions.push(resolve)));
    const coordinator = new SessionInputCoordinator({
      sessionExists: async () => true, execute,
      prepareAttachments: async (_key, attachments) => attachments,
      prepareContexts: async () => [], steer: async () => false, emit: () => {},
    });
    await coordinator.submit({ conversationId, clientMessageId: 'active', delivery: 'next', content: 'Wait', origin });
    const reference = { kind: 'note' as const, id: 'note-1', revision: '2' };
    const source = appContextToAgentContext({
      snapshot: {
        version: 1, clientInstanceId: '7ff7f7a3-463c-4d2c-8a9f-d90c43424f60',
        tabId: '19979ed2-81e0-4c80-9a81-ccbb8fb0061c', sequence: 1,
        surface: 'web', resourceRefs: [reference], capturedAt: 12,
        selection: { text: 'Draft at send time', draft: true },
      },
      resources: [{ reference, title: 'Note', text: 'Saved at send time', truncated: false }],
      selectionTrust: 'user-supplied',
    });
    const expected = structuredClone(source);
    const submission = coordinator.submit({
      conversationId, clientMessageId: 'app-context', delivery: 'next', content: 'Review', origin,
      sourceContexts: [source],
    });
    source.appContext!.selection!.text = 'Different tab content';
    source.text = 'Later body';
    await submission;
    const queued = coordinator.snapshot(conversationId).inputs.find(row => row.clientMessageId === 'app-context')!;
    expect(getSessionInputById(conversationId, queued.id)?.contextSnapshots)
      .toEqual([expect.objectContaining(expected)]);
    expect(await coordinator.submit({
      conversationId, clientMessageId: 'app-context', delivery: 'next', content: 'Review', origin,
      sourceContexts: [source],
    })).toMatchObject({ ok: false, code: 'CONTEXT_UNAVAILABLE' });
    expect(await coordinator.submit({
      conversationId, clientMessageId: 'app-context', delivery: 'next', content: 'Review', origin,
    })).toMatchObject({ ok: false, code: 'CONTEXT_UNAVAILABLE' });
    expect(await coordinator.update(conversationId, queued.id, {
      version: queued.version, content: 'Edited prompt', contextRefs: [],
    })).toMatchObject({ ok: true });
    expect(getSessionInputById(conversationId, queued.id)?.contextSnapshots)
      .toEqual([expect.objectContaining(expected)]);
    completions.shift()!({ status: 'ok', summary: 'done' });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    expect(execute.mock.calls[1]?.[0]).toMatchObject({ sourceContexts: [expected] });
    completions.shift()!({ status: 'ok', summary: 'done' });
    await vi.waitFor(() => expect(coordinator.snapshot(conversationId).inputs).toEqual([]));
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    expect(getSessionInputById(conversationId, queued.id)?.contextSnapshots)
      .toEqual([expect.objectContaining(expected)]);
  });
});
