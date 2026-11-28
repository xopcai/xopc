/**
 * Agent Event Handler — coordinates listeners on pi-agent events.
 *
 * Thin façade around {@link SessionEventBus}: request-limit accounting and
 * lifecycle hook emission register at construction time, and callers can add
 * extra listeners via {@link AgentEventHandler.registerListener}.
 */

import type { AgentEvent } from '@earendil-works/pi-agent-core';
import type { SessionContext } from '../session/session-context.js';
import type { RequestLimiter } from '../models/request-limiter.js';
import type { LifecycleManager } from '../lifecycle/index.js';
import { extractTextContent } from '../context/workspace.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('AgentEventHandler');

export type SessionEventListener = (event: AgentEvent, context: SessionContext) => void;
export type SessionEventTypeFilter = AgentEvent['type'] | 'all';

export class SessionEventBus {
  private readonly listeners = new Map<SessionEventTypeFilter, SessionEventListener[]>();

  on(type: SessionEventTypeFilter, listener: SessionEventListener): () => void {
    const bucket = this.listeners.get(type) ?? [];
    bucket.push(listener);
    this.listeners.set(type, bucket);
    return () => {
      const current = this.listeners.get(type);
      if (!current) return;
      const idx = current.indexOf(listener);
      if (idx >= 0) current.splice(idx, 1);
    };
  }

  dispatch(event: AgentEvent, context: SessionContext | null): void {
    if (!context) {
      if (event.type !== 'message_update') {
        log.warn(
          { eventType: event.type },
          `Agent event ignored (no SessionContext): ${event.type}`,
        );
      }
      return;
    }
    const exact = this.listeners.get(event.type);
    if (exact) {
      for (const listener of exact) {
        listener(event, context);
      }
    }
    const all = this.listeners.get('all');
    if (all) {
      for (const listener of all) {
        listener(event, context);
      }
    }
  }
}

function installRequestLimitListener(
  bus: SessionEventBus,
  deps: {
    requestLimiter: RequestLimiter;
    lifecycleManager: LifecycleManager;
  },
): void {
  bus.on('agent_start', (_event, context) => {
    const result = deps.requestLimiter.recordRequest();

    deps.lifecycleManager
      .emit(
        'llm_request',
        context.conversationId,
        { requestNumber: result.count, maxRequests: result.limit },
        context,
      )
      .catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn(
          {
            err,
            errorMessage: em,
            conversationId: context.conversationId,
            requestNumber: result.count,
            maxRequests: result.limit,
          },
          `Lifecycle emit llm_request failed: ${em}`,
        );
      });

    if (result.shouldStop) {
      log.error(
        { count: result.count, limit: result.limit, conversationId: context.conversationId },
        `Request limit reached (${result.count}/${result.limit}) for session`,
      );
    }
  });

  bus.on('turn_end', () => {
    deps.requestLimiter.reset();
  });
}

function installLifecycleHookListener(bus: SessionEventBus, lifecycleManager: LifecycleManager): void {
  bus.on('message_end', (event, context) => {
    const e = event as Extract<AgentEvent, { type: 'message_end' }>;
    if (e.message?.role !== 'assistant') return;
    const content = e.message.content;
    const text = Array.isArray(content)
      ? extractTextContent(content as Array<{ type: string; text?: string }>)
      : String(content);
    log.debug({ contentLength: text.length }, 'Assistant response complete');

    lifecycleManager
      .emit(
        'llm_response',
        context.conversationId,
        { response: text, usage: (e.message as { usage?: unknown }).usage },
        context,
      )
      .catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn(
          { err, errorMessage: em, conversationId: context.conversationId, responseChars: text.length },
          `Lifecycle emit llm_response failed: ${em}`,
        );
      });
  });

  bus.on('tool_execution_start', (event, context) => {
    const e = event as Extract<AgentEvent, { type: 'tool_execution_start' }>;
    lifecycleManager
      .emit(
        'tool_call_start',
        context.conversationId,
        {
          toolName: e.toolName,
          arguments: e.args || {},
          attemptNumber: 1,
          maxAttempts: 3,
        },
        context,
      )
      .catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn(
          { err, errorMessage: em, conversationId: context.conversationId, tool: e.toolName },
          `Lifecycle emit tool_call_start failed: ${em}`,
        );
      });
  });

  bus.on('tool_execution_end', (event, context) => {
    const e = event as Extract<AgentEvent, { type: 'tool_execution_end' }>;
    const durationMs = (e as { durationMs?: number }).durationMs || 0;
    lifecycleManager
      .emit(
        'tool_call_end',
        context.conversationId,
        {
          toolName: e.toolName,
          success: !e.isError,
          result: e.result,
          error: e.isError ? String(e.result) : undefined,
          durationMs,
        },
        context,
      )
      .catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn(
          { err, errorMessage: em, conversationId: context.conversationId, tool: e.toolName },
          `Lifecycle hook tool_call_end failed: ${em}`,
        );
      });
  });
}

export interface AgentEventHandlerConfig {
  requestLimiter: RequestLimiter;
  lifecycleManager: LifecycleManager;
}

export class AgentEventHandler {
  private readonly bus: SessionEventBus;

  constructor(config: AgentEventHandlerConfig) {
    this.bus = new SessionEventBus();
    installRequestLimitListener(this.bus, {
      requestLimiter: config.requestLimiter,
      lifecycleManager: config.lifecycleManager,
    });
    installLifecycleHookListener(this.bus, config.lifecycleManager);
  }

  handle(event: AgentEvent, context: SessionContext | null): void {
    this.bus.dispatch(event, context);
  }

  registerListener(type: SessionEventTypeFilter, listener: SessionEventListener): () => void {
    return this.bus.on(type, listener);
  }
}
