import type { AgentSession } from '@earendil-works/pi-coding-agent';
import type { ImageContent } from '@earendil-works/pi-ai';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { AgentRunCancelledError } from '../orchestration/run-termination.js';
import { registerSteeringTranscript, type TranscriptUserMessage } from '../inbound/attachment-pipeline.js';
import { VOICE_AGENT_INSTRUCTION_TYPE } from '../../session/voice-transcript.js';
import { getEmbeddedExecutionRunId, getEmbeddedExecutionSession } from './execution-context.js';

export const ASYNC_HANDLE_COMPLETION_TYPE = 'async_handle_completion';

export type EmbeddedSteerOptions = {
  images?: ImageContent[];
  transcriptMessage?: TranscriptUserMessage;
  voiceAgentInstruction?: boolean;
  onHandled?: () => void;
  /** Optional window to wait while an acquired run is still attaching its session. */
  waitForAttachMs?: number;
};

export type EmbeddedRunIdentity = {
  conversationId: string;
  transcriptId: string;
  runId: string;
};

export type EmbeddedRunHandle = EmbeddedRunIdentity & {
  session: AgentSession;
  abort: () => Promise<void>;
};

type PendingEmbeddedRun = EmbeddedRunIdentity & {
  handle?: EmbeddedRunHandle;
  acceptingSteers: boolean;
  abortController: AbortController;
  commandYield: AbortController;
  steeringCleanup: Array<() => void>;
  steeringImages: Map<TranscriptUserMessage, ImageContent[]>;
  attachWaiters: Array<() => void>;
};

export class EmbeddedRunConflictError extends Error {
  constructor(readonly conversationId: string, readonly activeRunId: string) {
    super(`Session '${conversationId}' already has active embedded run '${activeRunId}'`);
    this.name = 'EmbeddedRunConflictError';
  }
}

export type EmbeddedRunLease = {
  signal: AbortSignal;
  prepareCommandWaits(): void;
  setAcceptingSteers(accepting: boolean): void;
  attach(session: AgentSession, abort: () => Promise<void>): Promise<void>;
  release(): void;
};

export type EmbeddedRunCancellation = {
  signal: AbortSignal;
  release(): void;
};

/** Owns one process-local execution lease per session while leaving steer/abort on the control plane. */
export class EmbeddedRunRegistry {
  private readonly byConversationId = new Map<string, PendingEmbeddedRun>();
  private readonly prepared = new Map<string, AbortController>();

  reserveCancellation(identity: Pick<EmbeddedRunIdentity, 'conversationId' | 'runId'>): EmbeddedRunCancellation {
    const key = JSON.stringify([identity.conversationId, identity.runId]);
    if (this.prepared.has(key)) throw new EmbeddedRunConflictError(identity.conversationId, identity.runId);
    const controller = new AbortController();
    this.prepared.set(key, controller);
    return { signal: controller.signal, release: () => {
      if (this.prepared.get(key) === controller) this.prepared.delete(key);
    } };
  }

  acquire(identity: EmbeddedRunIdentity): EmbeddedRunLease {
    const active = this.byConversationId.get(identity.conversationId);
    if (active) throw new EmbeddedRunConflictError(identity.conversationId, active.runId);

    const controller = this.prepared.get(JSON.stringify([identity.conversationId, identity.runId]));
    const entry: PendingEmbeddedRun = { ...identity, acceptingSteers: true, abortController: controller ?? new AbortController(),
      commandYield: new AbortController(), steeringCleanup: [], steeringImages: new Map(), attachWaiters: [] };
    this.byConversationId.set(identity.conversationId, entry);
    const wakeAttachWaiters = () => {
      if (entry.attachWaiters.length === 0) return;
      const waiters = entry.attachWaiters.splice(0);
      for (const wake of waiters) wake();
    };

    return {
      signal: entry.abortController.signal,
      prepareCommandWaits: () => {
        // Pi can deliver steering one message at a time. Keep yielding while its queue has more input.
        if (entry.commandYield.signal.aborted && !entry.handle?.session.getSteeringMessages().length) {
          entry.commandYield = new AbortController();
        }
      },
      setAcceptingSteers: (accepting: boolean) => {
        entry.acceptingSteers = accepting;
      },
      attach: async (session, abort) => {
        entry.handle = { ...identity, session, abort };
        wakeAttachWaiters();
        if (entry.abortController.signal.aborted) await abort();
      },
      release: () => {
        entry.acceptingSteers = false;
        try {
          entry.handle?.session.clearQueue?.();
        } catch {
          /* ignore queue cleanup failure during shutdown */
        }
        for (const cleanup of entry.steeringCleanup) cleanup();
        entry.steeringCleanup.length = 0;
        entry.steeringImages.clear();
        if (this.byConversationId.get(identity.conversationId) === entry) {
          this.byConversationId.delete(identity.conversationId);
        }
        wakeAttachWaiters();
      },
    };
  }

