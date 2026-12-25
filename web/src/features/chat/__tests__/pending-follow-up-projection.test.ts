import { describe, expect, it } from 'vitest';

import { projectPendingFollowUps, projectVisiblePendingFollowUps } from '../follow-up/pending-follow-up.types';

const row = (status: string) => ({
  id: status,
  clientMessageId: `client-${status}`,
  content: status,
  version: 1,
  effectiveDelivery: status === 'injecting' ? 'steer' : 'next',
  status,
});

describe('projectVisiblePendingFollowUps', () => {
  it('keeps the first queued input visible while paused', () => {
    expect(projectVisiblePendingFollowUps({ inputs: [row('queued')], control: { paused: true } })).toHaveLength(1);
  });
  it('hides the first unclaimed turn while preparation is in progress', () => {
    const inputs = [{ ...row('queued'), id: 'first' }, { ...row('queued'), id: 'second' }];
    expect(projectVisiblePendingFollowUps({ inputs, preparation: { state: 'preparing' } }).map((input) => input.id)).toEqual(['second']);
    expect(projectVisiblePendingFollowUps({ inputs, activeRunId: 'run-1' }).map((input) => input.id)).toEqual(['first', 'second']);
    expect(projectVisiblePendingFollowUps({ inputs, preparation: { state: 'preparation_failed' } }).map((input) => input.id)).toEqual(['first', 'second']);
  });
});

describe('projectPendingFollowUps', () => {
  it('shows only inputs that still need user-visible queue handling', () => {
    expect(projectPendingFollowUps([
      row('queued'),
      row('running'),
      row('injecting'),
      row('interrupted'),
      {
        ...row('queued'),
        id: 'browser-resume-1',
        clientMessageId: 'browser-assistance:wait-1',
        content: '用户已完成浏览器上的人工操作并交还控制权，请继续原任务。',
        origin: { type: 'system', source: 'internal' },
      },
    ]).map((input) => input.status)).toEqual(['queued', 'interrupted']);
  });
});
