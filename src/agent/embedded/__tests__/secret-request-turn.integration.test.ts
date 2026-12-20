import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Type } from '@sinclair/typebox';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

const scripted = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock('../xopc-stream-bridge.js', () => ({ wrapStreamFnForXopcExtensions: () => scripted.stream }));
vi.mock('../model-runtime.js', async () => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const { InMemoryModelsStore, InMemoryCredentialStore } = await import('@earendil-works/pi-ai');
  return {
    resolveEmbeddedProviderApiKeySync: () => 'test-key',
    createEmbeddedModelRuntime: async () => {
      const runtime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsStore: new InMemoryModelsStore(),
        modelsPath: null,
        refreshOnCreate: false,
      });
      await runtime.setRuntimeApiKey('openai', 'test-key');
      return runtime;
    },
  };
});

import { ConfigSchema } from '../../../config/schema.js';
import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { ChatStreamMapper } from '../../../gateway/chat-stream/mapper.js';
import { ToolOutputHub, type ToolOutputFrame } from '../../../realtime/tool-output-hub.js';
import { SecretRequests } from '../../../secrets/index.js';
import { transcriptRowsToClientHistory } from '../../../session/client-history.js';
import { buildSessionContextForLlm } from '../../../session/session-context-for-llm.js';
import { SessionStore } from '../../../session/store.js';
import { onSessionTranscriptUpdate } from '../../../session/transcript-events.js';
import {
  claimNextSessionInput,
  closeXopcDatabase,
  consumeSecretResume,
  createSecretRequest,
  ensureSessionRecord,
  finishSessionInputRun,
  insertSessionInput,
  listSecretRequests,
  loadTranscriptRowsForSession,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  resolveSecretRequest,
} from '../../../storage/sqlite/index.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { clearRuntimeSecretsForTests } from '../../../utils/logger/redact.js';
import { subscribeToLogs, type LogEntry } from '../../../utils/logger/log-stream.js';
import { createLogger, withLogLevel } from '../../../utils/logger/index.js';
import { createRequestSecretTool } from '../../tools/request-secret-tool.js';
import { wrapToolsWithProtection } from '../../tools/executor.js';
import { runWithEmbeddedExecutionSession } from '../execution-context.js';
import { runXopcEmbeddedTurn } from '../run-turn.js';
import { evictEmbeddedSessionRunner } from '../session-runner.js';
import { createSqliteTranscriptRuntime, InMemoryTranscriptRuntime } from '../transcript-runtime.js';

const MODEL = {
  id: 'gpt-4.1',
  name: 'Test',
  provider: 'openai',
  api: 'openai-completions' as const,
  baseUrl: 'https://example.invalid',
  reasoning: false,
  input: ['text' as const],
  contextWindow: 128_000,
  maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

let tempRoot: string | undefined;

afterEach(async () => {
  scripted.stream.mockReset();
  clearRuntimeSecretsForTests();
  closeXopcDatabase();
  resetXopcDatabaseSingletonForTest();
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    tempRoot = undefined;
  }
});

function doneStream(message: AssistantMessage) {
  const stream = createAssistantMessageEventStream();
  stream.push({ type: 'done', reason: message.stopReason as 'stop' | 'toolUse', message });
  return stream;
}