  getByConversationId(conversationId: string): EmbeddedRunHandle | undefined {
    return this.byConversationId.get(conversationId)?.handle;
  }

  getCommandYieldSignal(conversationId: string, runId: string): AbortSignal | undefined {
    const entry = this.byConversationId.get(conversationId);
    return entry?.runId === runId ? entry.commandYield.signal : undefined;
  }

  isActive(conversationId: string): boolean {
    const prefix = `${JSON.stringify([conversationId]).slice(0, -1)},`;
    return this.byConversationId.has(conversationId) || [...this.prepared.keys()].some(key => key.startsWith(prefix));
  }

  async abortByConversationId(
    conversationId: string,
    reason: 'user_cancelled' | 'parent_cancelled' | 'gateway_restart' = 'parent_cancelled',
    expectedRunId?: string,
  ): Promise<boolean> {
    const entry = this.byConversationId.get(conversationId);
    if (!entry || (expectedRunId !== undefined && entry.runId !== expectedRunId)) {
      const prepared = expectedRunId === undefined ? undefined : this.prepared.get(JSON.stringify([conversationId, expectedRunId]));
      if (!prepared) return false;
      prepared.abort(new AgentRunCancelledError('Embedded run aborted', reason));
      return true;
    }
    entry.abortController.abort(new AgentRunCancelledError('Embedded run aborted', reason));
    if (entry.attachWaiters.length > 0) {
      for (const wake of entry.attachWaiters.splice(0)) wake();
    }
    if (entry.handle) await entry.handle.abort();
    return true;
  }

  async steerByConversationId(conversationId: string, text: string, expectedRunId?: string, options?: EmbeddedSteerOptions): Promise<boolean> {
    const initial = this.byConversationId.get(conversationId);
    if (
      initial
      && !initial.handle
      && !initial.abortController.signal.aborted
      && (expectedRunId === undefined || initial.runId === expectedRunId)
      && (options?.waitForAttachMs ?? 0) > 0
    ) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          const index = initial.attachWaiters.indexOf(wake);
          if (index >= 0) initial.attachWaiters.splice(index, 1);
          resolve();
        }, options!.waitForAttachMs);
        timer.unref?.();
        const wake = () => {
          clearTimeout(timer);
          resolve();
        };
        initial.attachWaiters.push(wake);
      });
    }
    const handle = this.getByConversationId(conversationId);
    const entry = this.byConversationId.get(conversationId);
    if (!handle || !entry || (expectedRunId !== undefined && handle.runId !== expectedRunId)
      || !entry.acceptingSteers || entry.abortController.signal.aborted) {
      return false;
    }
    if (options?.voiceAgentInstruction) {
      const wasStreaming = handle.session.isStreaming;
      await handle.session.sendCustomMessage({ customType: VOICE_AGENT_INSTRUCTION_TYPE, content: text, display: false },
        { deliverAs: 'steer', triggerTurn: true });
      if (wasStreaming) entry.commandYield.abort();
      return true;
    }
    const transcript = options?.transcriptMessage;
    const unregister = transcript ? registerSteeringTranscript(conversationId, transcript, text) : undefined;
    if (transcript && options?.images?.length) entry.steeringImages.set(transcript, options.images);
    const cleanup = () => { unregister?.(); if (transcript) entry.steeringImages.delete(transcript); };
    entry.steeringCleanup.push(cleanup);
    try {
      const disposition = options?.images?.length
        ? await handle.session.steer(text, options.images)
        : await handle.session.steer(text);
      if (disposition === 'handled') {
        cleanup();
        options?.onHandled?.();
        return true;
      }
      if (!entry.acceptingSteers || entry.abortController.signal.aborted || this.byConversationId.get(conversationId) !== entry) {
        cleanup();
        try {
          handle.session.clearQueue?.();
        } catch {
          /* ignore */
        }
        return false;
      }
      if (disposition === 'queued') entry.commandYield.abort();
    } catch (error) {
      cleanup();
      throw error;
    }
    return true;
  }

  restoreSteeringImages(conversationId: string, runId: string, messages: AgentMessage[]): AgentMessage[] {
    const entry = this.byConversationId.get(conversationId);
    if (!entry || entry.runId !== runId || entry.steeringImages.size === 0) return messages;
    let next = messages;
    let after = -1;
    for (const [transcript, images] of entry.steeringImages) {
      const text = userMessageText(transcript);
      const index = messages.findIndex((message, index) => index > after && message.role === 'user'
        && (!(message as { turnId?: string }).turnId || (message as { turnId?: string }).turnId === runId)
        && (transcript.timestamp === undefined || (message as { timestamp?: number }).timestamp === transcript.timestamp)
        && userMessageText(message) === text);
      if (index < 0) continue;
      after = index;
      const user = messages[index] as Extract<AgentMessage, { role: 'user' }>;
      const content = typeof user.content === 'string' ? [{ type: 'text' as const, text: user.content }] : user.content;
      if (content.some(part => part.type === 'image')) continue;
      if (next === messages) next = [...messages];
      next[index] = { ...user, content: [...content, ...images] };
    }
    return next;
  }

  async injectAsyncCompletionByConversationId(
    conversationId: string,
    text: string,
    details?: Record<string, unknown>,
    expectedRunId?: string,
  ): Promise<boolean> {
    const handle = this.getByConversationId(conversationId);
    const entry = this.byConversationId.get(conversationId);
    if (!handle || !entry || (expectedRunId !== undefined && handle.runId !== expectedRunId)
      || entry.abortController.signal.aborted) {
      return false;
    }
    await handle.session.sendCustomMessage(
      {
        customType: ASYNC_HANDLE_COMPLETION_TYPE,
        content: text,
        display: false,
        ...(details ? { details } : {}),
      },
      { deliverAs: 'steer', triggerTurn: true },
    );
    return true;
  }

  async abortAll(reason: 'user_cancelled' | 'parent_cancelled' | 'gateway_restart' = 'parent_cancelled'): Promise<void> {
    const ids = [...this.byConversationId.keys()];
    await Promise.allSettled(ids.map((conversationId) => this.abortByConversationId(conversationId, reason)));
    for (const controller of this.prepared.values()) {
      controller.abort(new AgentRunCancelledError('Embedded run aborted', reason));
    }
  }

  listActiveConversationIds(): string[] {
    return [...this.byConversationId.keys()];
  }

  size(): number {
    return this.byConversationId.size;
  }
}

