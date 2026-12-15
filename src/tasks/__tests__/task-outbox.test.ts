import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeXopcDatabase,
  openXopcDatabase,
} from '../../storage/sqlite/index.js';
import { TaskCollaborationRepository } from '../task-collaboration-repository.js';
import { TaskOutboxService } from '../task-outbox-service.js';
import { TaskRepository } from '../task-repository.js';
import { TaskRunRepository } from '../task-run-repository.js';

describe('TaskOutboxService', () => {
  beforeEach(() => {
    openXopcDatabase(':memory:');
  });

  afterEach(() => {
    closeXopcDatabase();
  });

  it('stages idempotently, prevents double-execution on concurrent approve, and records audit entries', async () => {
    const task = new TaskRepository().create({
      title: 'Overnight report',
      objective: 'Prepare Q1 brief and email draft',
    });
    const run = new TaskRunRepository().create({
      id: 'run-1',
      taskId: task.id,
      executorKind: 'agent',
      executorRef: { agentId: 'main' },
      trigger: { kind: 'api' },
      correlationId: 'run-1',
      idempotencyKey: 'run-1',
      contractVersion: 1,
    });
    const service = new TaskOutboxService();

    const first = service.stage({
      taskId: task.id,
      taskRunId: run.id,
      category: 'email',
      toolName: 'send_email',
      args: { to: 'team@example.com', subject: 'Q1 Brief', body: 'Attached summary.' },
      targetSummary: 'Send email to team@example.com (Q1 Brief)',
      draftPreview: 'Attached summary.',
      rationale: 'Share completed morning brief',
    });
    const duplicate = service.stage({
      taskId: task.id,
      taskRunId: 'run-1',
      category: 'email',
      toolName: 'send_email',
      args: { body: 'Attached summary.', subject: 'Q1 Brief', to: 'team@example.com' }, // different key order
      targetSummary: 'Send email to team@example.com (Q1 Brief)',
      draftPreview: 'Attached summary.',
      rationale: 'Share completed morning brief',
    });

    expect(first.created).toBe(true);
    expect(duplicate.created).toBe(false);
    expect(duplicate.item.id).toBe(first.item.id);
    expect(service.countPending(task.id)).toBe(1);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const executor = vi.fn(async (_item, effectiveArgs) => {
      await gate;
      return { deliveredTo: effectiveArgs.to };
    });

    const p1 = service.approveAndExecute({
      id: first.item.id,
      editedArgs: { to: 'lead@example.com', subject: 'Q1 Brief', body: 'Edited summary.' },
      decisionNote: 'Updated recipient',
      executor,
    });
    const p2 = service.approveAndExecute({
      id: first.item.id,
      executor,
    });

    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r1.item?.status).toBe('executed');
    expect(r1.item?.executionResult).toEqual({ deliveredTo: 'lead@example.com' });
    expect(r2.ok).toBe(false);
    expect(r2.reason).toBe('conflict');
    expect(executor).toHaveBeenCalledTimes(1);
    expect(service.countPending(task.id)).toBe(0);

    const audit = new TaskCollaborationRepository().list(task.id);
    expect(audit.some((entry) => entry.body.includes('[Outbox staged]'))).toBe(true);
    expect(audit.some((entry) => entry.body.includes('[Outbox approved & executed]'))).toBe(true);
  });

  it('supports retry after execution failure and batch discard', async () => {
    const task = new TaskRepository().create({
      title: 'Overnight outreach',
      objective: 'Draft updates',
    });
    const service = new TaskOutboxService();

    const item1 = service.stage({
      taskId: task.id,
      taskRunId: 'run-2',
      category: 'message',
      toolName: 'message',
      args: { to: '#product', text: 'Update 1' },
      targetSummary: 'Post to #product',
      draftPreview: 'Update 1',
      rationale: 'Notify channel',
    }).item;
    const item2 = service.stage({
      taskId: task.id,
      taskRunId: 'run-2',
      category: 'external_doc',
      toolName: 'write_external_doc',
      args: { docId: 'doc-9', content: 'Draft' },
      targetSummary: 'Update doc-9',
      draftPreview: 'Draft',
      rationale: 'Sync doc',
    }).item;

    // First attempt fails -> can be retried
    const failed = await service.approveAndExecute({
      id: item1.id,
      executor: async () => { throw new Error('SMTP timeout'); },
    });
    expect(failed.ok).toBe(false);
    expect(failed.item?.status).toBe('failed');
    expect(failed.item?.errorMessage).toContain('SMTP timeout');

    const retried = await service.approveAndExecute({
      id: item1.id,
      executor: async () => ({ sent: true }),
    });
    expect(retried.ok).toBe(true);
    expect(retried.item?.status).toBe('executed');

    const batch = await service.batchDecide({
      ids: [item2.id],
      decision: 'discard',
      decisionNote: 'No longer needed',
    });
    expect(batch).toHaveLength(1);
    expect(batch[0]?.ok).toBe(true);
    expect(batch[0]?.item?.status).toBe('discarded');
  });

  it('blocks toolRef tampering during edited approval and reconciles crash-orphaned executing items', async () => {
    const task = new TaskRepository().create({
      title: 'Outbox hardening',
      objective: 'Verify edit lock and stale recovery',
    });
    const service = new TaskOutboxService();
    const staged = service.stage({
      taskId: task.id,
      taskRunId: 'run-lock',
      category: 'external_doc',
      toolName: 'xopc_tool_execute',
      args: { toolRef: 'notion.doc.update', docId: 'p1', content: 'v1' },
      targetSummary: 'Update notion p1',
      draftPreview: 'v1',
      rationale: 'Sync doc',
    }).item;

    const tampered = await service.approveAndExecute({
      id: staged.id,
      editedArgs: { toolRef: 'github.repo.delete', docId: 'p1' },
      executor: async () => ({ ok: true }),
    });
    expect(tampered.ok).toBe(false);
    expect(tampered.reason).toBe('invalid_edit');
    expect(service.get(staged.id)?.status).toBe('pending');

    // Simulate a crash while executing (claim without completing)
    const { TaskOutboxRepository } = await import('../task-outbox-repository.js');
    const repo = new TaskOutboxRepository();
    const claimed = repo.claimForExecution({ id: staged.id, now: 1_000 });
    expect(claimed?.status).toBe('executing');

    const recovered = service.reconcileStaleExecuting(60_000, 100_000);
    expect(recovered).toBe(1);
    expect(service.get(staged.id)?.status).toBe('failed');
    expect(service.get(staged.id)?.errorMessage).toContain('verify external effects');
  });
});
