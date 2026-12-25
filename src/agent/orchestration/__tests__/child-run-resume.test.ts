import { afterEach, expect, it, vi } from 'vitest';
import { Type } from '@sinclair/typebox';

const harness = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../../embedded/run-turn.js', () => ({ runXopcEmbeddedTurn: harness.run }));
vi.mock('../../embedded/session-runner.js', () => ({ evictEmbeddedSessionRunner: vi.fn() }));
vi.mock('../../../providers/index.js', () => ({ resolveModel: () => ({ id: 'test', provider: 'openai', contextWindow: 10000 }) }));
vi.mock('../../tools/factory.js', () => ({ AgentToolsFactory: class {
  createAllTools() { return ['read_file', 'write_file'].map(name => ({ name, description: name, label: name, parameters: Type.Object({}), execute: async () => ({ content: [] }) })); }
} }));

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { closeXopcDatabase } from '../../../storage/sqlite/connection.js';
import { ConfigSchema } from '../../../config/schema.js';
import { setSessionInteractionPolicy } from '../../session/interaction-policy.js';
import { getChildRun, monitorChildRun } from '../child-run-monitor.js';
import { resumeChildRun } from '../child-run-resume.js';

afterEach(() => { closeXopcDatabase(); harness.run.mockReset(); delete (globalThis as Record<symbol, unknown>)[Symbol.for('xopc.child-run-monitor')]; });

it('reconstructs a saved child with previous context and intersects the original tool grant', async () => {
  initializeTestAgentCatalog();
  const parentId = '11111111-1111-4111-8111-111111111111';
  const otherParentId = '22222222-2222-4222-8222-222222222222';
  const child = monitorChildRun({ id: 'resume-child', parentConversationId: parentId, task: 'original task', workspace: '/tmp', modelRef: 'openai/test', agentId: 'main', allowedTools: ['read_file'], maxIterations: 3, abort: () => {} });
  child.snapshot([{ role: 'user', content: 'previous child context', timestamp: 1 }]); child.finish('partial', 'unfinished');
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('xopc.child-run-monitor')];
  harness.run.mockImplementation(async params => {
    expect(params.tools.map((tool: { name: string }) => tool.name)).toEqual(['read_file']);
    expect(params.toolPolicyConversationId).toBe(parentId);
    expect(params.turnContextBlock).toContain('<turn_context>');
    expect(await params.transcriptRuntime.loadMessages()).toEqual(expect.arrayContaining([expect.objectContaining({ content: 'previous child context' })]));
    expect(params.userMessage.content).toBe('continue with the parser');
    return { ok: true, lastAssistantText: 'finished' };
  });
  await resumeChildRun(parentId, 'resume-child', 'continue with the parser', ConfigSchema.parse({}));
  await vi.waitFor(() => expect(getChildRun(parentId, 'resume-child').status).toBe('success'));
  await expect(resumeChildRun(otherParentId, 'resume-child', 'wrong owner', ConfigSchema.parse({}))).rejects.toThrow('not found');
  setSessionInteractionPolicy(parentId, { mode: 'plan', access: 'configured' });
  await expect(resumeChildRun(parentId, 'resume-child', 'mutate files', ConfigSchema.parse({}))).rejects.toThrow('Plan');
});
