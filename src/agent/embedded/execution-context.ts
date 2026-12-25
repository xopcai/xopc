import { AsyncLocalStorage } from 'node:async_hooks';

import type { AgentStreamUiSurfacePayload } from '@xopcai/gateway-contract';

export interface ConsumedSecretRefValue {
  value: string;
  /** Defaults to true when omitted. */
  sensitive?: boolean;
  /** Optional normalized http(s) origin binding where browser injection is allowed. */
  origin?: string;
  /** Original staging timestamp (ms) preserved on pre-flight restore without extending TTL. */
  savedAt?: number;
}

export type EmbeddedSecretConsumer = (input: {
  ref: string;
  conversationId: string;
}) => Promise<string | ConsumedSecretRefValue>;

export type EmbeddedSecretRestorer = (input: {
  ref: string;
  conversationId: string;
  metadata: ConsumedSecretRefValue;
}) => Promise<void>;

type EmbeddedExecutionContext = {
  conversationId: string;
  /** Owning conversation for secret-ref resolution (parent conversation for delegated subagents). */
  secretConversationId?: string;
  runId?: string;
  consumeSecretRef?: EmbeddedSecretConsumer;
  restoreSecretRef?: EmbeddedSecretRestorer;
  onUiSurfaceUpdate?: (payload: AgentStreamUiSurfacePayload) => void;
};

const executionSessionStorage = new AsyncLocalStorage<EmbeddedExecutionContext>();

export function withoutEmbeddedExecutionSession<T>(run: () => T): T {
  return executionSessionStorage.exit(run);
}

export function runWithEmbeddedExecutionSession<T>(
  conversationId: string,
  run: () => T,
  runId?: string,
  options?: Pick<EmbeddedExecutionContext, 'consumeSecretRef' | 'restoreSecretRef' | 'onUiSurfaceUpdate' | 'secretConversationId'>,
): T {
  const current = executionSessionStorage.getStore();
  const consumeSecretRef = options?.consumeSecretRef ?? current?.consumeSecretRef;
  const restoreSecretRef = options?.restoreSecretRef ?? current?.restoreSecretRef;
  const secretConversationId = options?.secretConversationId
    ?? (current?.conversationId === conversationId ? current.secretConversationId : undefined);
  const onUiSurfaceUpdate = options?.onUiSurfaceUpdate
    ?? (current?.conversationId === conversationId && current.runId === runId ? current.onUiSurfaceUpdate : undefined);
  return executionSessionStorage.run(
    { conversationId, secretConversationId, runId, consumeSecretRef, restoreSecretRef, onUiSurfaceUpdate },
    run,
  );
}

export function getEmbeddedExecutionSession(): string | undefined {
  return executionSessionStorage.getStore()?.conversationId;
}

export function getEmbeddedSecretConversationId(): string | undefined {
  const store = executionSessionStorage.getStore();
  return store?.secretConversationId ?? store?.conversationId;
}

export function getEmbeddedExecutionRunId(): string | undefined {
  return executionSessionStorage.getStore()?.runId;
}

export function getEmbeddedSecretConsumer(): EmbeddedSecretConsumer | undefined {
  return executionSessionStorage.getStore()?.consumeSecretRef;
}

export function getEmbeddedSecretRestorer(): EmbeddedSecretRestorer | undefined {
  return executionSessionStorage.getStore()?.restoreSecretRef;
}

export function emitEmbeddedUiSurfaceUpdate(payload: AgentStreamUiSurfacePayload): void {
  executionSessionStorage.getStore()?.onUiSurfaceUpdate?.(payload);
}
