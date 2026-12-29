import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearEndpointTurnClaim,
  publishEndpointTurnClaim,
  registerEndpointTurnClaimRecovery,
  waitForEndpointTurnClaim,
} from '../turn-claim';

afterEach(() => {
  clearEndpointTurnClaim();
  vi.useRealTimers();
});

describe('waitForEndpointTurnClaim', () => {
  it('triggers registered recovery handlers when claim is missing and resolves once published', async () => {
    const recover = vi.fn(() => {
      publishEndpointTurnClaim('web-endpoint', 't'.repeat(32));
    });
    const unregister = registerEndpointTurnClaimRecovery({ recover });
    try {
      const claim = await waitForEndpointTurnClaim();
      expect(recover).toHaveBeenCalledOnce();
      expect(claim).toEqual({
        type: 'endpoint',
        endpointId: 'web-endpoint',
        token: 't'.repeat(32),
      });
    } finally {
      unregister();
    }
  });

  it('rejects after 10s when not waking and no claim arrives', async () => {
    vi.useFakeTimers();
    const recover = vi.fn();
    const unregister = registerEndpointTurnClaimRecovery({ recover, isWaking: () => false });
    try {
      const pending = waitForEndpointTurnClaim();
      const caught = pending.catch((err) => err as Error);
      expect(recover).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(9_999);
      expect(recover).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(1);
      const error = await caught;
      expect(error).toBeInstanceOf(Error);
      expect(error instanceof Error ? error.message : '').toBe('Endpoint connection is not ready');
    } finally {
      unregister();
    }
  });

  it('extends timeout to 30s while cloud instance is waking', async () => {
    vi.useFakeTimers();
    const recover = vi.fn();
    const unregister = registerEndpointTurnClaimRecovery({ recover, isWaking: () => true });
    try {
      const pending = waitForEndpointTurnClaim();
      await vi.advanceTimersByTimeAsync(15_000);
      publishEndpointTurnClaim('cloud-endpoint', 'u'.repeat(32));

      await expect(pending).resolves.toEqual({
        type: 'endpoint',
        endpointId: 'cloud-endpoint',
        token: 'u'.repeat(32),
      });
    } finally {
      unregister();
    }
  });
});
