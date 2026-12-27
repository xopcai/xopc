import { describe, expect, it, vi } from 'vitest';

import { createCompanionCodingTools } from '../companion-coding-tools.js';
import type { EndpointToolRuntime } from '../../../endpoint-tools/runtime.js';
import { runWithEmbeddedExecutionSession } from '../../embedded/execution-context.js';

const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const JOB_ID = '33333333-3333-4333-8333-333333333333';

describe('companion_coding_run (Cloud Cell → Local Claude Code bridge)', () => {
  it('streams progress updates, bridges permission to mobile clarification, and returns summary', async () => {
    let pollStep = 0;
    let approvedRequestId: string | undefined;

    const runtime = {
      registry: {
        list: () => [
          {
            endpointId: 'mac-1:ep',
            principalId: 'mac-1',
            displayName: 'Mic MacBook Pro',
            kind: 'desktop',
            platform: 'darwin',
            tools: [
              { descriptor: { name: 'desktop.project.list_mounts' }, revision: 'r1' },
              { descriptor: { name: 'desktop.coding.start' }, revision: 'r1' },
              { descriptor: { name: 'desktop.coding.status' }, revision: 'r1' },
              { descriptor: { name: 'desktop.coding.control' }, revision: 'r1' },
            ],
          },
        ],
        getTool: () => ({ revision: 'r1' }),
      },
      invocations: {
        invoke: vi.fn(async (req: { toolName: string; arguments: Record<string, unknown> }) => {
          if (req.toolName === 'desktop.project.list_mounts') {
            return {
              content: [{ type: 'json', value: { ok: true, result: { projects: [{ id: PROJECT_ID, label: 'xopc', tier: 'dev_exec', allowCodingAgent: true }] } } }],
            };
          }
          if (req.toolName === 'desktop.coding.start') {
            return {
              content: [{ type: 'json', value: { ok: true, result: { jobId: JOB_ID, driver: 'claude', status: 'running', projectId: PROJECT_ID, worktreeBranch: 'xopc/coding-33333333', startedAt: Date.now() } } }],
            };
          }
          if (req.toolName === 'desktop.coding.control') {
            approvedRequestId = String(req.arguments.requestId ?? '');
            return { content: [{ type: 'json', value: { ok: true, result: { jobId: JOB_ID, status: 'running', applied: true } } }] };
          }
          if (req.toolName === 'desktop.coding.status') {
            pollStep += 1;
            if (pollStep === 1) {
              return {
                content: [{
                  type: 'json',
                  value: {
                    ok: true,
                    result: {
                      jobId: JOB_ID,
                      driver: 'claude',
                      status: 'waiting_permission',
                      nextSeq: 2,
                      events: [{ seq: 1, ts: Date.now(), kind: 'permission_request', text: 'Bash: pnpm test', toolName: 'Bash' }],
                      pendingPermission: { requestId: 'perm-1', toolName: 'Bash', summary: 'Bash: pnpm test' },
                    },
                  },
                }],
              };
            }
            return {
              content: [{
                type: 'json',
                value: {
                  ok: true,
                  result: {
                    jobId: JOB_ID,
                    driver: 'claude',
                    status: 'completed',
                    nextSeq: 3,
                    events: [{ seq: 2, ts: Date.now(), kind: 'text', text: 'Done refactoring.' }],
                    externalSessionId: 'claude-sess-99',
                    worktreeBranch: 'xopc/coding-33333333',
                    summary: 'Done refactoring.',
                    gitDiffStat: ' 2 files changed, 15 insertions(+)',
                    changedFiles: ['src/a.ts', 'src/b.ts'],
                  },
                },
              }],
            };
          }
          return { content: [{ type: 'json', value: { ok: false, error: 'UNEXPECTED' } }] };
        }),
      },
    } as unknown as EndpointToolRuntime;

    const updates: string[] = [];
    const requestClarification = vi.fn(async () => ({ status: 'answered' as const, answer: 'approve' }));
    const tools = createCompanionCodingTools({
      runtime,
      getConversationId: () => 'conv-1',
      requestClarification,
      pollIntervalMs: 5,
    });
    const runTool = tools.find((t) => t.name === 'companion_coding_run')!;

    const result = await runWithEmbeddedExecutionSession('conv-1', () =>
      runTool.execute(
        'call-coding-1',
        { project: 'xopc', prompt: 'Refactor router' },
        undefined,
        (u) => updates.push((u.content[0] as { text: string }).text),
      ),
    'run-1');

    expect(requestClarification).toHaveBeenCalledTimes(1);
    expect(approvedRequestId).toBe('perm-1');
    expect(updates.length).toBeGreaterThanOrEqual(2);
    expect(updates[0]).toContain('Mic MacBook Pro · xopc · claude');
    const parsed = JSON.parse((result.content[0] as { text: string }).text);
    expect(parsed.ok).toBe(true);
    expect(parsed.externalSessionId).toBe('claude-sess-99');
    expect(parsed.changedFiles).toEqual(['src/a.ts', 'src/b.ts']);
  });
});
