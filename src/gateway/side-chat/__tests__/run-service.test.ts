import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { describe, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { getExternalAgentDriver } from '../../../agent/external/index.js';
import { setSessionInteractionPolicy } from '../../../agent/session/interaction-policy.js';
import type { AgentService } from '../../../agent/service.js';
import type { GatewayAgentRunner } from '../../service/agent-runner.js';
import type { SessionMetadata } from '../../../session/types.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';
import { EphemeralSideChatManager, type EphemeralSideChatManagerOptions } from '../manager.js';
import { SideChatRunService } from '../run-service.js';

const parentConversationId = 'main:webchat:default:direct:parent';

function parentMetadata(): SessionMetadata {
  return {
    key: parentConversationId,
    status: 'active' as SessionMetadata['status'],
    tags: [],
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    lastAccessedAt: new Date(0).toISOString(),
    messageCount: 1,
    estimatedTokens: 1,
    compactedCount: 0,
    sourceChannel: 'webchat',
    sourceChatId: 'parent',
    sessionType: 'chat',
    transcriptId: 'parent-id',
    cwd: '/tmp',
  };
}

async function setup(
  runEphemeralTurn: AgentService['runEphemeralTurn'],
  options: Partial<EphemeralSideChatManagerOptions> & {
    steerEphemeralTurn?: AgentService['steerEphemeralTurn'];
  } = {},
) {
  const { steerEphemeralTurn, ...managerOptions } = options;
  let service: SideChatRunService;
  const manager = new EphemeralSideChatManager({
    getParentMetadata: async () => parentMetadata(),
    loadParentMessages: async () => [{ role: 'user', content: 'parent', timestamp: 1 }] as AgentMessage[],
    getDefaultModelRef: () => 'openai/test',
    getWorkspacePath: () => '/tmp',
    startSweepTimer: false,
    onBeforeDispose: (id, client) => service.cancelRun(id, client).then(() => undefined),
    ...managerOptions,
  });
  const published: Array<{ topic: string; event: string; data: unknown }> = [];
  const completed: string[] = [];
  const agentRunner = {
    registerExternalWebchatRun: vi.fn(),
    unregisterExternalWebchatRun: vi.fn(),
    cancelClarificationForRun: vi.fn(),
    answerEphemeralClarification: vi.fn(() => true),
  } as unknown as GatewayAgentRunner;
  service = new SideChatRunService({
    manager,
    getAgentService: () => ({ runEphemeralTurn, steerEphemeralTurn } as unknown as AgentService),
    agentRunner,
    publishRealtime: (topic, event, data) => published.push({ topic, event, data }),
    completeRealtimeTopic: (topic) => completed.push(topic),
  });
  const sideChat = await manager.create({ parentConversationId, clientInstanceId: 'tab-1' });
  return { manager, service, sideChat, published, completed, agentRunner };
}

describe('SideChatRunService', () => {
  it('streams a full ephemeral turn through the standard chat event protocol', async () => {
    const runEphemeralTurn = vi.fn<AgentService['runEphemeralTurn']>(async (params) => {
      params.onEvent?.({ type: 'message_start', message: { role: 'assistant', content: [], timestamp: 2 } });
      params.onEvent?.({
        type: 'message_update',
        message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }], timestamp: 2 },
        assistantMessageEvent: { type: 'text_delta', delta: 'answer' } as never,
      });
      params.onEvent?.({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }], timestamp: 2 } });
      return { ok: true, lastAssistantText: 'answer' };
    });
    const ctx = await setup(runEphemeralTurn);
    const { runId } = ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'question' });

    await vi.waitFor(() => expect(ctx.completed).toContain(`run:${runId}`));
    expect(ctx.published.map((item) => item.event)).toEqual(expect.arrayContaining([
      'run_start', 'user_message', 'assistant_message_start', 'assistant_delta', 'assistant_message_end', 'run_end',
    ]));
    expect(runEphemeralTurn).toHaveBeenCalledWith(expect.objectContaining({
      parentConversationId,
      executionConversationId: expect.stringContaining(`side-chat:${ctx.sideChat.id}`),
      transcriptRuntime: expect.objectContaining({ persistent: false }),
    }));
    expect(ctx.manager.get(ctx.sideChat.id, 'tab-1').status).toBe('idle');
    await ctx.manager.disposeAll();
  });

  it('rejects concurrent turns in the same side chat', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const ctx = await setup(async () => {
      await gate;
      return { ok: true };
    });
    ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'first' });
    expect(() => ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'second' })).toThrow('already active');
    finish();
    await vi.waitFor(() => expect(ctx.manager.get(ctx.sideChat.id, 'tab-1').status).toBe('idle'));
    await ctx.manager.disposeAll();
  });

  it('accepts an attachment-only turn and omits inline data from realtime', async () => {
    const runEphemeralTurn = vi.fn<AgentService['runEphemeralTurn']>(async () => ({ ok: true }));
    const ctx = await setup(runEphemeralTurn);
    const attachment = {
      type: 'file',
      mimeType: 'text/plain',
      name: 'notes.txt',
      size: 5,
      data: 'aGVsbG8=',
    };

    const { runId } = ctx.service.submit(ctx.sideChat.id, 'tab-1', {
      content: '',
      attachments: [attachment],
    });

    await vi.waitFor(() => expect(ctx.completed).toContain(`run:${runId}`));
    expect(runEphemeralTurn).toHaveBeenCalledWith(expect.objectContaining({ attachments: [attachment] }));
    const userEvent = ctx.published.find((item) => item.event === 'user_message');
    expect(userEvent?.data).toMatchObject({ payload: { message: { attachments: [{ name: 'notes.txt' }] } } });
    expect(JSON.stringify(userEvent?.data)).not.toContain('aGVsbG8=');
    await ctx.manager.disposeAll();
  });
  it.each([undefined, 'approval'] as const)('restores %s waiting details and cancels the active run when waiting expires', async (kind) => {
    let now = 0;
    const ctx = await setup(async (params) => {
      params.onEvent?.({ type: 'clarify_request', kind, requestId: 'q1', question: 'Which one?', choiceDetails: [{ id: 'A', label: 'A' }, { id: 'B', label: 'B' }] });
      await new Promise<void>((resolve) => params.abortSignal?.addEventListener('abort', () => resolve(), { once: true }));
      return { ok: false, errorMessage: 'cancelled' };
    }, { now: () => now, idleTtlMs: 1000 });
    const { runId } = ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'question' });
    expect(ctx.manager.get(ctx.sideChat.id, 'tab-1')).toMatchObject({ status: kind === 'approval' ? 'waiting-approval' : 'waiting-input', runId, clarification: { requestId: 'q1', question: 'Which one?' } });
    expect(ctx.agentRunner.registerExternalWebchatRun).toHaveBeenCalledWith(expect.any(String), runId, expect.any(Function), expect.objectContaining({ beforeClarificationResponse: expect.any(Function) }));
    expect(ctx.service.submitClarification(ctx.sideChat.id, 'tab-1', 'foreign-question', { response: { text: 'A' } })).toBe(false);
    expect(ctx.agentRunner.answerEphemeralClarification).not.toHaveBeenCalled();
    now = 1000;
    await ctx.manager.sweepExpired();
    expect(ctx.agentRunner.cancelClarificationForRun).toHaveBeenCalledWith(runId);
    await vi.waitFor(() => expect(ctx.completed).toContain(`run:${runId}`));
    expect(() => ctx.service.submitClarification(ctx.sideChat.id, 'tab-1', 'q1', { response: { text: 'A' } })).toThrow(expect.objectContaining({ code: 'EXPIRED' }));
    await ctx.manager.disposeAll();
  });

  it('suspends the idle timer when a valid clarification response resumes the run', async () => {
    let now = 0;
    let finish!: () => void;
    const ctx = await setup(async (params) => {
      params.onEvent?.({ type: 'clarify_request', requestId: 'q1', question: 'Continue?' });
      await new Promise<void>((resolve) => { finish = resolve; });
      return { ok: true };
    }, { now: () => now, idleTtlMs: 1000 });
    ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'question' });
    now = 500;
    expect(ctx.service.submitClarification(ctx.sideChat.id, 'tab-1', 'q1', { response: { text: 'yes' } })).toBe(true);
    expect(ctx.manager.get(ctx.sideChat.id, 'tab-1')).toMatchObject({ status: 'running', expiresAt: null });
    now = 50_000;
    await expect(ctx.manager.sweepExpired()).resolves.toBe(0);
    finish();
    await vi.waitFor(() => expect(ctx.manager.get(ctx.sideChat.id, 'tab-1').status).toBe('idle'));
    expect(ctx.manager.get(ctx.sideChat.id, 'tab-1').expiresAt).toBe(new Date(51_000).toISOString());
    await ctx.manager.disposeAll();
  });

  it('publishes structured provider setup errors instead of raw CLI login paths', async () => {
    const ctx = await setup(async () => ({
      ok: false,
      errorMessage: 'No API key found for github-copilot. Use /login to log into a provider via OAuth or API key.',
    }));
    const { runId } = ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'hello' });
    await vi.waitFor(() => expect(ctx.completed).toContain(`run:${runId}`));
    const errorEvent = ctx.published.find((item) => item.event === 'error');
    const message = (errorEvent?.data as { payload?: { message?: string } })?.payload?.message ?? '';
    expect(JSON.parse(message)).toMatchObject({
      kind: 'provider_setup_required',
      code: 'provider_setup_required',
      provider: 'github-copilot',
      deepLink: '/settings/capabilities/models',
    });
    await ctx.manager.disposeAll();
  });

  it('forwards the selected built-in agentId to runEphemeralTurn', async () => {
    const runEphemeralTurn = vi.fn<AgentService['runEphemeralTurn']>(async () => ({ ok: true }));
    const ctx = await setup(runEphemeralTurn);
    ctx.manager.updateConfig(ctx.sideChat.id, 'tab-1', { agentId: 'coder', modelRef: 'openai/test' });

    const { runId } = ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'refactor this' });
    await vi.waitFor(() => expect(ctx.completed).toContain(`run:${runId}`));

    expect(runEphemeralTurn).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'coder',
      modelRef: 'openai/test',
    }));
    await ctx.manager.disposeAll();
  });

  it('executes external agent turns in side chat with context handoff and native session reuse', async () => {
    const stateDir = await mkdtemp(`${tmpdir()}/xopc-side-chat-ext-run-`);
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: `${stateDir}/xopc.db` });
    const driver = getExternalAgentDriver('agy');
    const runTurnSpy = vi.spyOn(driver, 'runTurn').mockImplementation(async (turnCtx) => {
      turnCtx.emit({ type: 'session_bound', nativeSessionId: 'native-agy-1', model: 'gemini-4-neon' });
      turnCtx.emit({ type: 'text_delta', itemId: 'm1', delta: 'external reply' });
      turnCtx.emit({ type: 'text_done', itemId: 'm1', text: 'external reply' });
      turnCtx.emit({ type: 'turn_done', status: 'completed' });
    });
    try {
      seedTestAgentCatalog({
        agents: [
          { id: 'main', enabled: true },
          { id: 'agy-1', enabled: true, execution: { kind: 'agy', model: 'gemini-4-neon' } },
        ],
      });
      const runEphemeralTurn = vi.fn<AgentService['runEphemeralTurn']>(async () => ({ ok: true }));
      const ctx = await setup(runEphemeralTurn, {
        getWorkspacePath: () => stateDir,
      });
      await ctx.manager.patchConfig(ctx.sideChat.id, 'tab-1', { agentId: 'agy-1' });

      const first = ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'first external question' });
      await vi.waitFor(() => expect(ctx.completed).toContain(`run:${first.runId}`));

      expect(runEphemeralTurn).not.toHaveBeenCalled();
      expect(runTurnSpy).toHaveBeenCalledTimes(1);
      const firstCall = runTurnSpy.mock.calls[0]![0];
      expect(firstCall.agentId).toBe('agy-1');
      expect(firstCall.permissionMode).toBe('full_access');
      expect(firstCall.existingBinding).toBeUndefined();
      expect(firstCall.content).toContain('<side_chat_context>');
      expect(firstCall.content).toContain('parent');
      expect(firstCall.content).toContain('first external question');
      expect(ctx.published.map((item) => item.event)).toEqual(expect.arrayContaining([
        'run_start', 'user_message', 'assistant_message_start', 'assistant_delta', 'assistant_message_end', 'run_end',
      ]));

      setSessionInteractionPolicy(
        ctx.sideChat.parentConversationId,
        { mode: 'default', access: 'configured', approvalTier: 'ask' },
        { updateDefaultTier: false },
      );

      const second = ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'follow up' });
      await vi.waitFor(() => expect(ctx.completed).toContain(`run:${second.runId}`));

      expect(runTurnSpy).toHaveBeenCalledTimes(2);
      const secondCall = runTurnSpy.mock.calls[1]![0];
      expect(secondCall.permissionMode).toBe('ask');
      expect(secondCall.existingBinding?.nativeSessionId).toBe('native-agy-1');
      expect(secondCall.content).toBe('follow up');
      expect(ctx.manager.getMessages(ctx.sideChat.id, 'tab-1')).toHaveLength(4);
      await ctx.manager.disposeAll();
    } finally {
      runTurnSpy.mockRestore();
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it('steers an active built-in run, publishes persisted steered user_message, and clears waiting clarification', async () => {
    let finish!: () => void;
    let runtimeRef: Parameters<AgentService['runEphemeralTurn']>[0]['transcriptRuntime'] | undefined;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const steerEphemeralTurn = vi.fn<AgentService['steerEphemeralTurn']>(async (params) => {
      runtimeRef?.openSessionManager('/tmp').appendMessage({
        role: 'user',
        content: params.content,
        timestamp: 20,
        turnId: params.runId,
        metadata: { steered: true, clientMessageId: params.clientMessageId },
      } as never);
      return true;
    });
    const ctx = await setup(async (params) => {
      runtimeRef = params.transcriptRuntime;
      params.onEvent?.({ type: 'clarify_request', requestId: 'q1', question: 'Which option?' });
      await gate;
      return { ok: true };
    }, { steerEphemeralTurn });

    const { runId } = ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'first question' });
    expect(ctx.manager.get(ctx.sideChat.id, 'tab-1').status).toBe('waiting-input');

    const steered = await ctx.service.steer(ctx.sideChat.id, 'tab-1', {
      content: 'actually do B',
      clientMessageId: 'cm-steer-1',
    });

    expect(steered).toEqual({ runId, delivery: 'steer' });
    expect(steerEphemeralTurn).toHaveBeenCalledWith(expect.objectContaining({
      parentConversationId,
      agentId: 'main',
      runId,
      content: 'actually do B',
      modelRef: 'openai/test',
      clientMessageId: 'cm-steer-1',
    }));
    expect(ctx.agentRunner.cancelClarificationForRun).toHaveBeenCalledWith(runId);
    expect(ctx.manager.get(ctx.sideChat.id, 'tab-1').status).toBe('running');
    const steeredEvent = ctx.published.find((item) => (
      item.event === 'user_message'
      && (item.data as { payload?: { message?: { metadata?: { clientMessageId?: string } } } })
        ?.payload?.message?.metadata?.clientMessageId === 'cm-steer-1'
    ));
    expect(steeredEvent).toBeDefined();

    finish();
    await vi.waitFor(() => expect(ctx.completed).toContain(`run:${runId}`));
    await ctx.manager.disposeAll();
  });

  it('falls back to starting a new run when steer arrives as the previous run ends', async () => {
    let finishFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { finishFirst = resolve; });
    let callCount = 0;
    const steerEphemeralTurn = vi.fn<AgentService['steerEphemeralTurn']>(async () => {
      finishFirst();
      return false;
    });
    const runEphemeralTurn = vi.fn<AgentService['runEphemeralTurn']>(async () => {
      callCount += 1;
      if (callCount === 1) await firstGate;
      return { ok: true };
    });
    const ctx = await setup(runEphemeralTurn, { steerEphemeralTurn });

    const first = ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'first' });
    const result = await ctx.service.steer(ctx.sideChat.id, 'tab-1', { content: 'second after finish' });

    expect(result.delivery).toBe('next');
    expect(result.runId).not.toBe(first.runId);
    await vi.waitFor(() => expect(ctx.completed).toContain(`run:${result.runId}`));
    expect(runEphemeralTurn).toHaveBeenCalledTimes(2);
    await ctx.manager.disposeAll();
  });

  it('steers an active external side-chat run using native steering when supported by the driver', async () => {
    const stateDir = await mkdtemp(`${tmpdir()}/xopc-side-chat-ext-native-steer-`);
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: `${stateDir}/xopc.db` });
    const driver = getExternalAgentDriver('codex');
    const nativeSteer = vi.fn(async () => {});
    let finishTurn!: () => void;
    const turnGate = new Promise<void>((resolve) => { finishTurn = resolve; });
    const runTurnSpy = vi.spyOn(driver, 'runTurn').mockImplementation(async (turnCtx) => {
      turnCtx.emit({ type: 'session_bound', nativeSessionId: 'native-codex-1', model: 'gpt-5.4' });
      turnCtx.registerSteerHandler?.(nativeSteer);
      turnCtx.emit({ type: 'text_delta', itemId: 'm1', delta: 'starting A' });
      await turnGate;
      turnCtx.emit({ type: 'text_delta', itemId: 'm2', delta: 'switched to B' });
      turnCtx.emit({ type: 'text_done', itemId: 'm2', text: 'switched to B' });
      turnCtx.emit({ type: 'turn_done', status: 'completed' });
    });
    try {
      seedTestAgentCatalog({
        agents: [
          { id: 'main', enabled: true },
          { id: 'codex-1', enabled: true, execution: { kind: 'codex', model: 'gpt-5.4' } },
        ],
      });
      const ctx = await setup(async () => ({ ok: true }), { getWorkspacePath: () => stateDir });
      await ctx.manager.patchConfig(ctx.sideChat.id, 'tab-1', { agentId: 'codex-1' });

      const { runId } = ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'do task A' });
      const steered = await ctx.service.steer(ctx.sideChat.id, 'tab-1', {
        content: 'switch to task B',
        clientMessageId: 'cm-codex-steer',
      });

      expect(steered).toEqual({ runId, delivery: 'steer' });
      expect(nativeSteer).toHaveBeenCalledWith(expect.objectContaining({
        content: 'switch to task B',
        clientMessageId: 'cm-codex-steer',
      }));
      finishTurn();
      await vi.waitFor(() => expect(ctx.completed).toContain(`run:${runId}`));

      const steeredEvents = ctx.published.filter((item) => item.event === 'user_message');
      expect(steeredEvents).toHaveLength(2);
      expect(ctx.manager.getMessages(ctx.sideChat.id, 'tab-1').map((msg) => msg.role)).toEqual([
        'user', 'assistant', 'user', 'assistant',
      ]);
      await ctx.manager.disposeAll();
    } finally {
      runTurnSpy.mockRestore();
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it('steers an active external side-chat run via interrupt_restart and reuses the native session', async () => {
    const stateDir = await mkdtemp(`${tmpdir()}/xopc-side-chat-ext-restart-steer-`);
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: `${stateDir}/xopc.db` });
    const driver = getExternalAgentDriver('agy');
    let attempt = 0;
    const runTurnSpy = vi.spyOn(driver, 'runTurn').mockImplementation(async (turnCtx) => {
      attempt += 1;
      if (attempt === 1) {
        turnCtx.emit({ type: 'session_bound', nativeSessionId: 'native-agy-steer', model: 'gemini-4-neon' });
        turnCtx.emit({ type: 'text_delta', itemId: 'm1', delta: 'working on A' });
        await new Promise<void>((resolve) => {
          turnCtx.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        turnCtx.emit({ type: 'turn_done', status: 'interrupted' });
        return;
      }
      turnCtx.emit({ type: 'text_delta', itemId: 'm2', delta: 'finished B' });
      turnCtx.emit({ type: 'text_done', itemId: 'm2', text: 'finished B' });
      turnCtx.emit({ type: 'turn_done', status: 'completed' });
    });
    try {
      seedTestAgentCatalog({
        agents: [
          { id: 'main', enabled: true },
          { id: 'agy-1', enabled: true, execution: { kind: 'agy', model: 'gemini-4-neon' } },
        ],
      });
      const ctx = await setup(async () => ({ ok: true }), { getWorkspacePath: () => stateDir });
      await ctx.manager.patchConfig(ctx.sideChat.id, 'tab-1', { agentId: 'agy-1' });

      const { runId } = ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'start A' });
      await vi.waitFor(() => expect(runTurnSpy).toHaveBeenCalledTimes(1));

      const steered = await ctx.service.steer(ctx.sideChat.id, 'tab-1', {
        content: 'pivot to B',
        clientMessageId: 'cm-agy-steer',
      });
      expect(steered).toEqual({ runId, delivery: 'steer' });

      await vi.waitFor(() => expect(ctx.completed).toContain(`run:${runId}`));
      expect(runTurnSpy).toHaveBeenCalledTimes(2);
      const secondCall = runTurnSpy.mock.calls[1]![0];
      expect(secondCall.existingBinding?.nativeSessionId).toBe('native-agy-steer');
      expect(secondCall.content).toBe('pivot to B');
      expect(ctx.published.filter((item) => item.event === 'user_message')).toHaveLength(2);
      await ctx.manager.disposeAll();
    } finally {
      runTurnSpy.mockRestore();
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it('carries forward unstarted prompts across consecutive interrupt_restart steers in external side-chat', async () => {
    const stateDir = await mkdtemp(`${tmpdir()}/xopc-side-chat-ext-carry-steer-`);
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: `${stateDir}/xopc.db` });
    const driver = getExternalAgentDriver('agy');
    let attempt = 0;
    const runTurnSpy = vi.spyOn(driver, 'runTurn').mockImplementation(async (turnCtx) => {
      attempt += 1;
      if (attempt === 1) {
        turnCtx.emit({ type: 'session_bound', nativeSessionId: 'native-agy-carry', model: 'gemini-4-neon' });
        await new Promise<void>((resolve) => {
          turnCtx.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        turnCtx.emit({ type: 'turn_done', status: 'interrupted' });
        return;
      }
      turnCtx.emit({ type: 'text_delta', itemId: 'm1', delta: 'done' });
      turnCtx.emit({ type: 'text_done', itemId: 'm1', text: 'done' });
      turnCtx.emit({ type: 'turn_done', status: 'completed' });
    });
    try {
      seedTestAgentCatalog({
        agents: [
          { id: 'main', enabled: true },
          { id: 'agy-1', enabled: true, execution: { kind: 'agy', model: 'gemini-4-neon' } },
        ],
      });
      const ctx = await setup(async () => ({ ok: true }), { getWorkspacePath: () => stateDir });
      await ctx.manager.patchConfig(ctx.sideChat.id, 'tab-1', { agentId: 'agy-1' });

      const { runId } = ctx.service.submit(ctx.sideChat.id, 'tab-1', { content: 'first half' });
      await vi.waitFor(() => expect(runTurnSpy).toHaveBeenCalledTimes(1));

      await ctx.service.steer(ctx.sideChat.id, 'tab-1', {
        content: 'second half',
        clientMessageId: 'cm-agy-carry',
      });

      await vi.waitFor(() => expect(ctx.completed).toContain(`run:${runId}`));
      expect(runTurnSpy).toHaveBeenCalledTimes(2);
      const secondCall = runTurnSpy.mock.calls[1]![0];
      expect(secondCall.content).toContain('<current_user_request>\nfirst half\n\nsecond half\n</current_user_request>');
      await ctx.manager.disposeAll();
    } finally {
      runTurnSpy.mockRestore();
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it('expands @file references for external side-chat turns while keeping authored text in transcript', async () => {
    const stateDir = await mkdtemp(`${tmpdir()}/xopc-side-chat-ext-at-file-`);
    await writeFile(`${stateDir}/notes.txt`, 'important side-chat detail', 'utf8');
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: `${stateDir}/xopc.db` });
    const driver = getExternalAgentDriver('agy');
    const runTurnSpy = vi.spyOn(driver, 'runTurn').mockImplementation(async (turnCtx) => {
      turnCtx.emit({ type: 'session_bound', nativeSessionId: 'native-agy-file', model: 'gemini-4-neon' });
      turnCtx.emit({ type: 'text_done', itemId: 'm1', text: 'checked' });
      turnCtx.emit({ type: 'turn_done', status: 'completed' });
    });
    try {
      seedTestAgentCatalog({
        agents: [
          { id: 'main', enabled: true },
          { id: 'agy-1', enabled: true, execution: { kind: 'agy', model: 'gemini-4-neon' } },
        ],
      });
      const ctx = await setup(async () => ({ ok: true }), { getWorkspacePath: () => stateDir });
      await ctx.manager.patchConfig(ctx.sideChat.id, 'tab-1', { agentId: 'agy-1' });

      const { runId } = ctx.service.submit(ctx.sideChat.id, 'tab-1', {
        content: '@file:notes.txt summarize this',
      });
      await vi.waitFor(() => expect(ctx.completed).toContain(`run:${runId}`));

      const sentContent = runTurnSpy.mock.calls[0]![0].content;
      expect(sentContent).toContain('<file path="notes.txt">\nimportant side-chat detail\n</file>');
      expect(sentContent).toContain('@file:notes.txt summarize this');
      const storedUser = ctx.manager.getMessages(ctx.sideChat.id, 'tab-1')[0];
      expect(storedUser?.content).toBe('@file:notes.txt summarize this');
      await ctx.manager.disposeAll();
    } finally {
      runTurnSpy.mockRestore();
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

});
