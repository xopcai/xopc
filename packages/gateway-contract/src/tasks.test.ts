import { describe, expect, it } from 'vitest';

import {
  TaskChangedEventSchema,
  TaskCommandSchema,
  TaskContractInputSchema,
  TaskCreateRequestSchema,
  TaskDeletedEventSchema,
  TaskSchema,
  TaskStatusSchema,
  isTerminalTaskStatus,
} from './tasks.js';

describe('Task contracts (minimal 6-state model)', () => {
  it('supports exactly the 6 canonical task statuses', () => {
    expect(TaskStatusSchema.options).toEqual([
      'queued',
      'running',
      'waiting_user',
      'completed',
      'failed',
      'cancelled',
    ]);
    expect(isTerminalTaskStatus('queued')).toBe(false);
    expect(isTerminalTaskStatus('running')).toBe(false);
    expect(isTerminalTaskStatus('waiting_user')).toBe(false);
    expect(isTerminalTaskStatus('completed')).toBe(true);
    expect(isTerminalTaskStatus('failed')).toBe(true);
    expect(isTerminalTaskStatus('cancelled')).toBe(true);
  });

  it('defaults contract input collections and omits acceptance ceremony', () => {
    const parsed = TaskContractInputSchema.parse({ objective: 'Deliver report' });
    expect(parsed).toEqual({
      objective: 'Deliver report',
      expectedOutputs: [],
      constraints: [],
      outputDestinations: [],
    });
  });

  it('defaults activation to start and allows lightweight capture', () => {
    const started = TaskCreateRequestSchema.parse({
      idempotencyKey: '70ef31fc-cb6c-4c5e-986f-85693256c74b',
      title: 'Prepare release',
      contract: { objective: 'Publish the release' },
    });
    expect(started.activation).toEqual({ mode: 'start' });

    const captured = TaskCreateRequestSchema.parse({
      idempotencyKey: '70ef31fc-cb6c-4c5e-986f-85693256c74c',
      title: 'Prepare release',
      contract: { objective: 'Publish the release' },
      activation: { mode: 'capture' },
    });
    expect(captured.activation).toEqual({ mode: 'capture' });
  });

  it('rejects legacy phase/resolution/boardRank/signoff ceremony', () => {
    expect(() => TaskSchema.parse({
      id: 'task-1',
      title: 'Legacy',
      phase: 'review',
      priority: 'normal',
      source: 'api',
      latestContractVersion: 1,
      version: 1,
      createdAt: 1,
      updatedAt: 1,
    })).toThrow();

    expect(() => TaskCommandSchema.parse({ type: 'signoff', resultId: 'r1' })).toThrow();
    expect(() => TaskCommandSchema.parse({ type: 'request_review' })).toThrow();
    expect(() => TaskCommandSchema.parse({ type: 'mark_ready' })).toThrow();
  });

  it('validates clean commands including resume and cancel', () => {
    expect(TaskCommandSchema.parse({ type: 'resume', reason: 'Continue from checkpoint' })).toEqual({
      type: 'resume',
      reason: 'Continue from checkpoint',
    });
    expect(TaskCommandSchema.parse({ type: 'cancel' })).toEqual({ type: 'cancel' });
  });

  it('validates versioned task change and deletion notifications', () => {
    expect(TaskChangedEventSchema.parse({
      taskId: 'task-1',
      version: 2,
      changedFields: ['status', 'receipts'],
      source: 'agent',
      actorId: 'main',
      occurredAt: 10,
    })).toMatchObject({ taskId: 'task-1', version: 2, source: 'agent' });
    expect(() => TaskChangedEventSchema.parse({
      taskId: 'task-1',
      version: 2,
      changedFields: ['boardRank'],
      source: 'agent',
      occurredAt: 10,
    })).toThrow();
    expect(TaskDeletedEventSchema.parse({
      taskId: 'task-1',
      projectId: 'project-1',
      deletedAt: 10,
    })).toEqual({ taskId: 'task-1', projectId: 'project-1', deletedAt: 10 });
  });
});
