import { describe, expect, it, vi } from 'vitest';

import { EmbeddedRunConflictError, EmbeddedRunRegistry } from '../runs.js';
import {
  transformSteeringUserMessageForPersistence,
  transformUserMessageForPersistence,
} from '../../inbound/attachment-pipeline.js';

const identity = {
  conversationId: 'agent:main:test',
  transcriptId: 'session-1',
  runId: 'run-1',
};

describe('EmbeddedRunRegistry', () => {
  it('steers generated native voice tasks as hidden custom context instead of owner speech', async () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);
    const steer = vi.fn();
    const sendCustomMessage = vi.fn().mockResolvedValue(undefined);
    await lease.attach({ steer, sendCustomMessage } as never, vi.fn());
    try {
      expect(await registry.steerByConversationId(identity.conversationId, 'Generated task', identity.runId,
        { voiceAgentInstruction: true })).toBe(true);
      expect(steer).not.toHaveBeenCalled();
      expect(sendCustomMessage).toHaveBeenCalledWith({ customType: 'voice_agent_instruction', content: 'Generated task', display: false },
        { deliverAs: 'steer', triggerTurn: true });
    } finally { lease.release(); }
  });

  it('steers image bytes while persisting media metadata for multiple queued messages', async () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);
    const steer = vi.fn(async () => 'queued' as const);
    await lease.attach({ steer } as never, vi.fn());
    const image = { type: 'image' as const, data: 'image-bytes', mimeType: 'image/png' };
    const messages = ['first', 'second'].map(content => ({ role: 'user' as const, content,
      media: [{ id: content, bucket: 'inbound' as const, type: 'image', mimeType: 'image/png', name: `${content}.png`,
        size: 10, uri: `media://inbound/${content}.png`, path: `/tmp/${content}.png` }] }));
    try {
      for (const message of messages) {
        expect(await registry.steerByConversationId(identity.conversationId, message.content, identity.runId, {
          images: [image], transcriptMessage: message,
        })).toBe(true);
      }
      expect(steer).toHaveBeenNthCalledWith(1, 'first', [image]);
      expect(steer).toHaveBeenNthCalledWith(2, 'second', [image]);
      for (const message of messages) {
        const persisted = transformUserMessageForPersistence(identity.conversationId, {
          role: 'user', content: [{ type: 'text', text: message.content }, image], timestamp: Date.now(),
        });
        expect(persisted).toEqual(message);
        expect(JSON.stringify(persisted)).not.toContain('image-bytes');
      }
    } finally { lease.release(); }
  });

  it.each(['failed', 'released', 'handled'])('cleans unconsumed steering metadata when %s', async mode => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);
    await lease.attach({ steer: async () => {
      if (mode === 'failed') throw new Error('Steer failed');
      return mode === 'handled' ? 'handled' : 'queued';
    } } as never, vi.fn());
    const message = { role: 'user' as const, content: 'unique cleanup check', metadata: { sourceContexts: ['snapshot'] } };
    try {
      const request = registry.steerByConversationId(identity.conversationId, message.content, identity.runId, { transcriptMessage: message });
      if (mode === 'failed') await expect(request).rejects.toThrow('Steer failed');
      else await request;
      lease.release();
      const fresh = { role: 'user' as const, content: message.content, timestamp: 1 };
      expect(transformUserMessageForPersistence(identity.conversationId, fresh)).toEqual(fresh);
    } finally { lease.release(); }
  });
  it('keeps an execution cancellation requested before its lease exists', async () => {
    const registry = new EmbeddedRunRegistry();
    const control = registry.reserveCancellation(identity);
    expect(await registry.abortByConversationId(identity.conversationId, 'user_cancelled', identity.runId)).toBe(true);
    expect(control.signal.aborted).toBe(true);
    const lease = registry.acquire(identity);
    expect(lease.signal).toBe(control.signal);
    const stop = vi.fn(async () => {});
    await lease.attach({} as never, stop);
    expect(stop).toHaveBeenCalledOnce();
    lease.release(); control.release();
  });

  it('keeps a prepared old cancellation and its release isolated from a new execution', async () => {
    const registry = new EmbeddedRunRegistry();
    const old = registry.reserveCancellation(identity);
    const next = { ...identity, runId: 'run-2' };
    const control = registry.reserveCancellation(next);
    const lease = registry.acquire(next);
    expect(await registry.abortByConversationId(identity.conversationId, 'user_cancelled', identity.runId)).toBe(true);
    expect(old.signal.aborted).toBe(true);
    expect(control.signal.aborted).toBe(false);
    expect(lease.signal.aborted).toBe(false);
    old.release();
    expect(await registry.abortByConversationId(identity.conversationId, 'user_cancelled', identity.runId)).toBe(false);
    expect(lease.signal.aborted).toBe(false);
    lease.release(); control.release();
  });

  it('does not retain cancellation after an execution leaves startup', async () => {
    const registry = new EmbeddedRunRegistry();
    const old = registry.reserveCancellation(identity);
    await registry.abortByConversationId(identity.conversationId, 'user_cancelled', identity.runId);
    old.release();
    const fresh = registry.reserveCancellation(identity);
    expect(fresh.signal.aborted).toBe(false);
    expect(await registry.abortByConversationId('another-conversation', 'user_cancelled', identity.runId)).toBe(false);
    expect(fresh.signal.aborted).toBe(false);
    fresh.release();
  });

  it('reserves ownership before the runner is attached', () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);

    expect(() => registry.acquire({ ...identity, runId: 'run-2' }))
      .toThrow(EmbeddedRunConflictError);
    lease.release();
    expect(() => registry.acquire({ ...identity, runId: 'run-2' })).not.toThrow();
  });

  it('honors an abort requested while runner acquisition is pending', async () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);
    const abort = vi.fn().mockResolvedValue(undefined);

    await expect(registry.abortByConversationId(identity.conversationId)).resolves.toBe(true);
    expect(lease.signal.aborted).toBe(true);
    await lease.attach({ steer: vi.fn() } as any, abort);
    expect(abort).toHaveBeenCalledOnce();
  });

  it('rejects steering for an earlier or cancelled execution', async () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire({ ...identity, runId: 'new-run' });
    const steer = vi.fn(async () => {});
    await lease.attach({ steer } as never, async () => {});
    expect(await registry.steerByConversationId(identity.conversationId, 'old steer', identity.runId)).toBe(false);
    expect(steer).not.toHaveBeenCalled();
    await registry.abortByConversationId(identity.conversationId);
    expect(await registry.steerByConversationId(identity.conversationId, 'late steer', 'new-run')).toBe(false);
    expect(steer).not.toHaveBeenCalled();
    lease.release();
  });

  it('keeps steering available without changing run ownership', async () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);
    const steer = vi.fn().mockResolvedValue(undefined);
    await lease.attach({ steer } as any, vi.fn());

    await expect(registry.steerByConversationId(identity.conversationId, 'change course')).resolves.toBe(true);
    expect(steer).toHaveBeenCalledWith('change course');
    expect(registry.size()).toBe(1);
  });

  it('yields command waits only for queued steer input and rearms after delivery', async () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);
    const steer = vi.fn().mockResolvedValueOnce('handled').mockResolvedValue('queued');
    const getSteeringMessages = vi.fn().mockReturnValue(['another steer']);
    await lease.attach({ steer, getSteeringMessages } as never, vi.fn());
    const yieldSignal = registry.getCommandYieldSignal(identity.conversationId, identity.runId);
    try {
      await registry.steerByConversationId(identity.conversationId, 'handled by extension');
      expect(yieldSignal?.aborted).toBe(false);
      await registry.steerByConversationId(identity.conversationId, 'queued for the model');
      expect(yieldSignal?.aborted).toBe(true);
      expect(lease.signal.aborted).toBe(false);
      lease.prepareCommandWaits();
      expect(registry.getCommandYieldSignal(identity.conversationId, identity.runId)).toBe(yieldSignal);
      getSteeringMessages.mockReturnValue([]);
      lease.prepareCommandWaits();
      expect(registry.getCommandYieldSignal(identity.conversationId, identity.runId)?.aborted).toBe(false);
      expect(registry.getCommandYieldSignal(identity.conversationId, 'other-run')).toBeUndefined();
    } finally { lease.release(); }
  });
  it('ignores an old run cancellation after the conversation lease moves to a new run', async () => {
    const registry = new EmbeddedRunRegistry();
    const old = registry.acquire(identity);
    old.release();
    const current = registry.acquire({ ...identity, runId: 'run-2' });
    const abort = vi.fn().mockResolvedValue(undefined);
    await current.attach({ steer: vi.fn() } as any, abort);
    expect(await registry.abortByConversationId(identity.conversationId, 'user_cancelled', identity.runId)).toBe(false);
    expect(current.signal.aborted).toBe(false);
    expect(abort).not.toHaveBeenCalled();
    expect(await registry.abortByConversationId(identity.conversationId, 'user_cancelled', 'run-2')).toBe(true);
    expect(abort).toHaveBeenCalledOnce();
    current.release();
  });

  it('injects async handle completion mid-turn as hidden steer context without aborting commandYield', async () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);
    const sendCustomMessage = vi.fn().mockResolvedValue(undefined);
    await lease.attach({ sendCustomMessage } as never, vi.fn());
    const yieldSignal = registry.getCommandYieldSignal(identity.conversationId, identity.runId);
    try {
      expect(await registry.injectAsyncCompletionByConversationId(
        identity.conversationId,
        '<async_handle_completed id="h-1">done</async_handle_completed>',
        { handleId: 'h-1', kind: 'subagent' },
        identity.runId,
      )).toBe(true);
      expect(sendCustomMessage).toHaveBeenCalledWith(
        {
          customType: 'async_handle_completion',
          content: '<async_handle_completed id="h-1">done</async_handle_completed>',
          display: false,
          details: { handleId: 'h-1', kind: 'subagent' },
        },
        { deliverAs: 'steer', triggerTurn: true },
      );
      expect(yieldSignal?.aborted).toBe(false);
    } finally { lease.release(); }
  });

  it('waits briefly for session attach before delivering a steer when waitForAttachMs is set', async () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);
    const steer = vi.fn(async () => 'queued' as const);
    try {
      const pendingSteer = registry.steerByConversationId(
        identity.conversationId,
        'steer during startup',
        identity.runId,
        { waitForAttachMs: 1_000 },
      );
      await Promise.resolve();
      expect(steer).not.toHaveBeenCalled();
      await lease.attach({ steer } as never, vi.fn());
      await expect(pendingSteer).resolves.toBe(true);
      expect(steer).toHaveBeenCalledWith('steer during startup');
    } finally { lease.release(); }
  });

  it('replaces registered steering transcripts without rejecting unrelated non-persistent image turns', async () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);
    const steer = vi.fn(async () => 'queued' as const);
    await lease.attach({ steer } as never, vi.fn());
    const image = { type: 'image' as const, data: 'inline-bytes', mimeType: 'image/png' };
    const steered = {
      role: 'user' as const,
      content: 'steer with image',
      media: [{
        id: 'm1',
        bucket: 'inbound' as const,
        type: 'image',
        mimeType: 'image/png',
        name: 'img.png',
        size: 10,
        uri: 'media://inbound/img.png',
        path: '/tmp/img.png',
      }],
      metadata: { steered: true, clientMessageId: 'cm-1' },
    };
    try {
      await registry.steerByConversationId(identity.conversationId, 'steer with image', identity.runId, {
        images: [image],
        transcriptMessage: steered,
      });
      const initialTurn = {
        role: 'user' as const,
        content: [{ type: 'text' as const, text: 'initial turn' }, image],
        timestamp: 1,
      };
      expect(transformSteeringUserMessageForPersistence(identity.conversationId, initialTurn)).toEqual(initialTurn);
      const persistedSteer = transformSteeringUserMessageForPersistence(identity.conversationId, {
        role: 'user',
        content: [{ type: 'text', text: 'steer with image' }, image],
        timestamp: 2,
      });
      expect(persistedSteer).toEqual(steered);
    } finally { lease.release(); }
  });

  it('rejects steering once the lease stops accepting steers and clears unconsumed queues on release', async () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);
    const steer = vi.fn(async () => 'queued' as const);
    const clearQueue = vi.fn();
    await lease.attach({ steer, clearQueue } as never, vi.fn());
    try {
      lease.setAcceptingSteers(false);
      expect(await registry.steerByConversationId(identity.conversationId, 'too late', identity.runId)).toBe(false);
      expect(steer).not.toHaveBeenCalled();
    } finally {
      lease.release();
    }
    expect(clearQueue).toHaveBeenCalledOnce();
  });

  it('rejects and clears a steer whose run stops accepting steers mid-await', async () => {
    const registry = new EmbeddedRunRegistry();
    const lease = registry.acquire(identity);
    let resolveSteer!: (value: 'queued') => void;
    const clearQueue = vi.fn();
    await lease.attach({
      steer: () => new Promise<'queued'>((resolve) => { resolveSteer = resolve; }),
      clearQueue,
    } as never, vi.fn());
    const message = { role: 'user' as const, content: 'raced steer', metadata: { steered: true, clientMessageId: 'cm-race' } };
    try {
      const pending = registry.steerByConversationId(identity.conversationId, message.content, identity.runId, {
        transcriptMessage: message,
      });
      await Promise.resolve();
      lease.setAcceptingSteers(false);
      resolveSteer('queued');
      await expect(pending).resolves.toBe(false);
      expect(clearQueue).toHaveBeenCalled();
      const fresh = { role: 'user' as const, content: message.content, timestamp: 1 };
      expect(transformUserMessageForPersistence(identity.conversationId, fresh)).toEqual(fresh);
    } finally {
      lease.release();
    }
  });
});

it('propagates explicit user cancellation through the execution lease', async () => {
  const registry = new EmbeddedRunRegistry();
  const lease = registry.acquire(identity);
  await registry.abortByConversationId(identity.conversationId, 'user_cancelled');
  expect(lease.signal.reason).toMatchObject({ code: 'user_cancelled', message: 'Embedded run aborted' });
});
