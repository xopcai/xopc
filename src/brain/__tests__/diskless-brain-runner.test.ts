import crypto from 'node:crypto';

import { Type } from '@sinclair/typebox';
import type { Agent, AgentTool } from '@earendil-works/pi-agent-core';
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  type AssistantMessage,
  type Model,
} from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';

import {
  getCognitiveProfileStore,
  InMemoryCognitiveProfileStore,
} from '../../agent/bootstrap/profile-store.js';
import type { EmbeddedStreamEvent } from '../../agent/embedded/types.js';
import {
  getCognitiveSkillStore,
  InMemoryCognitiveSkillStore,
} from '../../agent/skills/skill-store.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/index.js';
import {
  createBrainRunner,
  DisklessWorkspaceContextSource,
  InMemoryBrainStorageProvider,
} from '../index.js';

const TEST_MODEL: Model<'openai-completions'> = {
  id: 'gpt-4.1',
  name: 'Test Model',
  provider: 'openai',
  api: 'openai-completions',
  baseUrl: 'https://example.invalid',
  reasoning: false,
  input: ['text'],
  contextWindow: 128_000,
  maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

function makeAssistantMessage(
  content: AssistantMessage['content'],
  stopReason: 'stop' | 'toolUse',
): AssistantMessage {
  return {
    role: 'assistant',
    api: 'openai-completions',
    provider: 'openai',
    model: 'gpt-4.1',
    content,
    stopReason,
    timestamp: Date.now(),
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function streamResponse(message: AssistantMessage) {
  const stream = createAssistantMessageEventStream();
  stream.push({ type: 'done', reason: message.stopReason as 'stop' | 'toolUse', message });
  return stream;
}

describe('Diskless BrainRunner (ADR 0004 M1-Lite)', () => {
  it('runs multi-turn P0 conversation with tool journaling and transcript rehydration without SQLite or disk', async () => {
    expect(isXopcDatabaseOpen()).toBe(false);

    const profiles = new InMemoryCognitiveProfileStore({
      'agent-cloud': { 'SOUL.md': 'Be concise and helpful.' },
    });
    const skills = new InMemoryCognitiveSkillStore([
      { name: 'briefing', rawContent: '# Daily Briefing\nSummarize emails.' },
    ]);
    const storage = new InMemoryBrainStorageProvider({ profiles, skills });
    const conversationId = crypto.randomUUID();
    storage.setSessionMetadata({
      conversationId,
      transcriptId: crypto.randomUUID(),
      agentId: 'agent-cloud',
      cwd: '/virtual/workspace',
    });

    let scopedProfileSeen = false;
    let scopedSkillSeen = false;
    const weatherTool: AgentTool = {
      name: 'lookup_weather',
      label: 'Lookup Weather',
      description: 'Return static weather info (P0 control-plane tool).',
      parameters: Type.Object({ city: Type.String() }),
      async execute(_toolCallId, params) {
        const loadedProfiles = getCognitiveProfileStore().loadProfileFiles({
          profileDir: '/virtual/profile',
          agentId: 'agent-cloud',
        });
        scopedProfileSeen = loadedProfiles.some((f) => f.name === 'SOUL.md' && !f.missing);
        const virtualSkills = getCognitiveSkillStore().loadVirtualSkills({
          workspaceDir: '/virtual/workspace',
        });
        scopedSkillSeen = Boolean(virtualSkills?.documents.some((d) => d.filePath.includes('briefing')));
        const { city } = params as { city: string };
        return {
          content: [{ type: 'text', text: `${city}: 22C sunny` }],
          details: { city, tempC: 22 },
        };
      },
    };

    const capturedSystemPrompts: string[] = [];
    const seenMessageCounts: number[] = [];
    let callCount = 0;
    const streamFn: Agent['streamFunction'] = (_model, context) => {
      callCount += 1;
      capturedSystemPrompts.push(getCurrentSystemPrompt(context.messages));
      seenMessageCounts.push(context.messages.length);

      if (callCount === 1) {
        return streamResponse(
          makeAssistantMessage(
            [{ type: 'toolCall', id: 'tc-weather-1', name: 'lookup_weather', arguments: { city: 'Shanghai' } }],
            'toolUse',
          ),
        );
      }
      if (callCount === 2) {
        return streamResponse(
          makeAssistantMessage([{ type: 'text', text: 'Shanghai is 22C and sunny.' }], 'stop'),
        );
      }
      return streamResponse(
        makeAssistantMessage([{ type: 'text', text: 'As noted earlier, it is 22C in Shanghai.' }], 'stop'),
      );
    };

    const runner = createBrainRunner({
      storage,
      contextSource: new DisklessWorkspaceContextSource({
        rootInstructions: 'CLOUD_ROOT_INSTRUCTION_MARKER',
        workspaceRevision: 'rev-cloud-1',
      }),
      diskless: true,
      ephemeralRunner: true,
      resolveApiKey: async () => 'tenant-ephemeral-token',
      streamFn,
    });

    const events: EmbeddedStreamEvent[] = [];
    try {
      const turn1 = await runner.runTurn({
        conversationId,
        runId: 'run-1',
        workspaceDir: '/virtual/workspace',
        userMessage: { role: 'user', content: 'Weather in Shanghai?', timestamp: Date.now() },
        model: TEST_MODEL,
        modelRef: 'openai/gpt-4.1',
        tools: [weatherTool],
        systemPrompt: 'You are Cloud Brain.',
        timeoutMs: 10_000,
        onEvent: (event) => events.push(event),
      });

      expect(turn1.ok).toBe(true);
      expect(turn1.lastAssistantText).toBe('Shanghai is 22C and sunny.');
      expect(scopedProfileSeen).toBe(true);
      expect(scopedSkillSeen).toBe(true);
      expect(capturedSystemPrompts[0]).toContain('CLOUD_ROOT_INSTRUCTION_MARKER');
      expect(events.some((e) => e.type === 'tool_execution_start' && e.toolName === 'lookup_weather')).toBe(true);
      expect(events.some((e) => e.type === 'tool_execution_end' && e.toolName === 'lookup_weather' && !e.isError)).toBe(true);

      const journalEntries = storage.listToolJournalEntries(conversationId);
      expect(journalEntries).toHaveLength(1);
      expect(journalEntries[0]).toMatchObject({
        toolName: 'lookup_weather',
        toolCallId: 'tc-weather-1',
        status: 'completed',
      });

      const storedAfterTurn1 = storage.listTranscriptRows(conversationId);
      expect(storedAfterTurn1.length).toBeGreaterThanOrEqual(3);

      // Turn 2 uses a brand-new stateless runner (ephemeralRunner: true) and must
      // rehydrate Turn 1's transcript purely from InMemoryBrainStorageProvider.
      const turn2 = await runner.runTurn({
        conversationId,
        runId: 'run-2',
        workspaceDir: '/virtual/workspace',
        userMessage: { role: 'user', content: 'Repeat the temperature.', timestamp: Date.now() },
        model: TEST_MODEL,
        modelRef: 'openai/gpt-4.1',
        tools: [weatherTool],
        systemPrompt: 'You are Cloud Brain.',
        timeoutMs: 10_000,
      });

      expect(turn2.ok).toBe(true);
      expect(turn2.lastAssistantText).toBe('As noted earlier, it is 22C in Shanghai.');
      expect(seenMessageCounts[2]).toBeGreaterThan(seenMessageCounts[0]!);
      expect(isXopcDatabaseOpen()).toBe(false);
    } finally {
      await runner.dispose();
    }
  });

  it('honors BrainTurnStateStore plan mode and clarification suspension without SQLite', async () => {
    expect(isXopcDatabaseOpen()).toBe(false);

    const storage = new InMemoryBrainStorageProvider();
    const conversationId = crypto.randomUUID();
    storage.setInteractionPolicy(conversationId, {
      mode: 'plan',
      access: 'read-only',
      approvalTier: 'ask',
    });

    const prompts: string[] = [];
    const clarifyTool: AgentTool = {
      name: 'clarify',
      label: 'Clarify',
      description: 'Ask the user for confirmation.',
      parameters: Type.Object({ question: Type.String() }),
      async execute() {
        storage.setClarificationSuspended(conversationId, 'run-plan-1', {
          id: 'wait-approval-1',
          kind: 'approval',
        });
        return {
          content: [{ type: 'text', text: 'Waiting for user approval.' }],
          details: { status: 'waiting' },
        };
      },
    };

    const runner = createBrainRunner({
      storage,
      diskless: true,
      ephemeralRunner: true,
      resolveApiKey: async () => 'tenant-token',
      streamFn: (_model, context) => {
        prompts.push(getCurrentSystemPrompt(context.messages));
        return streamResponse(
          makeAssistantMessage(
            [{ type: 'toolCall', id: 'tc-clarify-1', name: 'clarify', arguments: { question: 'Proceed?' } }],
            'toolUse',
          ),
        );
      },
    });

    try {
      const result = await runner.runTurn({
        conversationId,
        runId: 'run-plan-1',
        userMessage: { role: 'user', content: 'Plan the migration.', timestamp: Date.now() },
        model: TEST_MODEL,
        modelRef: 'openai/gpt-4.1',
        tools: [clarifyTool],
        systemPrompt: 'You are Cloud Brain.',
        timeoutMs: 10_000,
      });

      expect(result.ok).toBe(true);
      expect(result.stopReason).toBe('clarification_required');
      expect(prompts[0]).toContain('Plan mode is active');
      expect(isXopcDatabaseOpen()).toBe(false);
    } finally {
      await runner.dispose();
    }
  });

  it('provides idempotent automation fire claiming and memory recall in InMemoryBrainStorageProvider', async () => {
    const storage = new InMemoryBrainStorageProvider();
    const first = await storage.automations.claimFire({
      automationId: 'auto-daily-brief',
      scheduledAtMs: 1_760_000_000_000,
      idempotencyKey: 'auto-daily-brief:1760000000000',
    });
    const duplicate = await storage.automations.claimFire({
      automationId: 'auto-daily-brief',
      scheduledAtMs: 1_760_000_000_000,
      idempotencyKey: 'auto-daily-brief:1760000000000',
    });

    expect(first.claimed).toBe(true);
    expect(duplicate.claimed).toBe(false);
    expect(duplicate.fireId).toBe(first.fireId);

    await storage.memory.write({ content: 'User prefers dark mode and concise Chinese summaries.' });
    const hits = await storage.memory.recall({
      query: 'dark mode',
      conversationId: 'conv-1',
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.content).toContain('dark mode');
  });

  it('flushes delayed async transcript writes on reused pooled runners and persists custom resume messages', async () => {
    expect(isXopcDatabaseOpen()).toBe(false);

    const baseStorage = new InMemoryBrainStorageProvider();
    let delayedWritesCompleted = 0;
    const storage: InMemoryBrainStorageProvider = baseStorage;
    const origAppend = baseStorage.sessions.appendTranscriptRow.bind(baseStorage.sessions);
    baseStorage.sessions.appendTranscriptRow = async (conversationId, row) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      await origAppend(conversationId, row);
      delayedWritesCompleted += 1;
    };

    const conversationId = crypto.randomUUID();
    let turnCall = 0;
    const runner = createBrainRunner({
      storage,
      diskless: true,
      ephemeralRunner: false,
      resolveApiKey: async () => 'tenant-pooled-token',
      streamFn: () => {
        turnCall += 1;
        return streamResponse(
          makeAssistantMessage([{ type: 'text', text: `Reply ${turnCall}` }], 'stop'),
        );
      },
    });

    try {
      const turn1 = await runner.runTurn({
        conversationId,
        runId: 'pooled-run-1',
        userMessage: { role: 'user', content: 'Turn one', timestamp: Date.now() },
        model: TEST_MODEL,
        modelRef: 'openai/gpt-4.1',
        tools: [],
        systemPrompt: 'You are Cloud Brain.',
        timeoutMs: 10_000,
      });
      expect(turn1.ok).toBe(true);
      const writesAfterTurn1 = delayedWritesCompleted;
      expect(writesAfterTurn1).toBeGreaterThanOrEqual(2);

      // Turn 2 reuses the pooled SessionManager and dispatches a custom clarification_resume entry.
      storage.setClarificationResumeInput(conversationId, 'pooled-run-2', 'User approved step 2.');
      const turn2 = await runner.runTurn({
        conversationId,
        runId: 'pooled-run-2',
        userMessage: { role: 'user', content: 'Resume', timestamp: Date.now() },
        model: TEST_MODEL,
        modelRef: 'openai/gpt-4.1',
        tools: [],
        systemPrompt: 'You are Cloud Brain.',
        timeoutMs: 10_000,
      });
      expect(turn2.ok).toBe(true);
      // Must already be flushed before runTurn() resolved, not left dangling in Turn 1's writeChain.
      expect(delayedWritesCompleted).toBeGreaterThan(writesAfterTurn1);
      const rows = storage.listTranscriptRows(conversationId);
      expect(rows.some((r) => 'customType' in r && r.customType === 'clarification_resume')).toBe(true);
      expect(isXopcDatabaseOpen()).toBe(false);
    } finally {
      await runner.dispose();
    }
  });

  it('surfaces unhandled transcript persistence errors instead of swallowing them silently', async () => {
    const storage = new InMemoryBrainStorageProvider();
    storage.sessions.appendTranscriptRow = async () => {
      throw new Error('PG_WRITE_FAILED');
    };

    const runner = createBrainRunner({
      storage,
      diskless: true,
      ephemeralRunner: true,
      resolveApiKey: async () => 'tenant-token',
      streamFn: () => streamResponse(makeAssistantMessage([{ type: 'text', text: 'Hi' }], 'stop')),
    });

    try {
      await expect(
        runner.runTurn({
          conversationId: crypto.randomUUID(),
          runId: 'run-persist-fail',
          userMessage: { role: 'user', content: 'Hello', timestamp: Date.now() },
          model: TEST_MODEL,
          modelRef: 'openai/gpt-4.1',
          tools: [],
          systemPrompt: 'You are Cloud Brain.',
          timeoutMs: 10_000,
        }),
      ).rejects.toThrow('PG_WRITE_FAILED');
    } finally {
      await runner.dispose();
    }
  });
});
