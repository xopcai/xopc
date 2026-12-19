import { describe, expect, it } from 'vitest';

import {
  isActiveRunStreamStale,
  markActiveRunStalled,
  markRunRecovering,
  markRunRecoveryComplete,
} from '../tui-run-state.js';
import { dispatchAgentEvent } from '../tui-agent-events.js';
import { createInitialState } from '../tui-types.js';
import { defaultTranscriptForkKey } from '../tui-transcript-tree-picker.js';
import { createTuiControlCommands } from '../tui-control-commands.js';

describe('tui stream recovery helpers', () => {
  it('marks an active stale run as stalled without clearing the active run id', () => {
    const state = createInitialState('agent:main:main');
    state.activeRunId = 'run-1';
    state.activityStatus = 'streaming';
    state.runStatus = {
      ...state.runStatus,
      phase: 'streaming',
      runId: 'run-1',
      startedAt: 1_000,
      lastActivityAt: 1_000,
    };

    expect(isActiveRunStreamStale(state, 32_000, 30_000)).toBe(true);
    expect(markActiveRunStalled(state, 32_000)).toBe(true);

    expect(state.activeRunId).toBe('run-1');
    expect(state.runStatus.phase).toBe('stalled');
    expect(state.runStatus.startedAt).toBe(1_000);
    expect(state.runStatus.stalledAt).toBe(32_000);
  });

  it('does not repeatedly mark an already recovering run stale', () => {
    const state = createInitialState('agent:main:main');
    state.activeRunId = 'run-1';
    state.activityStatus = 'recovering';
    markRunRecovering(state, 10_000);

    expect(isActiveRunStreamStale(state, 50_000, 30_000)).toBe(false);
    markRunRecoveryComplete(state, 51_000);

    expect(state.activeRunId).toBe('run-1');
    expect(state.runStatus.phase).toBe('stalled');
    expect(state.runStatus.recoveredAt).toBe(51_000);
  });

  it('watches reviewing runs for staleness and keeps progress events in running state', () => {
    const state = createInitialState('11111111-2222-4333-8444-555555555555');
    state.activeRunId = 'run-2';
    state.activityStatus = 'reviewing';
    state.runStatus = {
      ...state.runStatus,
      phase: 'streaming',
      runId: 'run-2',
      startedAt: 1_000,
      lastActivityAt: 1_000,
    };

    expect(isActiveRunStreamStale(state, 32_000, 30_000)).toBe(true);

    const statuses: string[] = [];
    dispatchAgentEvent(
      'progress',
      { runId: 'run-2', payload: { message: 'Scanning repo' } },
      state,
      {} as never,
      { requestRender: () => {} } as never,
      (status) => {
        statuses.push(status);
        state.activityStatus = status as typeof state.activityStatus;
      },
    );

    expect(statuses.at(-1)).toBe('running');
    expect(state.progressMessage).toBe('Scanning repo');
  });

  it('generates valid UUID keys for transcript forks', () => {
    const key = defaultTranscriptForkKey('11111111-2222-4333-8444-555555555555', 'row-4');
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  it('allows setting approvalTier via /permissions', async () => {
    const state = createInitialState('11111111-2222-4333-8444-555555555555');
    let savedPolicy: unknown;
    const runControl = createTuiControlCommands({
      client: {
        getInteractionPolicy: async () => ({ mode: 'default', access: 'configured', approvalTier: 'auto' }),
        setInteractionPolicy: async (_id, policy) => {
          savedPolicy = policy;
          return policy;
        },
      } as never,
      state,
      choose: async () => undefined,
      showText: () => {},
      refresh: () => {},
    });

    const msg = await runControl('permissions', 'ask');
    expect(savedPolicy).toMatchObject({ mode: 'default', access: 'configured', approvalTier: 'ask' });
    expect(msg).toContain('Approval: ask');
  });
});
