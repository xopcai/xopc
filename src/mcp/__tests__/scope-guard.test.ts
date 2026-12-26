import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { saveAutomation } from '../../automations/storage/automation-repository.js';
import { saveAutomationRun } from '../../automations/storage/automation-run-repository.js';
import { ProjectStore } from '../../projects/project-store.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { createMcpProjectScopeAuthorizer, filterMcpOutputForProjects } from '../scope-guard.js';

const tempDirs: string[] = [];

afterEach(() => {
  closeXopcDatabase();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function initDb(): void {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-scope-guard-'));
  tempDirs.push(dir);
  openXopcDatabase({ path: join(dir, 'xopc.db') });
}

describe('MCP project scope guard (fail-closed)', () => {
  it('fails closed for workspace-wide domains and unknown capabilities when projectIds is restricted', async () => {
    initDb();
    const authorize = createMcpProjectScopeAuthorizer(
      [
        'xopc.calendar.list',
        'xopc.agents.list',
        'xopc.local_apps.list',
        'xopc.browser.read',
        'xopc.automations.metrics',
        'xopc.future.tool',
      ],
      ['proj-a'],
    );

    expect(await authorize('xopc.calendar.list', {})).toBe(false);
    expect(await authorize('xopc.agents.list', {})).toBe(false);
    expect(await authorize('xopc.local_apps.list', {})).toBe(false);
    expect(await authorize('xopc.browser.read', {})).toBe(false);
    expect(await authorize('xopc.automations.metrics', {})).toBe(false);
    expect(await authorize('xopc.future.tool', {})).toBe(false);
  });

  it('enforces project isolation on task_runs.cancel and tasks.metrics', async () => {
    initDb();
    const projects = new ProjectStore();
    const projA = projects.create({ name: 'Project A' });
    const projB = projects.create({ name: 'Project B' });
    const tasks = new TaskRepository();
    const runs = new TaskRunRepository();
    const taskA = tasks.create({ title: 'A', objective: 'Objective A', projectId: projA.id });
    const taskB = tasks.create({ title: 'B', objective: 'Objective B', projectId: projB.id });
    const runA = runs.create({
      taskId: taskA.id,
      executorKind: 'agent',
      executorRef: { kind: 'agent', agentId: 'main' },
      trigger: { kind: 'manual' },
      correlationId: 'corr-a',
      idempotencyKey: 'idem-a',
      contractVersion: 1,
      retryPolicy: { maxAttempts: 1, backoffMs: 1000 },
    });
    const runB = runs.create({
      taskId: taskB.id,
      executorKind: 'agent',
      executorRef: { kind: 'agent', agentId: 'main' },
      trigger: { kind: 'manual' },
      correlationId: 'corr-b',
      idempotencyKey: 'idem-b',
      contractVersion: 1,
      retryPolicy: { maxAttempts: 1, backoffMs: 1000 },
    });

    const authorize = createMcpProjectScopeAuthorizer(
      ['xopc.task_runs.cancel', 'xopc.tasks.metrics'],
      [projA.id],
    );

    expect(await authorize('xopc.task_runs.cancel', { id: runA.id })).toBe(true);
    expect(await authorize('xopc.task_runs.cancel', { id: runB.id })).toBe(false);
    expect(await authorize('xopc.tasks.metrics', { projectId: projA.id })).toBe(true);
    expect(await authorize('xopc.tasks.metrics', { projectId: projB.id })).toBe(false);
    expect(await authorize('xopc.tasks.metrics', {})).toBe(false);
  });

  it('enforces project isolation on automation mutations, runs, and list output filtering', async () => {
    initDb();
    const projects = new ProjectStore();
    const projA = projects.create({ name: 'Project A' });
    const projB = projects.create({ name: 'Project B' });
    const now = Date.now();
    const baseAutomation = {
      enabled: true,
      trigger: { kind: 'manual' as const },
      action: { kind: 'agent' as const, instruction: 'hi' },
      delivery: { notificationPolicy: 'none' as const, destinations: [] },
      reliability: { retryCount: 0 },
      management: { owner: 'user', editable: ['enabled' as const], runnable: true, deletable: true },
      state: { consecutiveFailures: 0 },
      createdAtMs: now,
      updatedAtMs: now,
    };
    saveAutomation({
      id: 'auto-a',
      name: 'Auto A',
      projectId: projA.id,
      ...baseAutomation,
    } as unknown as Parameters<typeof saveAutomation>[0]);
    saveAutomation({
      id: 'auto-b',
      name: 'Auto B',
      projectId: projB.id,
      ...baseAutomation,
    } as unknown as Parameters<typeof saveAutomation>[0]);
    saveAutomationRun({
      id: 'run-a',
      automationId: 'auto-a',
      automationName: 'Auto A',
      status: 'running',
      triggerSnapshot: { kind: 'manual' },
      actionSnapshot: { kind: 'agent', instruction: 'hi' },
      manual: true,
      createdAtMs: now,
    } as unknown as Parameters<typeof saveAutomationRun>[0]);
    saveAutomationRun({
      id: 'run-b',
      automationId: 'auto-b',
      automationName: 'Auto B',
      status: 'running',
      triggerSnapshot: { kind: 'manual' },
      actionSnapshot: { kind: 'agent', instruction: 'hi' },
      manual: true,
      createdAtMs: now,
    } as unknown as Parameters<typeof saveAutomationRun>[0]);

    const authorize = createMcpProjectScopeAuthorizer(
      [
        'xopc.automations.get',
        'xopc.automations.delete',
        'xopc.automations.run',
        'xopc.automations.update',
        'xopc.automations.cancel',
        'xopc.automations.list',
      ],
      [projA.id],
    );

    expect(await authorize('xopc.automations.get', { id: 'auto-a' })).toBe(true);
    expect(await authorize('xopc.automations.get', { id: 'auto-b' })).toBe(false);
    expect(await authorize('xopc.automations.delete', { id: 'auto-b' })).toBe(false);
    expect(await authorize('xopc.automations.run', { id: 'auto-b' })).toBe(false);
    expect(await authorize('xopc.automations.update', { id: 'auto-a', patch: { projectId: projB.id } })).toBe(false);
    expect(await authorize('xopc.automations.cancel', { runId: 'run-a' })).toBe(true);
    expect(await authorize('xopc.automations.cancel', { runId: 'run-b' })).toBe(false);

    const filtered = filterMcpOutputForProjects(
      'xopc.automations.list',
      {
        items: [
          { id: 'auto-a', projectId: projA.id },
          { id: 'auto-b', projectId: projB.id },
          { id: 'auto-global' },
        ],
        total: 3,
      },
      [projA.id],
    ) as { items: Array<{ id: string }>; total: number; scopeFiltered?: boolean };
    expect(filtered.items.map(item => item.id)).toEqual(['auto-a']);
    expect(filtered.total).toBe(1);
    expect(filtered.scopeFiltered).toBe(true);
  });
});
