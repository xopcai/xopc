import type { ModelThinkingCapabilities, ModelThinkingValue } from '@xopcai/gateway-contract';

import { normalizeThinkLevel } from '../../transcript/thinking-types.js';
import type {
  ExternalDriverTurnContext,
  ExternalRuntimeRateLimitWindow,
} from '../types.js';

export const EXTERNAL_THINKING_ORDER: ReadonlyArray<ModelThinkingValue> = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

export type JsonRecord = Record<string, unknown>;

export function asJsonRecord(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function mapEffortToThinkingValue(raw: unknown): ModelThinkingValue | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === 'none' || trimmed === 'off' || trimmed === 'disabled') return 'off';
  const normalized = normalizeThinkLevel(trimmed);
  if (normalized && EXTERNAL_THINKING_ORDER.includes(normalized as ModelThinkingValue)) {
    return normalized as ModelThinkingValue;
  }
  return undefined;
}

export function buildThinkingCapabilitiesFromOptions(
  rawOptions: ReadonlyArray<ModelThinkingValue>,
  preferredInitial?: ModelThinkingValue,
): ModelThinkingCapabilities | undefined {
  const deduped: ModelThinkingValue[] = [];
  for (const option of rawOptions) {
    if (!deduped.includes(option)) deduped.push(option);
  }
  if (deduped.length === 0) return undefined;
  deduped.sort((a, b) => EXTERNAL_THINKING_ORDER.indexOf(a) - EXTERNAL_THINKING_ORDER.indexOf(b));
  const initialValue = (preferredInitial && deduped.includes(preferredInitial))
    ? preferredInitial
    : deduped.includes('medium')
      ? 'medium'
      : deduped[0]!;
  if (deduped.length === 1) {
    return {
      mode: deduped[0] === 'off' ? 'none' : 'fixed',
      options: deduped,
      initialValue,
      supportsAdaptive: false,
    };
  }
  return {
    mode: 'levels',
    options: deduped,
    initialValue,
    supportsAdaptive: false,
  };
}

export function truncateExternalCommandDescription(raw: string, maxChars = 160): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars - 1).trimEnd()}…` : trimmed;
}

export function normalizeRateLimitResetMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function normalizeRateLimitWindow(input: {
  usedPercent?: number;
  utilization?: number;
  windowDurationMins?: number;
  resetsAt?: unknown;
}): ExternalRuntimeRateLimitWindow | undefined {
  const rawPct = typeof input.utilization === 'number' && Number.isFinite(input.utilization)
    ? (input.utilization <= 1 && input.utilization > 0 ? input.utilization * 100 : input.utilization)
    : typeof input.usedPercent === 'number' && Number.isFinite(input.usedPercent)
      ? input.usedPercent
      : undefined;
  if (rawPct === undefined) return undefined;
  const resetsAt = normalizeRateLimitResetMs(input.resetsAt);
  const windowDurationMins =
    typeof input.windowDurationMins === 'number' && Number.isFinite(input.windowDurationMins) && input.windowDurationMins > 0
      ? input.windowDurationMins
      : undefined;
  return {
    usedPercent: Math.max(0, Math.min(100, Math.round(rawPct))),
    ...(windowDurationMins ? { windowDurationMins } : {}),
    ...(resetsAt ? { resetsAt } : {}),
  };
}

export interface ExternalTurnStreamSequencer {
  readonly activeMessageId: string | undefined;
  readonly activeThoughtId: string | undefined;
  emitTextDelta(delta: string, explicitItemId?: string): void;
  emitThinkingDelta(delta: string, explicitItemId?: string): void;
  flushMessage(): void;
  flushThought(): void;
  flushAll(): void;
}

export function createExternalTurnStreamSequencer(
  emit: ExternalDriverTurnContext['emit'],
): ExternalTurnStreamSequencer {
  let activeMessageId: string | undefined;
  let activeThoughtId: string | undefined;
  let messageSeq = 0;
  let thoughtSeq = 0;

  const flushMessage = () => {
    if (!activeMessageId) return;
    emit({ type: 'text_done', itemId: activeMessageId });
    activeMessageId = undefined;
  };

  const flushThought = () => {
    if (!activeThoughtId) return;
    emit({ type: 'thinking_done', itemId: activeThoughtId });
    activeThoughtId = undefined;
  };

  return {
    get activeMessageId() {
      return activeMessageId;
    },
    get activeThoughtId() {
      return activeThoughtId;
    },
    emitTextDelta(delta: string, explicitItemId?: string) {
      if (!delta) return;
      flushThought();
      const nextId = explicitItemId || activeMessageId || `msg-${++messageSeq}`;
      if (activeMessageId && activeMessageId !== nextId) {
        emit({ type: 'text_done', itemId: activeMessageId });
      }
      activeMessageId = nextId;
      emit({ type: 'text_delta', itemId: nextId, delta });
    },
    emitThinkingDelta(delta: string, explicitItemId?: string) {
      if (!delta) return;
      const nextId = explicitItemId || activeThoughtId || `thought-${++thoughtSeq}`;
      if (activeThoughtId && activeThoughtId !== nextId) {
        emit({ type: 'thinking_done', itemId: activeThoughtId });
      }
      activeThoughtId = nextId;
      emit({ type: 'thinking_delta', itemId: nextId, delta });
    },
    flushMessage,
    flushThought,
    flushAll() {
      flushThought();
      flushMessage();
    },
  };
}
