import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearCloudCellCompanionHintsForTests, ingestCloudCellCompanionHint } from '../../../gateway/cloud-cell/cloud-cell-companion-hint.js';
import { createCompanionCodingTools } from '../companion-coding-tools.js';
import type { EndpointToolRuntime } from '../../../endpoint-tools/runtime.js';
import { ExecutionJobService } from '../../../endpoint-tools/execution-jobs.js';

const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const JOB_ID = '33333333-3333-4333-8333-333333333333';

describe('companion_coding_run (Cloud Cell → Local Claude Code bridge)', () => {
  afterEach(clearCloudCellCompanionHintsForTests);

  it('persists before dispatch and returns immediately without polling or approving', async () => {
    const jobs = new ExecutionJobService();
    const runtime = {
      jobs,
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
            expect(jobs.get(String(req.arguments.jobId))?.status).toBe('created');
            return {
              content: [{ type: 'json', value: { ok: true, result: { jobId: req.arguments.jobId, driver: 'claude', status: 'running', projectId: PROJECT_ID, worktreeBranch: 'xopc/coding-33333333', startedAt: Date.now() } } }],
            };
          }
          throw new Error('Unexpected invocation');
        }),
      },
    } as unknown as EndpointToolRuntime;
    const tools = createCompanionCodingTools({ runtime, getConversationId: () => 'conv-1' });
    const run = tools.find(t => t.name === 'companion_coding_run')!;
    const reply = await run.execute('call', { project: 'xopc', prompt: 'test' });
    const id = (reply.details as { jobId: string }).jobId;
    expect(jobs.get(id)).toMatchObject({ status: 'running', workspaceId: PROJECT_ID });
    expect(runtime.invocations.invoke).toHaveBeenCalledTimes(2);
    expect(tools.map(t => t.name)).not.toContain('companion_coding_respond');
    const other = createCompanionCodingTools({ runtime, getConversationId: () => 'other' });
    await expect(other.find(t => t.name === 'companion_coding_cancel')!.execute('cancel', { jobId: id }))
      .rejects.toThrow('EXECUTION_JOB_NOT_FOUND');
  });

  it('exposes diff after reconnect and reserves delivery for the user', async () => {
    const jobs = new ExecutionJobService();
    jobs.create({ jobId: JOB_ID, conversationId: 'conv-2', kind: 'coding_agent', title: 'test',
      deviceId: 'mac-1', deviceName: 'MacBook', endpointId: 'mac-1:old', initialStatus: 'running',
      worktreeBranch: 'xopc/coding-33333333' });
    jobs.reconcileRemoteSnapshot(JOB_ID, { status: 'completed' });
    const runtime = {
      jobs,
      registry: {
        list: () => [
          {
            endpointId: 'mac-1:ep',
            principalId: 'mac-1',
            displayName: 'Mic MacBook Pro',
            kind: 'desktop',
            platform: 'darwin',
            tools: [
              { descriptor: { name: 'desktop.coding.start' }, revision: 'r1' },
              { descriptor: { name: 'desktop.coding.status' }, revision: 'r1' },
              { descriptor: { name: 'desktop.coding.control' }, revision: 'r1' },
              { descriptor: { name: 'desktop.coding.diff' }, revision: 'r1' },
              { descriptor: { name: 'desktop.coding.finalize' }, revision: 'r1' },
            ],
          },
        ],
        getTool: () => ({ revision: 'r1' }),
      },
      invocations: {
        invoke: vi.fn(async (req: { toolName: string; arguments: Record<string, unknown> }) => {
          if (req.toolName === 'desktop.coding.diff') {
            return {
              content: [{ type: 'json', value: { ok: true, result: { jobId: JOB_ID, diff: '+fixed', truncated: false, changedFiles: ['src/a.ts'] } } }],
            };
          }
          return { content: [{ type: 'json', value: { ok: false, error: 'UNEXPECTED' } }] };
        }),
      },
    } as unknown as EndpointToolRuntime;

    const tools = createCompanionCodingTools({ runtime, getConversationId: () => 'conv-2' });
    const diffTool = tools.find((t) => t.name === 'companion_coding_diff')!;
    ingestCloudCellCompanionHint(Buffer.from(JSON.stringify({ v: 1, devices: [{
      deviceId: 'cloud-device-42', principalId: 'mac-1', kind: 'desktop', displayName: 'MacBook',
    }] })).toString('base64url'), { force: true });
    const status = await tools.find(t => t.name === 'companion_coding_status')!.execute('status', { jobId: JOB_ID });
    expect(JSON.parse((status.content[0] as { text: string }).text).result.status).toBe('succeeded');
    expect(runtime.invocations.invoke).not.toHaveBeenCalled();
    const diffed = await diffTool.execute('call-diff', { jobId: JOB_ID });
    expect(JSON.parse((diffed.content[0] as { text: string }).text).result.diff).toBe('+fixed');

    expect(tools.map(t => t.name)).not.toContain('companion_coding_finalize');
  });
});
