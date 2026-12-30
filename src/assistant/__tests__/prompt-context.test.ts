import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { ConfigSchema } from '../../config/schema.js';
import { parseMemoryDocument, upsertDocIndex } from '../../memory-store/index.js';
import { ProjectStore } from '../../projects/project-store.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest, setSessionConfig } from '../../storage/sqlite/index.js';
import { applyUserProfilePatch } from '../../user-model/profile.js';
import { assistantAgentId } from '../repository.js';
import { AssistantPromptContext, packAssistantSnapshot } from '../prompt-context.js';

vi.mock('../../providers/index.js', () => ({ resolveModel: () => ({ provider: 'test' }), isProviderConfiguredSync: () => true }));

let catalog: AgentCatalogRepository;
let conversationId: string;
const config = ConfigSchema.parse({});

beforeEach(() => {
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase({ path: ':memory:' });
  catalog = new AgentCatalogRepository();
  catalog.ensureInitialized();
  catalog.create({ id: assistantAgentId('local-owner'), profile: { name: 'Personal AI' } }, { ready: true });
  conversationId = createConversation({ agentId: assistantAgentId('local-owner'), customData: { assistant: true },
    routing: { agentId: assistantAgentId('local-owner'), source: 'webchat', accountId: 'default', peerKind: 'direct', peerId: 'owner' } }).key;
});
afterEach(() => { closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); });

describe('personal prompt snapshot', () => {
  it('includes a compact specialist snapshot, omits empty sections, and leaves connected apps to turn_context', () => {
    catalog.create({ id: 'researcher', toolAllowlist: ['web_search'], profile: { name: 'Researcher', description: 'Deep multi-source synthesis' } }, { ready: true });
    catalog.create({ id: 'general', profile: { name: 'Smart Assistant', description: 'General assistant' } }, { ready: true });
    const builder = new AssistantPromptContext();
    const first = builder.build(config, conversationId)!;
    expect(first).toContain('Specialists');
    expect(first).toContain('researcher');
    expect(first).toContain('Researcher');
    expect(first).toContain('connected_apps');
    expect(first).not.toContain('web_search');
    expect(first).not.toContain('Connected apps:');
    expect(first).not.toContain('Delegated tasks:');
    expect(first).not.toContain('Work results:');
    expect(first).not.toContain('Project:');
    expect(first).not.toMatch(/delegate_task|read_task_result|requestedAgentId/);
    expect(builder.build(config, conversationId)).toBe(first);
  });

  it('refreshes explicit user data and honors a disabled session immediately', () => {
    const builder = new AssistantPromptContext();
    applyUserProfilePatch({ callName: 'Alice' });
    expect(builder.build(config, conversationId)).toContain('Alice');
    applyUserProfilePatch({ callName: 'Bob' });
    expect(builder.build(config, conversationId)).toContain('Bob');
    expect(builder.build(config, conversationId)).not.toContain('Alice');
    setSessionConfig(conversationId, { userContextMode: 'off' });
    expect(builder.build(config, conversationId)).not.toContain('Bob');
  });

  it('includes only current project decisions allowed by memory policy', () => {
    const project = new ProjectStore().create({ name: 'Atlas', outcome: 'Ship Atlas' });
    const scopedId = createConversation({ agentId: assistantAgentId('local-owner'), projectId: project.id, customData: { assistant: true },
      routing: { agentId: assistantAgentId('local-owner'), source: 'webchat', accountId: 'default', peerKind: 'direct', peerId: 'owner' } }).key;
    for (const [id, content] of [[project.id, 'Ship on Monday'], ['other', 'Other project secret']] as const) {
      const doc = parseMemoryDocument(
        `projects/${id}.md`,
        `---\nid: project-${id}\ntitle: ${id}\nkind: project\nscope: project:${id}\nprojectId: ${id}\nsummary: Project decisions\n---\n\n## Decisions\n- ${content}\n`,
        Date.now(),
      );
      upsertDocIndex(doc, Date.now());
    }
    const builder = new AssistantPromptContext();
    expect(builder.build(config, scopedId)).toContain('Ship on Monday');
    expect(builder.build(config, scopedId)).not.toContain('Other project secret');
    setSessionConfig(scopedId, { userContextMode: 'off' });
    expect(builder.build(config, scopedId)).not.toContain('Ship on Monday');
    expect(builder.build(config, scopedId)).toContain('Atlas');
    new ProjectStore().update(project.id, { outcome: 'Ship next month' });
    expect(builder.build(config, scopedId)).toContain('Ship next month');
  });

  it('keeps complete identifiers and marks omitted oversized records', () => {
    const packed = packAssistantSnapshot([{ id: 'first', role: 'small' }, { id: 'second', role: 'x'.repeat(2000) }], 100);
    expect(JSON.parse(packed)).toEqual({ items: [{ id: 'first', role: 'small' }], omitted: 1 });
    expect(packed.length).toBeLessThanOrEqual(100);
  });
});
