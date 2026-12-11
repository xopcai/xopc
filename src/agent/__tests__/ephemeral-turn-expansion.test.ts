import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  runXopcEmbeddedTurn: vi.fn(async () => ({ ok: true })),
  queueEmbeddedSteer: vi.fn(async () => true),
}));

vi.mock('../embedded/run-turn.js', () => ({
  runXopcEmbeddedTurn: mocks.runXopcEmbeddedTurn,
}));

vi.mock('../embedded/runs.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../embedded/runs.js')>();
  return {
    ...actual,
    queueEmbeddedSteer: mocks.queueEmbeddedSteer,
  };
});

vi.mock('../../providers/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/index.js')>();
  return {
    ...actual,
    resolveModel: vi.fn((ref: string) => {
      const [provider = 'openai', id = 'test'] = ref.split('/');
      return { provider, id, api: 'openai-responses', input: ['text'] };
    }),
  };
});

import { AgentService } from '../service.js';

describe('AgentService ephemeral turn skill and @file expansion', () => {
  it('expands /skill and @file references in runEphemeralTurn using the side-chat agent and parent workspace', async () => {
    mocks.runXopcEmbeddedTurn.mockClear();
    const workspaceDir = await mkdtemp(`${tmpdir()}/xopc-ephemeral-expand-`);
    await writeFile(`${workspaceDir}/guide.md`, 'hello from guide', 'utf8');
    try {
      const expandSkillTextForSession = vi.fn(
        (_conversationId: string, text: string, _agentId?: string) =>
          text.replace('/skill:review', '## Skill: review\nReview carefully.\n\n**Arguments**:'),
      );
      const fakeService = {
        agentManager: {
          createEphemeralAgentContext: vi.fn(() => ({
            agent: { state: { tools: [], systemPrompt: '', thinkingLevel: 'medium' } },
            agentId: 'coder',
            workspaceDir,
            turnPolicy: undefined,
          })),
          expandSkillTextForSession,
          getResolvedWorkspaceForSession: vi.fn(() => workspaceDir),
          isProjectWorkspaceTrusted: vi.fn(() => true),
          getSecretRefConsumer: vi.fn(() => undefined),
        },
        prepareInboundAttachments: vi.fn(async () => undefined),
        effectiveAppConfig: vi.fn(() => undefined),
      };

      const result = await AgentService.prototype.runEphemeralTurn.call(fakeService as unknown as AgentService, {
        executionConversationId: 'side-exec-1',
        parentConversationId: 'parent-conv-1',
        agentId: 'coder',
        runId: 'run-1',
        content: '/skill:review @file:guide.md check this',
        modelRef: 'openai/test',
        transcriptRuntime: {} as never,
      });

      expect(result).toEqual({ ok: true });
      expect(expandSkillTextForSession).toHaveBeenCalledWith(
        'parent-conv-1',
        '/skill:review @file:guide.md check this',
        'coder',
      );
      const turnArgs = mocks.runXopcEmbeddedTurn.mock.calls[0]![0] as {
        userMessage: { content: string };
      };
      expect(turnArgs.userMessage.content).toContain('<file path="guide.md">\nhello from guide\n</file>');
      expect(turnArgs.userMessage.content).toContain('## Skill: review');
      expect(turnArgs.userMessage.content).toContain('@file:guide.md check this');
    } finally {
      await rm(workspaceDir, { recursive: true, force: true });
    }
  });

  it('expands /skill and @file references in steerEphemeralTurn without attachments', async () => {
    mocks.queueEmbeddedSteer.mockClear();
    const workspaceDir = await mkdtemp(`${tmpdir()}/xopc-ephemeral-steer-expand-`);
    await writeFile(`${workspaceDir}/spec.txt`, 'spec body', 'utf8');
    try {
      const expandSkillTextForSession = vi.fn(
        (_conversationId: string, text: string, _agentId?: string) =>
          text.replace('/skill:fix', '## Skill: fix\nFix bugs.\n\n**Arguments**:'),
      );
      const fakeService = {
        agentManager: {
          expandSkillTextForSession,
          getResolvedWorkspaceForSession: vi.fn(() => workspaceDir),
        },
        prepareInboundAttachments: vi.fn(async () => undefined),
        effectiveAppConfig: vi.fn(() => undefined),
      };

      const accepted = await AgentService.prototype.steerEphemeralTurn.call(fakeService as unknown as AgentService, {
        executionConversationId: 'side-exec-1',
        parentConversationId: 'parent-conv-1',
        agentId: 'coder',
        runId: 'run-1',
        content: '/skill:fix @file:spec.txt please',
        modelRef: 'openai/test',
        clientMessageId: 'cm-1',
      });

      expect(accepted).toBe(true);
      expect(expandSkillTextForSession).toHaveBeenCalledWith(
        'parent-conv-1',
        '/skill:fix @file:spec.txt please',
        'coder',
      );
      const [convId, steerText, runId, opts] = mocks.queueEmbeddedSteer.mock.calls[0] as [
        string,
        string,
        string,
        { transcriptMessage?: { content: string; metadata?: Record<string, unknown> } },
      ];
      expect(convId).toBe('side-exec-1');
      expect(runId).toBe('run-1');
      expect(steerText).toContain('<file path="spec.txt">\nspec body\n</file>');
      expect(steerText).toContain('## Skill: fix');
      expect(opts.transcriptMessage?.metadata).toEqual({ steered: true, clientMessageId: 'cm-1' });
    } finally {
      await rm(workspaceDir, { recursive: true, force: true });
    }
  });
});
