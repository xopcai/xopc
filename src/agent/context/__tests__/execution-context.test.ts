import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';

import { getMemoryFileStore, resetMemoryFileStoreForTest } from '../../../memory-store/index.js';
import {
  closeXopcDatabase,
  createCollaborationRule,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { createPriorityWindow, createUserGoal } from '../../../user-model/index.js';
import { ConfigSchema } from '../../../config/schema.js';
import {
  getExecutionContextAudit,
  recordExecutionContext,
  recordExecutionContextFeedback,
} from '../audit.js';
import {
  buildExecutionContext,
  evaluateToolGate,
  fitExecutionContextToChars,
  renderExecutionContext,
} from '../execution-context.js';
import { ExecutionContextCoordinator } from '../coordinator.js';

const request = {
  query: 'prepare the release response',
  agentId: 'main',
  workspaceId: '/workspace',
  projectId: 'project-1',
  conversationId: 'session-1',
  asOf: 1_000,
};

describe('execution context', () => {
  beforeEach(() => {
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: ':memory:' });
    seedTestAgentCatalog();
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
  });

  it('loads scoped rules, goals, and active priority windows', () => {
    createCollaborationRule({
      category: 'communication',
      priority: 1,
      scope: { type: 'global' },
      conditions: { enforcementLevel: 'prompt' },
      statement: 'Use concise responses.',
    });
    const goal = createUserGoal({
      title: 'Ship release',
      desiredOutcome: 'Release goes live cleanly.',
      scope: { type: 'project', id: 'project-1' },
      status: 'active',
      now: 200,
    });
    createUserGoal({
      title: 'Other project goal',
      desiredOutcome: 'Hidden from project-1.',
      scope: { type: 'project', id: 'other' },
      status: 'active',
      now: 200,
    });
    createPriorityWindow({
      targetType: 'goal',
      targetId: goal.id,
      rank: 'primary',
      urgency: 0.9,
      scope: { type: 'global' },
      validFrom: 100,
      validTo: 2_000,
      now: 200,
    });

    const context = buildExecutionContext(request);
    expect(context.rules.map((r) => r.statement)).toEqual(['Use concise responses.']);
    expect(context.goals.map((g) => g.title)).toEqual(['Ship release']);
    expect(context.priorities).toHaveLength(1);
    const rendered = renderExecutionContext(context);
    expect(rendered).toContain('Collaboration rules:');
    expect(rendered).toContain('Confirmed goals:');
    expect(rendered).toContain('Current priorities:');
  });

  it('labels proposed goals as assumptions instead of active goals', () => {
    createUserGoal({
      title: 'Possible launch', desiredOutcome: 'Launch next month', scope: { type: 'global' },
      status: 'proposed', authority: 'system_inferred', confidence: 0.8, createdBy: 'runtime', now: 200,
    });

    const rendered = renderExecutionContext(buildExecutionContext(request));
    expect(rendered).toContain('Possible goals (not yet confirmed)');
    expect(rendered).not.toContain('Confirmed goals');
  });

  it('fits whole context items inside a closed user-context fence', () => {
    createUserGoal({
      title: 'Ship release',
      desiredOutcome: 'Release goes live cleanly.',
      scope: { type: 'global' },
      status: 'active',
      now: 200,
    });
    const fitted = fitExecutionContextToChars(buildExecutionContext(request), 1_000);

    expect(fitted.rendered).toMatch(/^<user-context>/);
    expect(fitted.rendered).toMatch(/<\/user-context>$/);
    expect(fitted.rendered.length).toBeLessThanOrEqual(1_000);
  });

  it('returns recalled memory as dynamic system context without rewriting the user message', async ({ onTestFinished }) => {
    const stateDir = mkdtempSync(join(tmpdir(), 'xopc-context-memory-'));
    vi.stubEnv('XOPC_STATE_DIR', stateDir);
    onTestFinished(() => {
      resetMemoryFileStoreForTest();
      vi.unstubAllEnvs();
      rmSync(stateDir, { recursive: true, force: true });
    });
    const store = getMemoryFileStore();
    await store.patchDoc('profile', { action: 'set_summary', content: 'Prefers concise responses.' }, { actor: 'user' });
    const conversationId = '00000000-0000-4000-8000-000000000001';
    createConversation({ agentId: 'main' }, '/workspace', conversationId);
    const message = {
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'Prepare the release' }],
      timestamp: 1_000,
    };
    await store.patchTarget('topic:release', {
      action: 'add',
      section: '核心要点',
      content: 'Release requires a green deployment.',
    }, { actor: 'user' });
    const coordinator = new ExecutionContextCoordinator({
      getConfig: () => ConfigSchema.parse({
        userContext: { knowledgeMemory: { contentSources: ['memory', 'connector'] } },
      }),
      getAccessForSession: () => ({
        userModel: true,
        knowledge: true,
        knowledgePolicy: {
          scopes: ['global', 'agent', 'workspace', 'project', 'session'],
          contentSources: ['memory', 'connector'],
        },
      }),
      getWorkspaceIdForSession: () => '/workspace',
      getProjectIdForSession: () => 'project-1',
    });

    const plan = await coordinator.prepare(message, conversationId, 'turn-local');

    expect(plan.dynamicSystemContext).toContain('Release requires a green deployment.');
    expect(plan.dynamicSystemContext).toContain('<recalled_memory>');
    expect(plan.stableSystemContext).toContain('<user_memory_profile>');
    expect(getExecutionContextAudit('turn-local')).toMatchObject({
      metrics: { knowledge: 1, includedKnowledge: 1 },
    });
  });

  it('round-robins context categories so rules cannot starve goals', () => {
    createUserGoal({
      title: 'Green release',
      desiredOutcome: 'Release requires green deployment.',
      scope: { type: 'project', id: 'project-1' },
      status: 'active',
      now: 200,
    });
    const context = buildExecutionContext({ ...request, query: 'release green deployment' });
    context.rules = Array.from({ length: 20 }, (_, index) => ({
      id: `rule-${index}`,
      statement: `Rule ${index}: ${'be precise '.repeat(8)}`,
      priority: index,
      enforcementLevel: 'prompt' as const,
      conditions: {},
    }));

    const fitted = fitExecutionContextToChars(context, 700);

    expect(fitted.context.rules.length).toBeGreaterThan(0);
    expect(fitted.context.goals).toHaveLength(1);
    expect(fitted.rendered.length).toBeLessThanOrEqual(700);
  });

  it('enforces explicit tool-gate rules structurally', () => {
    createCollaborationRule({
      category: 'boundary',
      priority: 0,
      scope: { type: 'global' },
      conditions: { enforcementLevel: 'tool_gate', operationTypes: ['external_send'], effect: 'deny' },
      statement: 'Do not send external messages without approval.',
    });
    const context = buildExecutionContext(request);
    expect(evaluateToolGate(context, 'external_send')).toMatchObject({ allowed: false });
    expect(evaluateToolGate(context, 'read_file')).toEqual({ allowed: true });
  });

  it('records selected context and accepts outcome feedback for the turn', () => {
    const goal = createUserGoal({
      title: 'Audit goal',
      desiredOutcome: 'Track context usage cleanly.',
      scope: { type: 'global' },
      status: 'active',
      now: 200,
    });
    const context = buildExecutionContext(request);
    recordExecutionContext(context, {
      turnId: 'turn-1',
      conversationId: request.conversationId,
      budget: { maxAssertions: 20, maxKnowledge: 12, maxChars: 8_000 },
      renderedChars: renderExecutionContext(context).length,
    });

    expect(getExecutionContextAudit('turn-1')).toMatchObject({
      turnId: 'turn-1',
      conversationId: request.conversationId,
      items: [expect.objectContaining({ objectType: 'goal', objectId: goal.id })],
    });
    expect(recordExecutionContextFeedback({
      turnId: 'turn-1', rating: 'helpful', reason: 'Changed the response structure.',
    })).toBe(true);
    expect(recordExecutionContextFeedback({ turnId: 'missing', rating: 'irrelevant' })).toBe(false);
  });

  it('marks candidates omitted by the character budget in the audit', () => {
    const goal = createUserGoal({
      title: 'Budgeted goal',
      desiredOutcome: 'Omitted when budget is 1 char.',
      scope: { type: 'global' },
      status: 'active',
      now: 200,
    });
    const context = buildExecutionContext(request);
    const fitted = fitExecutionContextToChars(context, 1);
    recordExecutionContext(context, {
      turnId: 'budgeted-turn',
      conversationId: request.conversationId,
      budget: { maxAssertions: 20, maxKnowledge: 12, maxChars: 1 },
      renderedChars: fitted.rendered.length,
      includedContext: fitted.context,
    });

    expect(getExecutionContextAudit('budgeted-turn')?.items)
      .toContainEqual(expect.objectContaining({ objectId: goal.id, included: false }));
  });
});
