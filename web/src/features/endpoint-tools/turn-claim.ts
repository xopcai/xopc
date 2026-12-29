import type { EndpointTurnClaim } from '@xopcai/endpoint-tools-protocol';

const WAIT_TIMEOUT_MS = 10_000;
const CLOUD_WAKING_WAIT_TIMEOUT_MS = 30_000;

export interface EndpointTurnClaimRecovery {
  recover(): void;
  isWaking?: () => boolean;
}

let activeClaim: EndpointTurnClaim | undefined;
const waiters = new Set<(claim: EndpointTurnClaim) => void>();
const recoveryHandlers = new Set<EndpointTurnClaimRecovery>();

export function getActiveEndpointId(): string | undefined {
  return activeClaim?.endpointId;
}

export function registerEndpointTurnClaimRecovery(handler: EndpointTurnClaimRecovery): () => void {
  recoveryHandlers.add(handler);
  return () => {
    recoveryHandlers.delete(handler);
  };
}

export function publishEndpointTurnClaim(endpointId: string, token: string): void {
  activeClaim = { type: 'endpoint', endpointId, token };
  for (const resolve of waiters) resolve(activeClaim);
  waiters.clear();
}

export function clearEndpointTurnClaim(token?: string): void {
  if (!activeClaim || (token && activeClaim.token !== token)) return;
  activeClaim = undefined;
}

export function waitForEndpointTurnClaim(signal?: AbortSignal): Promise<EndpointTurnClaim> {
  if (activeClaim) return Promise.resolve(activeClaim);
  if (signal?.aborted) return Promise.reject(signal.reason);

  let waking = false;
  for (const handler of recoveryHandlers) {
    if (handler.isWaking?.()) waking = true;
    try {
      handler.recover();
    } catch {
      // Recovery triggers are best-effort; waiting continues until claim or timeout.
    }
  }
  if (activeClaim) return Promise.resolve(activeClaim);

  const timeoutMs = waking ? CLOUD_WAKING_WAIT_TIMEOUT_MS : WAIT_TIMEOUT_MS;

  return new Promise((resolve, reject) => {
    const onClaim = (claim: EndpointTurnClaim) => {
      cleanup();
      resolve(claim);
    };
    const onAbort = () => {
      cleanup();
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timeout = globalThis.setTimeout(() => {
      cleanup();
      reject(new Error('Endpoint connection is not ready'));
    }, timeoutMs);
    const cleanup = () => {
      globalThis.clearTimeout(timeout);
      waiters.delete(onClaim);
      signal?.removeEventListener('abort', onAbort);
    };
    waiters.add(onClaim);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
