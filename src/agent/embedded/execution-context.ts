import { AsyncLocalStorage } from 'node:async_hooks';

import type { AgentStreamUiSurfacePayload } from '@xopcai/gateway-contract';

export type EmbeddedSecretConsumer = (input: { ref: string; conversationId: string }) => Promise<string>;

type EmbeddedExecutionContext = {
  conversationId: string;
  runId?: string;
  consumeSecretRef?: EmbeddedSecretConsumer;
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
  options?: Pick<EmbeddedExecutionContext, 'consumeSecretRef' | 'onUiSurfaceUpdate'>,
): T {
  const current = executionSessionStorage.getStore();
  const consumeSecretRef = options?.consumeSecretRef ?? current?.consumeSecretRef;
  const onUiSurfaceUpdate = options?.onUiSurfaceUpdate
    ?? (current?.conversationId === conversationId && current.runId === runId ? current.onUiSurfaceUpdate : undefined);
  return executionSessionStorage.run(
    { conversationId, runId, consumeSecretRef, onUiSurfaceUpdate },
    run,
  );
}

export function getEmbeddedExecutionSession(): string | undefined {
  return executionSessionStorage.getStore()?.conversationId;
}

export function getEmbeddedExecutionRunId(): string | undefined {
  return executionSessionStorage.getStore()?.runId;
}

export function getEmbeddedSecretConsumer(): EmbeddedSecretConsumer | undefined {
  return executionSessionStorage.getStore()?.consumeSecretRef;
}

export function emitEmbeddedUiSurfaceUpdate(payload: AgentStreamUiSurfacePayload): void {
  executionSessionStorage.getStore()?.onUiSurfaceUpdate?.(payload);
}