const embeddedRunRegistry = new EmbeddedRunRegistry();

export function getEmbeddedCommandYieldSignal(): AbortSignal | undefined {
  const conversationId = getEmbeddedExecutionSession();
  const runId = getEmbeddedExecutionRunId();
  if (conversationId && runId) return embeddedRunRegistry.getCommandYieldSignal(conversationId, runId);
}

function userMessageText(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  return typeof content === 'string' ? content.trim() : Array.isArray(content)
    ? content.filter(part => part?.type === 'text').map(part => part.text).join('\n').trim() : '';
}

export function restoreEmbeddedSteeringImages(conversationId: string, runId: string, messages: AgentMessage[]): AgentMessage[] {
  return embeddedRunRegistry.restoreSteeringImages(conversationId, runId, messages);
}

export function acquireEmbeddedRunLease(identity: EmbeddedRunIdentity): EmbeddedRunLease {
  return embeddedRunRegistry.acquire(identity);
}

export function reserveEmbeddedRunCancellation(identity: Pick<EmbeddedRunIdentity, 'conversationId' | 'runId'>): EmbeddedRunCancellation {
  return embeddedRunRegistry.reserveCancellation(identity);
}

export function getEmbeddedRunByConversationId(conversationId: string): EmbeddedRunHandle | undefined {
  return embeddedRunRegistry.getByConversationId(conversationId);
}

export function isEmbeddedRunActive(conversationId: string): boolean {
  return embeddedRunRegistry.isActive(conversationId);
}

export function abortEmbeddedRun(
  conversationId: string,
  reason: 'user_cancelled' | 'parent_cancelled' | 'gateway_restart' = 'parent_cancelled',
  expectedRunId?: string,
): Promise<boolean> {
  return embeddedRunRegistry.abortByConversationId(conversationId, reason, expectedRunId);
}

export function abortAllEmbeddedRuns(
  reason: 'user_cancelled' | 'parent_cancelled' | 'gateway_restart' = 'parent_cancelled',
): Promise<void> {
  return embeddedRunRegistry.abortAll(reason);
}

export function activeEmbeddedRunCount(): number {
  return embeddedRunRegistry.size();
}

export function queueEmbeddedSteer(conversationId: string, text: string, expectedRunId?: string, options?: EmbeddedSteerOptions): Promise<boolean> {
  return embeddedRunRegistry.steerByConversationId(conversationId, text, expectedRunId, options);
}

export function injectEmbeddedAsyncCompletion(
  conversationId: string,
  text: string,
  details?: Record<string, unknown>,
  expectedRunId?: string,
): Promise<boolean> {
  return embeddedRunRegistry.injectAsyncCompletionByConversationId(conversationId, text, details, expectedRunId);
}
