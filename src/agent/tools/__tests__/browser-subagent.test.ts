import { afterEach, describe, expect, it, vi } from 'vitest';

import { ModelIntentSchema } from '../../../agent-config/schema.js';
import { browserSubagentRegistry } from '../../../browser/subagent-registry.js';
import { buildSubagentContextSection } from '../../prompt/subagent-context.js';
import { createDelegateTool, delegateToolNames } from '../delegate-tool.js';
import { delegationCapabilities, resolveDelegationTools } from '../delegation-policy.js';

const mockCreateDelegateChildHandle = vi.fn();

vi.mock('../../child-agent-factory.js', () => ({
  createDelegateChildHandle: (...args: unknown[]) => mockCreateDelegateChildHandle(...args),
}));

describe('browser subagent isolation and model intent', () => {
  afterEach(() => {
    mockCreateDelegateChildHandle.mockReset();
  });

  it('restricts browser mode strictly to browser with zero shell or workspace access', () => {
    expect([...delegationCapabilities('browser')]).toEqual(['browser']);
    expect([...delegationCapabilities('browser', ['browser', 'command', 'local_read', 'local_write'])]).toEqual(['browser']);

    const parentTools = [
      'browser',
      'exec_command',
      'read_file',
      'write_file',
      'apply_patch',
      'grep',
      'web_fetch',
      'send_message',
    ];
    const resolved = resolveDelegationTools(parentTools, 'browser');
    expect(resolved.granted).toEqual(['browser']);

    const explicit = resolveDelegationTools(parentTools, 'browser', ['browser', 'exec_command', 'read_file']);
    expect(explicit.granted).toEqual(['browser']);
    expect(explicit.rejected).toEqual([
      { tool: 'exec_command', reason: 'Capability command is outside this delegation' },
      { tool: 'read_file', reason: 'Capability local_read is outside this delegation' },
    ]);

    expect(delegateToolNames('browser')).toEqual(['browser', 'browser_request_input', 'browser_takeover']);
  });

  it('includes browser isolation and anti-prompt-injection rules in browser subagent prompt', () => {
    const section = buildSubagentContextSection({
      goal: 'Check the pricing page',
      mode: 'browser',
    });
    expect(section).toContain('Browser Isolation & Security Rules');
    expect(section).toContain('untrusted data');
    expect(section).toContain('browser_request_input');
    expect(section).toContain('browser_takeover');
  });

  it('registers browser as a supported model intent', () => {
    expect(ModelIntentSchema.safeParse('browser').success).toBe(true);
  });

  it('resumes an idle browser subagent session via resumeId without requiring a research checkpoint', async () => {
    const parentConversationId = 'conv-browser-resume-test';
    const capturedOpts: Array<Record<string, unknown>> = [];
    mockCreateDelegateChildHandle.mockImplementation((opts: Record<string, unknown>) => {
      capturedOpts.push(opts);
      return {
        abort: vi.fn(),
        run: async () => ({
          summary: capturedOpts.length === 1 ? 'Paused for user login.' : 'Confirmed dashboard balance.',
          toolIterations: 2,
          messages: [],
          status: 'success',
          stopReason: 'completed',
          budget: { tier: 'deep', usage: { toolCalls: 2, totalTokens: 500 }, limits: { maxToolCalls: 30 } },
          handoff: { requested: false, completed: false, summary: '' },
          ...(capturedOpts.length === 1
            ? {
                browserAssistance: {
                  waitId: 'wait-1',
                  reason: 'Please complete login',
                  browserSessionId: 'bsess-1',
                  url: 'https://portal.example/login',
                },
              }
            : {}),
        }),
      };
    });

    const fakeBrowserTool = {
      name: 'browser',
      label: 'Browser Use',
      description: 'browser',
      parameters: {},
      execute: vi.fn(),
    } as any;

    const tool = createDelegateTool({
      getParentTools: () => [fakeBrowserTool],
      workspace: '/tmp',
      getSubagentModel: () => ({ id: 'test-model', provider: 'test' } as any),
      bus: {} as any,
      getConfig: () => undefined,
      getCurrentContext: () => ({ conversationId: parentConversationId }),
      buildChildTools: () => [fakeBrowserTool],
    });

    const first = await tool.execute('call-1', {
      mode: 'browser',
      browserTarget: 'chrome',
      goal: 'Open portal.example and sign in',
    });
    const firstDetails = first.details as { resumeId?: string };
    expect(firstDetails.resumeId).toBeTruthy();

    const second = await tool.execute('call-2', {
      mode: 'browser',
      resumeId: firstDetails.resumeId,
      goal: 'I finished logging in, now read my billing balance',
    });

    expect((second.details as { status?: string; resumeId?: string }).status).toBe('success');
    expect((second.details as { resumeId?: string }).resumeId).toBe(firstDetails.resumeId);
    expect(capturedOpts).toHaveLength(2);
    expect(capturedOpts[1]?.conversationId).toBe(capturedOpts[0]?.conversationId);
    expect(capturedOpts[1]?.transcriptRuntime).toBe(capturedOpts[0]?.transcriptRuntime);
    expect(String(capturedOpts[1]?.context ?? '')).toContain('Resuming existing browser subagent session');
    expect(String(capturedOpts[1]?.context ?? '')).toContain('bsess-1');

    expect(browserSubagentRegistry.get(firstDetails.resumeId!, parentConversationId)?.browserTarget).toBe('chrome');
    await expect(tool.execute('conflict', {
      mode: 'browser', browserTarget: 'builtin', resumeId: firstDetails.resumeId, goal: 'Continue',
    })).rejects.toThrow('Cannot switch browsers');
    browserSubagentRegistry.delete(firstDetails.resumeId!);
  });
});
