import { describe, expect, it } from 'vitest';
import { Value } from '@sinclair/typebox/value';

import { createExecCommandTool } from '../exec-command.js';

function jsonBody(result: Awaited<ReturnType<ReturnType<typeof createExecCommandTool>['execute']>>): any {
  return JSON.parse((result.content[0] as { text: string }).text);
}

describe('exec_command background job management actions', () => {
  it('exposes an object-rooted schema supporting run and background job actions', () => {
    const tool = createExecCommandTool(process.cwd(), { getConversationId: () => 'session-a' });

    expect(tool.parameters).toMatchObject({ type: 'object' });
    expect(Value.Check(tool.parameters, { cmd: 'echo ok' })).toBe(true);
    expect(Value.Check(tool.parameters, { action: 'run', cmd: 'echo ok', yieldTimeMs: 0 })).toBe(true);
    expect(Value.Check(tool.parameters, { action: 'status', jobId: 'job-1' })).toBe(true);
    expect(Value.Check(tool.parameters, { action: 'list' })).toBe(true);
    expect(Value.Check(tool.parameters, { action: 'cancel', jobId: 'job-1' })).toBe(true);
  });

  it('starts a background job with yieldTimeMs=0 and exposes its terminal output via status', async () => {
    const tool = createExecCommandTool(process.cwd(), { getConversationId: () => 'session-a' });
    await tool.execute('list', { action: 'list' });
    const startedAt = Date.now();
    const started = await tool.execute('start', {
      cmd: `node -e "setTimeout(() => console.log('managed-ok'), 50)"`,
      timeoutMs: 5_000,
      yieldTimeMs: 0,
    });

    expect(started.details?.status).toBe('running');
    expect(started.details?.id).toBeTruthy();
    expect(Date.now() - startedAt).toBeLessThan(1_000);

    const jobId = started.details!.id!;
    let current = { status: started.details!.status as string, exitCode: null as number | null, stdout: '' };
    const deadline = Date.now() + 3_000;
    while (current.status === 'running' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      current = jsonBody(await tool.execute('status', { action: 'status', jobId }));
    }
    expect(current).toMatchObject({ status: 'success', exitCode: 0 });
    expect(current.stdout).toContain('managed-ok');
  });

  it('scopes job visibility by session and cancels a running process', async () => {
    const owner = createExecCommandTool(process.cwd(), { getConversationId: () => 'session-owner' });
    const outsider = createExecCommandTool(process.cwd(), { getConversationId: () => 'session-other' });
    const started = await owner.execute('start', {
      cmd: `node -e "setTimeout(() => {}, 10000)"`,
      timeoutMs: 20_000,
      yieldTimeMs: 0,
    });
    const jobId = started.details!.id!;

    expect(jsonBody(await outsider.execute('status', { action: 'status', jobId })))
      .toMatchObject({ status: 'failed', error: 'Managed job not found' });
    expect(jsonBody(await owner.execute('cancel', { action: 'cancel', jobId })))
      .toMatchObject({ status: 'cancelled' });
  });
});
