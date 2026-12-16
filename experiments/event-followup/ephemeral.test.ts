import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { Type } from '@sinclair/typebox';
import { expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../src/agent-catalog/test-support.js';
import { evictEmbeddedSessionRunner } from '../../src/agent/embedded/session-runner.js';
import { InMemoryTranscriptRuntime } from '../../src/agent/embedded/transcript-runtime.js';
import { AgentService } from '../../src/agent/service.js';
import { withExecutionAuthority } from '../../src/infra/execution-authority.js';
import { onSessionTranscriptUpdate } from '../../src/session/transcript-events.js';
import { createConversation } from '../../src/storage/sqlite/conversation-repository.js';
import { readConversationUnreadSnapshot } from '../../src/storage/sqlite/conversation-unread-repository.js';
import { closeXopcDatabase, getSqliteDatabase } from '../../src/storage/sqlite/index.js';
import { getCurrentTranscriptId, resetSessionRecord } from '../../src/storage/sqlite/session-repository.js';
import { appendTranscriptEntry, loadLlmMessagesForSession } from '../../src/storage/sqlite/transcript-repository.js';

import { validateDecision } from './aggregate.mjs';

const scripted = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock('../../src/agent/embedded/xopc-stream-bridge.js', () => ({ wrapStreamFnForXopcExtensions: () => scripted.stream }));
vi.mock('../../src/agent/embedded/model-runtime.js', async () => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const { InMemoryModelsStore, InMemoryCredentialStore } = await import('@earendil-works/pi-ai');
  return {
    resolveEmbeddedProviderApiKeySync: () => 'test',
    createEmbeddedModelRuntime: async () => {
      const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(),
        modelsStore: new InMemoryModelsStore(), modelsPath: null, refreshOnCreate: false });
      await runtime.setRuntimeApiKey('openai', 'test');
      return runtime;
    },
  };
});

