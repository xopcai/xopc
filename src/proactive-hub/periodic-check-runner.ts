import {
  PROACTIVE_MESSAGE_TYPE,
  ProactiveMessageSchema,
  type ProactiveProvenance,
  type SignalQuickAction,
} from '@xopcai/gateway-contract';
import type { ZodType } from 'zod';

import { resolveModel } from '../providers/index.js';
import { stripCodeFences } from '../providers/model-response.js';
import { appendTranscriptEntry } from '../storage/sqlite/transcript-repository.js';
import { completeProactiveWithLoopGuard, runWithBoundedLoopRecovery } from './stream-loop-guard.js';

export interface ProactiveModelCallOptions {
  operation: string;
  prompt: string;
  now: number;
  timeoutMs: number;
  maxTokens: number;
  temperature?: number;
  conversationId?: string;
  shutdownSignal?: AbortSignal;
  onControllerChange?: (controller: AbortController | undefined) => void;
  customCall?: (signal: AbortSignal) => Promise<string>;
  resolveModelRef: () => string | undefined;
  missingModelError?: string;
}

/**
 * Executes a bounded, read-only single-shot proactive LLM call with unified
 * timeout/shutdown abort handling, error extraction, and text output.
 * Shared by ProactiveHubService and ProactivityService.
 */
export async function executeBoundedProactiveModelCall(options: ProactiveModelCallOptions): Promise<string> {
  if (options.shutdownSignal?.aborted) {
    throw options.shutdownSignal.reason ?? new Error('Proactive check stopped');
  }
  const controller = new AbortController();
  options.onControllerChange?.(controller);

  const onShutdown = () => {
    controller.abort(options.shutdownSignal?.reason ?? new Error('Proactive check stopped'));
  };
  if (options.shutdownSignal) {
    options.shutdownSignal.addEventListener('abort', onShutdown, { once: true });
  }

  const timer = setTimeout(
    () => controller.abort(new Error(`Proactive model call (${options.operation}) timed out`)),
    options.timeoutMs,
  );
  timer.unref?.();

  let rejectAbort: (() => void) | undefined;
  try {
    const operationPromise = options.customCall
      ? options.customCall(controller.signal)
      : (async () => {
          const modelRef = options.resolveModelRef();
          if (!modelRef) throw new Error(options.missingModelError ?? 'Personal model is unavailable');
          const resolvedModel = resolveModel(modelRef);
          return await runWithBoundedLoopRecovery(
            () => completeProactiveWithLoopGuard(
              resolvedModel,
              { messages: [{ role: 'user', content: options.prompt, timestamp: options.now }] },
              {
                signal: controller.signal,
                maxTokens: options.maxTokens,
                ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
              },
              { operation: options.operation, conversationId: options.conversationId },
            ),
            () => completeProactiveWithLoopGuard(
              resolvedModel,
              {
                messages: [{
                  role: 'user',
                  content: `${options.prompt}\n\n[RECOVERY] Your previous attempt was aborted due to repeated output. Reply immediately with concise, valid JSON only.`,
                  timestamp: options.now,
                }],
              },
              {
                signal: controller.signal,
                maxTokens: Math.max(256, Math.floor(options.maxTokens / 2)),
                temperature: 0,
              },
              { operation: `${options.operation}.recover`, conversationId: options.conversationId },
            ),
          );
        })();

    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(controller.signal.reason ?? new Error('Proactive check stopped'));
      if (controller.signal.aborted) {
        rejectAbort();
      } else {
        controller.signal.addEventListener('abort', rejectAbort, { once: true });
      }
    });

    // Prevent unhandled rejections if the underlying model promise settles after abort wins the race.
    operationPromise.catch(() => undefined);

    return await Promise.race([operationPromise, aborted]);
  } finally {
    clearTimeout(timer);
    if (rejectAbort) controller.signal.removeEventListener('abort', rejectAbort);
    if (options.shutdownSignal) options.shutdownSignal.removeEventListener('abort', onShutdown);
    options.onControllerChange?.(undefined);
  }
}

/**
 * Strips markdown fences, parses JSON, and validates a proactive check decision
 * against its Zod schema.
 */
export function parseProactiveJsonDecision<T>(raw: string, schema: ZodType<T>): T {
  return schema.parse(JSON.parse(stripCodeFences(raw)));
}

/**
 * Clamps a dynamic re-check interval between `[minIntervalMs, maxIntervalMs]`
 * and caps the resulting timestamp at `deadlineAt` when provided.
 */
export function computeBoundedNextCheckAt(input: {
  now: number;
  suggestedIntervalMs?: number;
  defaultIntervalMs: number;
  minIntervalMs: number;
  maxIntervalMs: number;
  deadlineAt?: number | null;
}): number {
  const interval = input.suggestedIntervalMs !== undefined
    ? Math.max(input.minIntervalMs, Math.min(input.suggestedIntervalMs, input.maxIntervalMs))
    : input.defaultIntervalMs;
  const candidate = input.now + interval;
  return input.deadlineAt !== undefined && input.deadlineAt !== null
    ? Math.min(candidate, input.deadlineAt)
    : candidate;
}

/**
 * Validates and appends a `PROACTIVE_MESSAGE_TYPE` custom entry into the target
 * Personal Assistant conversation transcript. Shared by ProactiveHub Tier-S chat
 * escalations, recurring AttentionThread outreach, and one-shot follow-ups.
 */
export function appendProactiveTranscriptMessage(input: {
  outreachId: string;
  threadId: string;
  conversationId: string;
  originTranscriptId: string;
  text: string;
  provenance: ProactiveProvenance;
  quickActions?: SignalQuickAction[];
  createdAt: number;
  entryOptions?: {
    transcriptId?: string;
    entryId?: string;
  };
}): { entryId: string; text: string } {
  const message = ProactiveMessageSchema.parse({
    version: 1,
    outreachId: input.outreachId,
    threadId: input.threadId,
    conversationId: input.conversationId,
    originTranscriptId: input.originTranscriptId,
    text: input.text.slice(0, 12_000),
    provenance: input.provenance,
    ...(input.quickActions && input.quickActions.length > 0 ? { quickActions: input.quickActions } : {}),
    createdAt: input.createdAt,
  });
  const entry = appendTranscriptEntry(
    input.conversationId,
    {
      role: 'custom',
      customType: PROACTIVE_MESSAGE_TYPE,
      content: message.text,
      details: message,
      display: true,
      timestamp: input.createdAt,
    },
    input.entryOptions,
  );
  return { entryId: entry.entry_id, text: message.text };
}