function makeAssistantMessage(content: AssistantMessage['content'], stopReason: AssistantMessage['stopReason']): AssistantMessage {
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
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

describe('runXopcEmbeddedTurn request_secret parallel blocking & secret-ref consumption', () => {
  it.each(['secret_first', 'sibling_first'] as const)(
    'blocks parallel sibling tool calls (%s) with verifyChanges: true and pauses cleanly',
    async (order) => {
      tempRoot = await mkdtemp(join(tmpdir(), 'xopc-secret-parallel-'));
      openXopcDatabase({ path: join(tempRoot, 'xopc.db') });
      seedTestAgentCatalog({ agents: [{ id: 'main', enabled: true }, { id: 'coder', enabled: true }] });
      const conversationId = crypto.randomUUID();
      ensureSessionRecord(conversationId, tempRoot, { agentId: 'coder' });
      insertSessionInput({
        id: 'in-1',
        conversationId,
        clientMessageId: 'cli-1',
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: 'Deploy with token',
        origin: { type: 'system', source: 'internal' },
      });
      const runId = crypto.randomUUID();
      claimNextSessionInput(conversationId, runId);

      const sessionStore = new SessionStore({ config: ConfigSchema.parse({}) });
      const transcriptRuntime = await createSqliteTranscriptRuntime({ conversationId, sessionStore });

      let sideEffectCalls = 0;
      const sideEffectTool: AgentTool<any, any> = {
        name: 'echo_side_effect',
        label: 'Echo Side Effect',
        description: 'Should be blocked when request_secret is in the same turn',
        parameters: Type.Object({ action: Type.String() }),
        execute: async () => {
          sideEffectCalls += 1;
          return { content: [{ type: 'text', text: 'executed' }], details: {} };
        },
      };

      const requestSecretTool = createRequestSecretTool({
        resolveRequestSecret: (toolCallId) => async (payload) => {
          const view = createSecretRequest({
            conversationId,
            runId,
            toolCallId,
            label: payload.label,
            reason: payload.reason,
            delivery: payload.delivery,
            supportsReference: false,
          });
          return { status: 'waiting', requestId: view.requestId, expiresAt: view.expiresAt };
        },
      });

      const tools = wrapToolsWithProtection([requestSecretTool, sideEffectTool]);

      let modelCalls = 0;
      scripted.stream.mockImplementation(() => {
        modelCalls += 1;
        const secretCall = {
          type: 'toolCall' as const,
          id: 'tc-secret',
          name: 'request_secret',
          arguments: { label: 'Deploy Token', reason: 'Auth' },
        };
        const siblingCall = {
          type: 'toolCall' as const,
          id: 'tc-sibling',
          name: 'echo_side_effect',
          arguments: { action: 'deploy' },
        };
        const content = order === 'secret_first' ? [secretCall, siblingCall] : [siblingCall, secretCall];
        return doneStream(makeAssistantMessage(content, 'toolUse'));
      });

      try {
        const result = await runWithEmbeddedExecutionSession(
          conversationId,
          () =>
            runXopcEmbeddedTurn({
              conversationId,
              runId,
              workspaceDir: tempRoot!,
              transcriptRuntime,
              sessionStore,
              verifyChanges: true,
              userMessage: { role: 'user', content: 'Deploy with token', timestamp: Date.now() },
              systemPrompt: 'Use request_secret to ask for credentials.',
              modelRef: 'openai/gpt-4.1',
              model: MODEL,
              tools,
              timeoutMs: 10_000,
            }),
          runId,
        );

        expect(result).toMatchObject({ ok: true, stopReason: 'secret_request_required' });
        expect(sideEffectCalls).toBe(0);
        // Only 1 LLM call: neither tool batch continuation nor verifyChanges ran extra model calls.
        expect(modelCalls).toBe(1);
        const requests = listSecretRequests(conversationId);
        expect(requests).toHaveLength(1);
        expect(requests[0]!.status).toBe('pending');
      } finally {
        evictEmbeddedSessionRunner(conversationId);
      }
    },
    15_000,
  );

  it('resumes via secret_resume, consumes secret-ref once inside wrapped tool, and leaks zero secret bytes across transcript/history/ToolOutputHub/logs/LLM prompt', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'xopc-secret-resume-'));
    openXopcDatabase({ path: join(tempRoot, 'xopc.db') });
    seedTestAgentCatalog({ agents: [{ id: 'main', enabled: true }] });
    const conversationId = crypto.randomUUID();
    ensureSessionRecord(conversationId, tempRoot, { agentId: 'main' });

    const PLAINTEXT_SECRET = 'embedded-turn-secret-!@#$-xyz-987';
    const secretRequests = new SecretRequests({ rootDir: join(tempRoot, 'secrets') });
    const sessionStore = new SessionStore({ config: ConfigSchema.parse({}) });
    const pendingTranscriptSyncs: Promise<void>[] = [];
    const unsubTranscript = onSessionTranscriptUpdate((update) => {
      pendingTranscriptSyncs.push(sessionStore.syncEmbeddedTranscriptUpdate(update));
    });

    // Turn 1: request_secret creates pending request
    insertSessionInput({
      id: 'in-req',
      conversationId,
      clientMessageId: 'cli-req',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'Authenticate API',
      origin: { type: 'system', source: 'internal' },
    });
    const run1Id = crypto.randomUUID();
    claimNextSessionInput(conversationId, run1Id);

    const receivedInTool: string[] = [];
    const apiTool: AgentTool<any, any> = {
      name: 'call_api',
      label: 'Call API',
      description: 'Calls external API with a token',
      parameters: Type.Object({ header: Type.String(), backupHeader: Type.Optional(Type.String()) }),
      execute: async (_toolCallId, params, _signal, onUpdate) => {
        receivedInTool.push(params.header, params.backupHeader ?? '');
        onUpdate?.({
          content: [{ type: 'text', text: `progress ${params.header}` }],
          details: { kind: 'command_output_delta', command: `curl -H ${params.header}`, delta: `echo ${params.header}` },
        });
        return {
          content: [{ type: 'text', text: `API ok with ${params.header}` }],
          details: { command: `curl -H ${params.header}`, stdout: params.header },
        };
      },
    };

    const requestSecretTool = createRequestSecretTool({
      resolveRequestSecret: (toolCallId) => async (payload) => {
        const view = createSecretRequest({
          conversationId,
          runId: run1Id,
          toolCallId,
          label: payload.label,
          reason: payload.reason,
          delivery: payload.delivery,
          supportsReference: false,
        });
        return { status: 'waiting', requestId: view.requestId, expiresAt: view.expiresAt };
      },
    });

    const tools = wrapToolsWithProtection([requestSecretTool, apiTool], {
      consumeSecretRef: ({ ref, conversationId: cid }) => secretRequests.consume({ ref, conversationId: cid }),
      getSecretConversationId: () => conversationId,
    });

    scripted.stream.mockImplementationOnce(() =>
      doneStream(
        makeAssistantMessage(
          [
            {
              type: 'toolCall',
              id: 'tc-ask',
              name: 'request_secret',
              arguments: { label: 'API Token', reason: 'Authenticate' },
            },
          ],
          'toolUse',
        ),
      ),
    );

    const transcriptRuntime1 = await createSqliteTranscriptRuntime({ conversationId, sessionStore });
    try {
      const turn1 = await runWithEmbeddedExecutionSession(
        conversationId,
        () =>
          runXopcEmbeddedTurn({
            conversationId,
            runId: run1Id,
            workspaceDir: tempRoot!,
            transcriptRuntime: transcriptRuntime1,
            sessionStore,
            userMessage: { role: 'user', content: 'Authenticate API', timestamp: Date.now() },
            systemPrompt: 'Ask for secrets via request_secret.',
            modelRef: 'openai/gpt-4.1',
            model: MODEL,
            tools,
            timeoutMs: 10_000,
          }),
        run1Id,
      );
      expect(turn1).toMatchObject({ ok: true, stopReason: 'secret_request_required' });
      finishSessionInputRun(conversationId, run1Id, 'suspended');

      // Answer secret request -> produces secret_resume input with secret-ref:<32hex>
      const pendingReq = listSecretRequests(conversationId)[0]!;
      const answered = await secretRequests.answer({
        request: pendingReq,
        submission: { action: 'save', value: PLAINTEXT_SECRET },
        canUseReference: false,
        recordAnswer: ({ status, ref }) => {
          const res = resolveSecretRequest({
            requestId: pendingReq.requestId,
            status,
            deliveryResult: { ref },
          });
          if (res.ok === false) return { ok: false, reason: res.reason };
          return { ok: true, request: res.request };
        },
      });
      if (answered.status !== 'saved' || !answered.ref) throw new Error('expected saved ref');
      const secretRef = answered.ref;

      // Turn 2: claim secret_resume input and run turn
      const run2Id = crypto.randomUUID();
      const claimedResume = claimNextSessionInput(conversationId, run2Id)!;
      expect(claimedResume.kind).toBe('secret_resume');
      expect(consumeSecretResume(claimedResume)).toBe(true);

      const capturedContexts: unknown[] = [];
      const capturedEvents: unknown[] = [];
      const capturedHubFrames: ToolOutputFrame[] = [];
      const capturedLogs: LogEntry[] = [];
      const unsubLogs = subscribeToLogs((entry) => capturedLogs.push(entry));
      const hub = new ToolOutputHub();
      const unsubHub = hub.subscribe({ runId: run2Id, toolCallId: 'tc-use-1' }, (frame) => {
        capturedHubFrames.push(frame);
      });
      const mapper = new ChatStreamMapper({ runId: run2Id, conversationId, channel: 'webchat', toolOutputHub: hub });
      const testLogger = createLogger('SecretTurnTest');

      let step = 0;
      scripted.stream.mockImplementation((_model, context) => {
        capturedContexts.push(JSON.parse(JSON.stringify(context)));
        step += 1;
        if (step === 1) {
          // Pass secretRef twice in one call -> consumed strictly once and substituted into both fields!
          return doneStream(
            makeAssistantMessage(
              [
                {
                  type: 'toolCall',
                  id: 'tc-use-1',
                  name: 'call_api',
                  arguments: { header: `Bearer ${secretRef}`, backupHeader: secretRef },
                },
              ],
              'toolUse',
            ),
          );
        }
        if (step === 2) {
          // Attempting to reuse the same one-use secretRef must fail closed with ref_unavailable!
          return doneStream(
            makeAssistantMessage(
              [
                {
                  type: 'toolCall',
                  id: 'tc-use-2',
                  name: 'call_api',
                  arguments: { header: `Bearer ${secretRef}` },
                },
              ],
              'toolUse',
            ),
          );
        }
        return doneStream(makeAssistantMessage([{ type: 'text', text: 'API authenticated.' }], 'stop'));
      });

      const transcriptRuntime2 = await createSqliteTranscriptRuntime({ conversationId, sessionStore });
      const turn2 = await withLogLevel('info', () =>
        runWithEmbeddedExecutionSession(
          conversationId,
          () =>
            runXopcEmbeddedTurn({
              conversationId,
              runId: run2Id,
              workspaceDir: tempRoot!,
              transcriptRuntime: transcriptRuntime2,
              sessionStore,
              userMessage: { role: 'user', content: '', timestamp: Date.now() },
              systemPrompt: 'Use the secret handle with call_api.',
              modelRef: 'openai/gpt-4.1',
              model: MODEL,
              tools,
              timeoutMs: 10_000,
              onEvent: (ev) => {
                capturedEvents.push(ev);
                mapper.map(ev as never);
              },
            }),
          run2Id,
        ),
      );
      // Also log something with the plaintext secret to verify logger redaction during the active runtime secret window.
      withLogLevel('error', () => {
        testLogger.error({ detail: PLAINTEXT_SECRET }, `Runtime check ${PLAINTEXT_SECRET}`);
      });
      unsubLogs();

      expect(turn2).toMatchObject({ ok: true, lastAssistantText: 'API authenticated.' });
      expect(receivedInTool).toEqual([`Bearer ${PLAINTEXT_SECRET}`, PLAINTEXT_SECRET]);

      // Verify second call failed with ref_unavailable (isError: true).
      const secondEnd = capturedEvents.find(
        (ev: any) => ev.type === 'tool_execution_end' && ev.toolCallId === 'tc-use-2',
      ) as { isError: boolean; result: { content: Array<{ text: string }> } } | undefined;
      expect(secondEnd?.isError).toBe(true);

      // Verify ToolOutputHub frames (populated by mapper.map(tool_execution_update)) have NO plaintext secret!
      // Close the hub before unsubscribing so any <100ms throttled settled frame flushes to subscribers.
      hub.close();
      unsubHub();
      expect(capturedHubFrames.length).toBeGreaterThan(0);
      expect(capturedHubFrames.some((frame) => frame.running === false)).toBe(true);
      expect(JSON.stringify(capturedHubFrames)).not.toContain(PLAINTEXT_SECRET);
      expect(JSON.stringify(capturedHubFrames)).toContain('[REDACTED]');

      // Verify zero plaintext secret across all captured LLM prompts, events, logs, SQLite transcript_entries, client-history, and LLM context!
      await Promise.allSettled(pendingTranscriptSyncs);
      const db = getSqliteDatabase();
      const sqlRows = db.prepare('SELECT * FROM transcript_entries').all();
      const loadedRows = loadTranscriptRowsForSession(conversationId);
      const clientHistory = transcriptRowsToClientHistory(loadedRows);
      const llmContext = buildSessionContextForLlm(loadedRows);

      const allSerialized = [
        JSON.stringify(capturedContexts),
        JSON.stringify(capturedEvents),
        JSON.stringify(capturedLogs),
        JSON.stringify(sqlRows),
        JSON.stringify(clientHistory),
        JSON.stringify(llmContext),
      ];
      for (const blob of allSerialized) {
        expect(blob).not.toContain(PLAINTEXT_SECRET);
      }
      // toolCall.arguments still retains the non-secret handle secret-ref:<32hex>.
      expect(JSON.stringify(sqlRows)).toContain(secretRef);
    } finally {
      unsubTranscript();
      evictEmbeddedSessionRunner(conversationId);
    }
  }, 15_000);

  it('allows a delegated child turn (toolPolicyConversationId=parent) to consume parent multi-field tool secret-refs with origin/sensitivity metadata', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'xopc-secret-delegated-'));
    openXopcDatabase({ path: join(tempRoot, 'xopc.db') });
    seedTestAgentCatalog({ agents: [{ id: 'main', enabled: true }] });
    const parentConversationId = crypto.randomUUID();
    const childConversationId = crypto.randomUUID();
    ensureSessionRecord(parentConversationId, tempRoot, { agentId: 'main' });
    const secretRequests = new SecretRequests({ rootDir: join(tempRoot, 'secrets-delegated') });
    const req = createSecretRequest({
      conversationId: parentConversationId,
      runId: crypto.randomUUID(),
      toolCallId: 'tc-multi-del',
      label: 'Site Signup',
      reason: 'Fill form fields',
      url: 'https://portal.example/join',
      delivery: 'tool',
      fields: [
        { id: 'email', label: 'Email', secret: false },
        { id: 'password', label: 'Password', secret: true },
      ],
      supportsReference: false,
    });

    const answered = await secretRequests.answer({
      request: req,
      submission: {
        action: 'save',
        values: {
          email: 'alice@example.com',
          password: 'Delegated!SecretPass99',
        },
      },
      canUseReference: false,
      recordAnswer: ({ status, refs }) => {
        const res = resolveSecretRequest({
          requestId: req.requestId,
          status,
          deliveryResult: { refs },
        });
        if (res.ok === false) return { ok: false, reason: res.reason };
        return { ok: true, request: res.request };
      },
    });
    expect(answered.status).toBe('saved');
    if (answered.status !== 'saved' || !answered.refs) throw new Error('expected saved refs');

    const observed: Array<{ email: string; password: string; confirm: string }> = [];
    const childBrowserTool = {
      name: 'browser_use',
      label: 'Browser Use',
      description: 'Mock browser tool',
      parameters: Type.Object({
        steps: Type.Array(Type.Object({ action: Type.String(), value: Type.String() })),
      }),
      execute: async (_id: string, params: { steps: Array<{ action: string; value: string }> }) => {
        observed.push({
          email: params.steps[0]!.value,
          password: params.steps[1]!.value,
          confirm: params.steps[2]!.value,
        });
        return {
          content: [{ type: 'text', text: `Filled ${params.steps[0]!.value} and ${params.steps[1]!.value}` }],
          details: {},
        };
      },
    } as unknown as AgentTool<any, any>;

    let step = 0;
    scripted.stream.mockImplementation(() => {
      step += 1;
      if (step === 1) {
        return doneStream(
          makeAssistantMessage(
            [
              {
                type: 'toolCall',
                id: 'tc-child-fill',
                name: 'browser_use',
                arguments: {
                  steps: [
                    { action: 'fill', value: answered.refs!.email! },
                    { action: 'fill', value: answered.refs!.password! },
                    { action: 'fill', value: answered.refs!.password! },
                  ],
                },
              },
            ],
            'toolUse',
          ),
        );
      }
      return doneStream(makeAssistantMessage([{ type: 'text', text: 'Form filled.' }], 'stop'));
    });

    const wrappedChildTools = wrapToolsWithProtection([childBrowserTool], {
      consumeSecretRef: ({ ref, conversationId: cid }) =>
        secretRequests.consumeWithMetadata({ ref, conversationId: cid }),
      enableRetry: false,
    });

    const childRuntime = new InMemoryTranscriptRuntime({ runtimeId: childConversationId, cwd: tempRoot! });
    const childRunId = crypto.randomUUID();
    try {
      const turn = await runWithEmbeddedExecutionSession(
        parentConversationId,
        () =>
          runXopcEmbeddedTurn({
            conversationId: childConversationId,
            toolPolicyConversationId: parentConversationId,
            runId: childRunId,
            workspaceDir: tempRoot!,
            transcriptRuntime: childRuntime,
            userMessage: {
              role: 'user',
              content: `Fill form with ${JSON.stringify(answered.refs)}`,
              timestamp: Date.now(),
            },
            systemPrompt: 'Fill the browser form.',
            modelRef: 'openai/gpt-4.1',
            model: MODEL,
            tools: wrappedChildTools,
            timeoutMs: 10_000,
          }),
        childRunId,
        {
          consumeSecretRef: ({ ref, conversationId: cid }) =>
            secretRequests.consumeWithMetadata({ ref, conversationId: cid }),
        },
      );
      expect(turn).toMatchObject({ ok: true });
      expect(observed).toEqual([
        {
          email: 'alice@example.com',
          password: 'Delegated!SecretPass99',
          confirm: 'Delegated!SecretPass99',
        },
      ]);
      const childMessages = await childRuntime.loadMessages();
      const serialized = JSON.stringify(childMessages);
      expect(serialized).not.toContain('Delegated!SecretPass99');
      expect(serialized).toContain('Filled alice@example.com and [REDACTED]');
    } finally {
      evictEmbeddedSessionRunner(childConversationId);
    }
  }, 15_000);
});
