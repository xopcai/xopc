import { describe, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../../config/schema.js';
import {
  DEFAULT_AGENT_TURN_TIMEOUT_MS,
  MAX_AGENT_TURN_TIMEOUT_MS,
  MIN_AGENT_TURN_TIMEOUT_MS,
  AgentTurnUnsettledError,
  runAgentTurnWithTimeout,
  resolveAgentTurnTimeoutMs,
} from '../run-agent-turn-with-timeout.js';

describe('resolveAgentTurnTimeoutMs', () => {
  it('reads and clamps the effective agent runtime timeout', () => {
    const repository = initializeTestAgentCatalog();
    const config = ConfigSchema.parse({});
    const withTimeout = (timeoutMs: number) => {
      const main = repository.get('main')!;
      repository.update('main', main.revision, { id: 'main', enabled: true, runtime: { timeoutMs } });
      return config;
    };

    expect(DEFAULT_AGENT_TURN_TIMEOUT_MS).toBe(4 * 60 * 60 * 1000);
    expect(MAX_AGENT_TURN_TIMEOUT_MS).toBe(24 * 60 * 60 * 1000);
    expect(resolveAgentTurnTimeoutMs()).toBe(DEFAULT_AGENT_TURN_TIMEOUT_MS);
    expect(resolveAgentTurnTimeoutMs(withTimeout(90_000))).toBe(90_000);
    expect(resolveAgentTurnTimeoutMs(withTimeout(1_000))).toBe(MIN_AGENT_TURN_TIMEOUT_MS);
    expect(resolveAgentTurnTimeoutMs(withTimeout(MAX_AGENT_TURN_TIMEOUT_MS * 2)))
      .toBe(MAX_AGENT_TURN_TIMEOUT_MS);
  });
});

describe('runAgentTurnWithTimeout', () => {
  it('aborts and settles a timed-out agent within the cleanup grace period', async () => {
    vi.useFakeTimers();
    try {
      let settleTurn!: () => void;
      const turn = new Promise<void>((resolve) => {
        settleTurn = resolve;
      });
      const agent = {
        abort: vi.fn(() => settleTurn()),
        waitForIdle: vi.fn().mockResolvedValue(undefined),
      } as any;
      const promise = runAgentTurnWithTimeout(agent, () => turn, 100, {
        abortGraceMs: 50,
      });
      const rejection = expect(promise).rejects.toThrow('Agent turn timed out');
      await vi.advanceTimersByTimeAsync(100);

      await rejection;
      expect(agent.abort).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails cleanup when the turn callback remains active after the agent becomes idle', async () => {
    vi.useFakeTimers();
    try {
      const agent = {
        abort: vi.fn(),
        waitForIdle: vi.fn().mockResolvedValue(undefined),
      } as any;
      const promise = runAgentTurnWithTimeout(agent, () => new Promise(() => {}), 100, {
        abortGraceMs: 50,
      });
      const rejection = expect(promise).rejects.toBeInstanceOf(AgentTurnUnsettledError);
      await vi.advanceTimersByTimeAsync(150);
      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds user abort settlement when the active turn ignores AbortSignal', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const agent = {
        abort: vi.fn(),
        waitForIdle: vi.fn().mockResolvedValue(undefined),
      } as any;
      let settled = false;
      const promise = runAgentTurnWithTimeout(agent, () => new Promise(() => {}), 60_000, {
        abortSignal: controller.signal,
        userAbortGraceMs: 250,
      }).then(() => {
        settled = true;
      });
      controller.abort(new Error('user_cancelled'));
      expect(agent.abort).toHaveBeenCalledOnce();
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(250);
      await promise;
      expect(settled).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('handoff deadline extension', () => {
  it('extends only once and still aborts at the final deadline', async () => {
    vi.useFakeTimers();
    try {
      let settle!: () => void;
      const turn = new Promise<void>(resolve => { settle = resolve; });
      const agent = { abort: vi.fn(() => settle()), waitForIdle: vi.fn().mockResolvedValue(undefined) } as any;
      const extension = vi.fn(() => 20);
      const promise = runAgentTurnWithTimeout(agent, () => turn, 80, { timeoutExtensionMs: extension });
      const rejected = expect(promise).rejects.toThrow('timed out after 0.1s');
      await vi.advanceTimersByTimeAsync(80);
      expect(agent.abort).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(20);
      await rejected;
      expect(extension).toHaveBeenCalledOnce();
      expect(agent.abort).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('clears the extended timer when the handoff finishes early', async () => {
    vi.useFakeTimers();
    try {
      let settle!: () => void;
      const turn = new Promise<void>(resolve => { settle = resolve; });
      const agent = { abort: vi.fn(), waitForIdle: vi.fn() } as any;
      const promise = runAgentTurnWithTimeout(agent, () => turn, 80, { timeoutExtensionMs: () => 20 });
      await vi.advanceTimersByTimeAsync(80);
      settle(); await promise;
      expect(vi.getTimerCount()).toBe(0);
      expect(agent.abort).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});