function reply(content: AssistantMessage['content']) {
  const stopReason = content[0]?.type === 'toolCall' ? 'toolUse' : 'stop';
  const message: AssistantMessage = {
    role: 'assistant', api: 'openai-completions', provider: 'openai', model: 'gpt-4.1',
    timestamp: Date.now(), content, stopReason,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  const stream = createAssistantMessageEventStream();
  stream.push({ type: 'done', reason: stopReason, message });
  return stream;
}

it('reads scoped receipts in a fresh ephemeral turn without changing the parent transcript', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'xopc-event-'));
  initializeTestAgentCatalog({ agents: [{ id: 'main', enabled: true, workspace: cwd }] });
  const updates = vi.fn();
  const unsubscribe = onSessionTranscriptUpdate(updates);
  try {
    const parent = createConversation({ agentId: 'main', sourceChannel: 'webchat' }, cwd).key;
    const transcript = getCurrentTranscriptId(parent)!;
    appendTranscriptEntry(parent, { role: 'user', content: 'Parent preference: monitor updates.', timestamp: 1 });
    const db = getSqliteDatabase();
    db.exec(`CREATE TEMP TABLE receipts (
      conversation TEXT, transcript TEXT, subscription TEXT, resource TEXT, event TEXT, outcome TEXT,
      PRIMARY KEY(conversation,transcript,subscription,resource,event))`);
    const lookup = () => db.prepare(`SELECT event,outcome FROM receipts WHERE conversation=? AND transcript=?
      AND subscription=? AND resource=?`).all(parent, getCurrentTranscriptId(parent), 'sub-1', 'pr-418');
    const history = vi.fn(async () => ({
      content: [{ type: 'text', text: JSON.stringify(lookup()) }], details: {},
    }));
    // Stub only the service dependencies. Use the actual ephemeral entry point and embedded turn loop.
    const service = {
      effectiveAppConfig: () => undefined, prepareInboundAttachments: async () => undefined,
      agentManager: {
        createEphemeralAgentContext: () => ({ agentId: 'main', workspaceDir: cwd,
          agent: { state: { systemPrompt: 'Return a structured decision.', tools: [
            { name: 'event_history', label: 'History', description: 'Read event receipts',
              parameters: Type.Object({}), execute: history },
          ] } } }),
        getResolvedWorkspaceForSession: () => cwd, expandSkillTextForSession: (_id: string, text: string) => text,
        isProjectWorkspaceTrusted: () => false, getSecretRefConsumer: () => undefined,
      },
    } as unknown as AgentService;
    const state = () => ({
      history: loadLlmMessagesForSession(parent), unread: readConversationUnreadSnapshot(parent),
      session: db.prepare('SELECT message_count,updated_at,last_interaction_at FROM sessions WHERE conversation_id=?').get(parent),
      inputs: db.prepare('SELECT count(*) AS n FROM session_inputs WHERE conversation_id=?').get(parent)?.n,
    });
    const before = state();
    const run = async (content: string) => {
      const runtimeId = randomUUID();
      const runtime = new InMemoryTranscriptRuntime({ runtimeId, cwd,
        initialMessages: structuredClone(loadLlmMessagesForSession(parent)) });
      expect(runtime.transcriptId).not.toBe(transcript);
      try {
        const result = await withExecutionAuthority({
          revision: 'test', unrestrictedTools: false,
          assertCurrent() { if (getCurrentTranscriptId(parent) !== transcript) throw new Error('Stale target'); },
          allowsTool: name => name === 'event_history', reserveModel() {},
        }, () => AgentService.prototype.runEphemeralTurn.call(service, {
          parentConversationId: parent, executionConversationId: runtimeId, runId: randomUUID(),
          modelRef: 'openai/gpt-4.1', transcriptRuntime: runtime, content,
        }));
        expect(result).toMatchObject({ ok: true });
        expect(runtime.loadConversationMessages().length).toBeGreaterThan(0);
        return JSON.parse(result.lastAssistantText!);
      } finally {
        evictEmbeddedSessionRunner(runtimeId);
      }
    };
    const decision = (eventId: string, refs: string[]) => ({
      items: [{ eventId, decision: 'observe', evidenceRefs: refs }],
      presentation: { kind: 'silent', reason: 'observed' },
    });
    scripted.stream.mockImplementationOnce(() => reply([{ type: 'text', text: JSON.stringify(decision('gh-1', [])) }]));
    const first = await run('First batch only: transient-raw-text');
    const firstResult = validateDecision({ members: ['gh-1'], allowedRefs: new Set(), resultRefs: new Set() }, first);
    expect(firstResult.kind).toBe('silent');
    expect(JSON.stringify(scripted.stream.mock.calls[0][1].messages)).toContain('Parent preference');
    const save = db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?,?)');
    save.run(parent, transcript, 'sub-1', 'pr-418', 'gh-1', first.items[0].decision);
    save.run(parent, transcript, 'sub-1', 'pr-419', 'unrelated-resource', 'observe');
    save.run(parent, transcript, 'sub-2', 'pr-418', 'unrelated-subscription', 'observe');
    scripted.stream.mockImplementationOnce(() =>
      reply([{ type: 'toolCall', id: 'lookup', name: 'event_history', arguments: {} }]));
    scripted.stream.mockImplementationOnce(() =>
      reply([{ type: 'text', text: JSON.stringify(decision('mail-2', ['gh-1'])) }]));
    const second = await run('Check the new batch using the history tool.');
    expect(validateDecision({ members: ['mail-2'], allowedRefs: new Set(['gh-1']), resultRefs: new Set() }, second).kind).toBe('silent');
    expect(history).toHaveBeenCalledTimes(1);
    const requests = scripted.stream.mock.calls.map(([, context]) => JSON.stringify(context.messages));
    expect(requests[1]).not.toContain('gh-1');
    expect(requests[2]).toContain('gh-1');
    expect(requests[2]).not.toContain('unrelated-');
    expect(requests[2]).not.toContain('transient-raw-text');
    expect(updates).not.toHaveBeenCalled();
    expect(state()).toEqual(before);
    resetSessionRecord(parent, cwd);
    expect(lookup()).toEqual([]);
  } finally {
    unsubscribe();
    closeXopcDatabase();
    await rm(cwd, { recursive: true, force: true });
  }
}, 20000);
