import { AsyncLocalStorage } from 'node:async_hooks';

export type EmbeddedSecretConsumer = (input: { ref: string; conversationId: string }) => Promise<string>;

type EmbeddedExecutionContext = {
  conversationId: string;
  runId?: string;
  consumeSecretRef?: EmbeddedSecretConsumer;
};

const executionSessionStorage = new AsyncLocalStorage<EmbeddedExecutionContext>();

export function withoutEmbeddedExecutionSession<T>(run: () => T): T {
  return executionSessionStorage.exit(run);
}

export function runWithEmbeddedExecutionSession<T>(
  conversationId: string,
  run: () => T,
  runId?: string,
  options?: { consumeSecretRef?: EmbeddedSecretConsumer },
): T {
  const consumeSecretRef = options?.consumeSecretRef ?? executionSessionStorage.getStore()?.consumeSecretRef;
  return executionSessionStorage.run(
    { conversationId, runId, ...(consumeSecretRef ? { consumeSecretRef } : {}) },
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
