import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  closeXopcDatabase,
  openXopcDatabase,
} from '../../storage/sqlite/index.js';
import { createTaskOutboxGuard } from '../task-outbox-guard.js';
import { TaskOutboxService } from '../task-outbox-service.js';
import { TaskRepository } from '../task-repository.js';
import { TaskRunRepository } from '../task-run-repository.js';

function toolCall(name: string, args: Record<string, unknown>) {
  return {
    toolCall: { id: `call-${name}`, name, arguments: args },
    args,
    assistantMessage: {} as never,
    context: {} as never,
  };
}

describe('TaskOutboxGuard', () => {
  beforeEach(() => {
    openXopcDatabase(':memory:');
  });

  afterEach(() => {
    closeXopcDatabase();
  });

  it('allows read-only tools and in-scope local writes, stages external writes with synthetic receipt, and blocks forbidden actions', async () => {
    const task = new TaskRepository().create({
      title: 'Overnight research brief',
      objective: 'Analyze reports and draft email',
    });
    const run = new TaskRunRepository().create({
      id: 'run-guard-1',
      taskId: task.id,
      executorKind: 'agent',
      executorRef: { agentId: 'main' },
      trigger: { kind: 'api' },
      correlationId: 'run-guard-1',
      idempotencyKey: 'run-guard-1',
      contractVersion: 1,
    });
    const outbox = new TaskOutboxService();
    const guard = createTaskOutboxGuard({
      taskId: task.id,
      taskRunId: run.id,
      workspaceRoot: '/workspace',
      outboxService: outbox,
      policy: {
        executionMode: 'overnight',
        riskTier: 'medium',
        forbidden: ['git_push', 'delete_files', 'payment'],
        scope: {
          writablePaths: ['/workspace/reports'],
          outboxPolicy: 'stage_all_external',
        },
      },
    });

    // Read-only passes through untouched
    expect(await guard.beforeToolCall(toolCall('web_search', { query: 'Q1 benchmark' }))).toBeUndefined();
    expect(await guard.beforeToolCall(toolCall('read_file', { path: '/workspace/data.csv' }))).toBeUndefined();

    // In-scope local write passes through; out-of-scope write is blocked
    expect(await guard.beforeToolCall(toolCall('write_file', { path: '/workspace/reports/q1.md', content: '# Q1' }))).toBeUndefined();
    const outOfScope = await guard.beforeToolCall(toolCall('write_file', { path: '/workspace/src/index.ts', content: 'x' }));
    expect(outOfScope?.block).toBe(true);
    expect(outOfScope?.reason).toContain('writablePaths');

    // Forbidden action is hard-blocked without staging into Outbox
    const gitPush = await guard.beforeToolCall(toolCall('exec_command', { command: 'git push origin main' }));
    expect(gitPush?.block).toBe(true);
    expect(gitPush?.reason).toContain('git_push');
    expect(outbox.countPending(task.id)).toBe(0);

    // Outbound email / message / external doc are staged into Outbox with synthetic non-terminating result
    const emailDecision = await guard.beforeToolCall(toolCall('send_email', {
      to: 'team@example.com',
      subject: 'Q1 Brief Ready',
      body: 'Summary attached.',
    }));
    expect(emailDecision?.block).toBe(true);
    expect(emailDecision?.terminate).toBeUndefined();
    const payload = JSON.parse(emailDecision!.reason!) as { staged: boolean; outboxId: string; status: string };
    expect(payload.staged).toBe(true);
    expect(payload.status).toBe('pending_morning_approval');
    expect(outbox.countPending(task.id)).toBe(1);

    const msgDecision = await guard.beforeToolCall(toolCall('message', { to: '#product', text: 'Done!' }));
    expect(JSON.parse(msgDecision!.reason!).category).toBe('message');

    const docDecision = await guard.beforeToolCall(toolCall('xopc_tool_execute', {
      toolRef: 'notion.doc.update',
      docId: 'page-1',
      content: 'Updated summary',
    }));
    expect(JSON.parse(docDecision!.reason!).category).toBe('external_doc');
    const script = await guard.beforeToolCall(toolCall('browser', { code: 'await page.getByText("Submit").click();' }));
    expect(JSON.parse(script!.reason!).category).toBe('browser_action');
    expect(outbox.countPending(task.id)).toBe(4);

    // Guard never terminates the turn so the agent keeps completing remaining read-only & draft work
    expect(guard.shouldStopAfterTurn({} as never)).toBe(false);
  });

  it('enforces apply_patch paths, trailing slashes, fail-closed missing paths, plain rm, curl POST, and secret redaction', async () => {
    const task = new TaskRepository().create({
      title: 'Security hardening check',
      objective: 'Verify outbox guard edge cases',
    });
    const run = new TaskRunRepository().create({
      id: 'run-guard-2',
      taskId: task.id,
      executorKind: 'agent',
      executorRef: { agentId: 'main' },
      trigger: { kind: 'api' },
      correlationId: 'run-guard-2',
      idempotencyKey: 'run-guard-2',
      contractVersion: 1,
    });
    const outbox = new TaskOutboxService();
    const guard = createTaskOutboxGuard({
      taskId: task.id,
      taskRunId: run.id,
      workspaceRoot: '/workspace',
      outboxService: outbox,
      policy: {
        executionMode: 'overnight',
        forbidden: ['delete_files'],
        scope: {
          writablePaths: ['/workspace/reports/'], // trailing slash
          outboxPolicy: 'stage_all_external',
        },
      },
    });

    // Trailing slash in writablePaths still matches nested files
    expect(await guard.beforeToolCall(toolCall('write_file', {
      path: '/workspace/reports/brief.md',
      content: 'ok',
    }))).toBeUndefined();

    // Missing path fails closed
    const missingPath = await guard.beforeToolCall(toolCall('write_file', { content: 'no path' }));
    expect(missingPath?.block).toBe(true);

    // apply_patch Delete File blocked by delete_files
    const patchDelete = await guard.beforeToolCall(toolCall('apply_patch', {
      patch: '*** Begin Patch\n*** Delete File: /workspace/reports/old.md\n*** End Patch',
    }));
    expect(patchDelete?.block).toBe(true);
    expect(patchDelete?.reason).toContain('delete_files');

    // apply_patch outside writablePaths blocked
    const patchOutside = await guard.beforeToolCall(toolCall('apply_patch', {
      patch: '*** Begin Patch\n*** Update File: /workspace/src/secret.ts\n@@\n-a\n+b\n*** End Patch',
    }));
    expect(patchOutside?.block).toBe(true);
    expect(patchOutside?.reason).toContain('writablePaths');

    // Plain rm blocked by delete_files
    const plainRm = await guard.beforeToolCall(toolCall('exec_command', { command: 'rm notes.txt' }));
    expect(plainRm?.block).toBe(true);
    expect(plainRm?.reason).toContain('delete_files');

    // Mutating curl staged into Outbox
    const curlPost = await guard.beforeToolCall(toolCall('exec_command', {
      command: 'curl -X POST https://api.example.com/hook -d "{\\"ok\\":true}"',
    }));
    expect(JSON.parse(curlPost!.reason!).staged).toBe(true);

    // Sensitive keys redacted in fallback draftPreview
    const withSecret = await guard.beforeToolCall(toolCall('xopc_tool_execute', {
      toolRef: 'notion.doc.create',
      docId: 'p1',
      apiKey: 'sk-super-secret-value',
    }));
    const stagedId = JSON.parse(withSecret!.reason!).outboxId as string;
    const saved = outbox.get(stagedId);
    expect(saved?.draftPreview).toContain('[REDACTED]');
    expect(saved?.draftPreview).not.toContain('sk-super-secret-value');
  });
});
