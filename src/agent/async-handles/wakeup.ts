import { isAsyncHandleClientMessageId } from '@xopcai/gateway-contract';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { findSessionInputByRunId } from '../../storage/sqlite/session-input-repository.js';
import { createLogger } from '../../utils/logger.js';
import { resolveGlobalSingleton } from '../../utils/global-singleton.js';
import { injectEmbeddedAsyncCompletion } from '../embedded/runs.js';
import {
  asyncHandleRegistry,
  type AsyncHandleRegistry,
  type AsyncHandleSnapshot,
} from './registry.js';

const log = createLogger('AsyncHandleWakeup');
const MAX_COMPLETION_BODY_CHARS = 4_000;

export interface AsyncHandleHostHooks {
  onIdleWakeup?: (
    conversationId: string,
    handle: AsyncHandleSnapshot,
    messageText: string,
  ) => Promise<boolean> | boolean;
  onChanged?: (
    conversationId: string,
    handle: AsyncHandleSnapshot,
    runningHandles: AsyncHandleSnapshot[],
  ) => void;
}

export interface AsyncHandleWakeupOptions {
  registry?: AsyncHandleRegistry;
  injectMidTurn?: (
    conversationId: string,
    text: string,
    details?: Record<string, unknown>,
  ) => Promise<boolean>;
  onIdleWakeup?: AsyncHandleHostHooks['onIdleWakeup'];
  onChanged?: AsyncHandleHostHooks['onChanged'];
}

export function formatAsyncHandleCompletionMessage(handle: AsyncHandleSnapshot): string {
  const durationSec = (handle.durationMs / 1000).toFixed(1);
  const rawBody = (handle.summary ?? handle.error ?? '').trim();
  const body = rawBody.length > MAX_COMPLETION_BODY_CHARS
    ? `${rawBody.slice(0, MAX_COMPLETION_BODY_CHARS)}\n[Truncated; inspect full details via wait_async status handleIds=["${handle.id}"] or exec_command action="status".]`
    : rawBody;
  return [
    `<async_handle_completed id="${handle.id}" kind="${handle.kind}" status="${handle.status}" duration_s="${durationSec}">`,
    `Label: ${handle.label}`,
    ...(body ? [body] : []),
    '</async_handle_completed>',
  ].join('\n');
}

/**
 * Coordinates automatic completion delivery for detached async handles:
 * - If the owning conversation currently has an active embedded run (and did not
 *   already consume the handle via `wait_async`), injects the completion mid-turn
 *   as hidden custom steer context so the model sees it before the next LLM call.
 * - If the conversation is idle, delegates to the host `onIdleWakeup` callback
 *   (e.g. Gateway `submitSessionInput`) to wake the session cleanly.
 */
export class AsyncHandleWakeupCoordinator {
  private readonly registry: AsyncHandleRegistry;
  private readonly injectMidTurn: NonNullable<AsyncHandleWakeupOptions['injectMidTurn']>;
  private readonly inFlight = new Set<string>();
  private readonly unsubscribeSettled: () => void;
  private readonly unsubscribeChanged: () => void;
  private hostHooks: AsyncHandleHostHooks;

  constructor(options: AsyncHandleWakeupOptions = {}) {
    this.registry = options.registry ?? asyncHandleRegistry();
    this.injectMidTurn = options.injectMidTurn ?? ((conversationId, text, details) =>
      injectEmbeddedAsyncCompletion(conversationId, text, details));
    this.hostHooks = {
      onIdleWakeup: options.onIdleWakeup,
      onChanged: options.onChanged,
    };

    this.unsubscribeSettled = this.registry.onUnacknowledgedSettled((owner, handle) => {
      void this.deliverCompletion(owner, handle);
    });
    this.unsubscribeChanged = this.registry.onChanged((owner, handle) => {
      const onChanged = this.hostHooks.onChanged;
      if (!onChanged) return;
      try {
        onChanged(owner, handle, this.registry.listRunning(owner));
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        log.warn({ err, owner, handleId: handle.id, errorMessage }, `Async handle change callback failed: ${errorMessage}`);
      }
    });
  }

  setHostHooks(hooks: AsyncHandleHostHooks): () => void {
    this.hostHooks = { ...hooks };
    return () => {
      if (this.hostHooks.onIdleWakeup === hooks.onIdleWakeup && this.hostHooks.onChanged === hooks.onChanged) {
        this.hostHooks = {};
      }
    };
  }

  async deliverCompletion(owner: string, handle: AsyncHandleSnapshot): Promise<'mid_turn' | 'idle_wakeup' | 'skipped'> {
    if (this.inFlight.has(handle.id)) return 'skipped';
    const current = this.registry.get(owner, handle.id);
    if (!current || !current.detached || current.acknowledged || current.status === 'running') {
      return 'skipped';
    }
    this.inFlight.add(handle.id);
    try {
      const text = formatAsyncHandleCompletionMessage(current);
      const details: Record<string, unknown> = {
        handleId: current.id,
        kind: current.kind,
        status: current.status,
        durationMs: current.durationMs,
      };
      try {
        const injected = await this.injectMidTurn(owner, text, details);
        if (injected) {
          this.registry.acknowledge(owner, [current.id]);
          log.debug({ conversationId: owner, handleId: current.id, kind: current.kind, status: current.status },
            'Injected async handle completion mid-turn');
          return 'mid_turn';
        }
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        log.warn({ err, conversationId: owner, handleId: current.id, errorMessage },
          `Mid-turn async handle injection failed: ${errorMessage}`);
      }

      if (this.hostHooks.onIdleWakeup) {
        try {
          const woken = await this.hostHooks.onIdleWakeup(owner, current, text);
          if (woken) {
            this.registry.acknowledge(owner, [current.id]);
            log.debug({ conversationId: owner, handleId: current.id, kind: current.kind, status: current.status },
              'Submitted idle wakeup for completed async handle');
            return 'idle_wakeup';
          }
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          log.warn({ err, conversationId: owner, handleId: current.id, errorMessage },
            `Idle async handle wakeup failed: ${errorMessage}`);
        }
      }
      return 'skipped';
    } finally {
      this.inFlight.delete(handle.id);
    }
  }

  dispose(): void {
    this.unsubscribeSettled();
    this.unsubscribeChanged();
    this.hostHooks = {};
  }
}

export function ensureEmbeddedAsyncHandleWakeup(): AsyncHandleWakeupCoordinator {
  return resolveGlobalSingleton(
    Symbol.for('xopc.asyncHandleWakeupCoordinator'),
    () => new AsyncHandleWakeupCoordinator(),
  );
}

export function registerAsyncHandleHostHooks(hooks: AsyncHandleHostHooks): () => void {
  return ensureEmbeddedAsyncHandleWakeup().setHostHooks(hooks);
}

/** Only host-created async-handle idle wakeup inputs may be hidden from user message bubbles. */
export function getAsyncHandleWakeupInput(conversationId: string, runId: string) {
  if (!isXopcDatabaseOpen()) return undefined;
  const input = findSessionInputByRunId(conversationId, runId);
  return input?.origin.type === 'system'
    && input.origin.source === 'internal'
    && isAsyncHandleClientMessageId(input.clientMessageId)
    ? { content: input.content, clientMessageId: input.clientMessageId }
    : undefined;
}
