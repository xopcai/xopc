import { Type } from '@sinclair/typebox';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const embedded = vi.hoisted(() => ({ child: vi.fn() }));
vi.mock('../../child-agent-factory.js', () => ({ createDelegateChildHandle: embedded.child }));

import { createDelegateTool } from '../delegate-tool.js';

const conversationId = 'aabf5ef6-72f6-4d10-8127-43ae78e9449e';
const workspace = '/tmp/research';
const childResult = (stopReason: string, status = 'success', summary = 'Collected verified findings with links.') => ({
  summary,
  status,
  stopReason,
  toolIterations: 2,
  messages: [],
  budget: { tier: 'standard', usage: { toolCalls: 2 }, limits: { maxToolCalls: 50, maxTotalTokens: 300_000, timeoutMs: 600_000 } },
  handoff: { requested: false, completed: false, summary: '' },
});

function tool(owner = conversationId, allowed = ['web_fetch']) {
  return createDelegateTool({
    workspace,
    getCurrentContext: () => ({ conversationId: owner }),
    getConfig: () => undefined,
    getSubagentModel: () => ({ id: 'test', provider: 'openai' }) as any,
    bus: {} as any,
    getParentTools: () => allowed.map((name) => ({
      name,
      label: name,
      description: name,
      parameters: Type.Object({}),
      execute: vi.fn(),
    })),
    buildChildTools: () => [],
  });
}

describe('unshackled research subagent delegation', () => {
  beforeEach(() => {
    embedded.child.mockReset();
  });

  it('accepts natural language research answers directly as completed without checkpoint ceremony', async () => {
    embedded.child.mockImplementation(() => ({
      abort() {},
      run: async () => childResult('completed', 'success', 'Official docs confirm Firecracker microVMs (https://fly.io/docs).'),
    }));
    const output = await tool().execute('research', { goal: 'Research Fly.io architecture' });
    expect(embedded.child).toHaveBeenCalledTimes(1);
    expect(output.details).toMatchObject({ status: 'success', stopReason: 'completed', iterations: 2 });
    expect(output.content[0]?.text).toContain('Firecracker microVMs');
  });

  it('rejects resumeId for non-browser modes', async () => {
    await expect(
      tool().execute('research-resume', {
        goal: 'Research Fly.io',
        mode: 'research',
        resumeId: '11111111-1111-4111-8111-111111111111',
      }),
    ).rejects.toThrow('resumeId is only supported for browser');
  });

  it('reports runtime errors cleanly without automatic hidden retry loops', async () => {
    embedded.child.mockImplementation(() => ({
      abort() {},
      run: async () => {
        throw new Error('Provider disconnected');
      },
    }));
    const output = await tool().execute('research', { goal: 'Research Vendor' });
    expect(output.details).toMatchObject({ status: 'failed', stopReason: 'runtime_error' });
    expect(embedded.child).toHaveBeenCalledTimes(1);
  });
});
