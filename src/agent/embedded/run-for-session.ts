import { assertPluginMcpCallAccess, schedulePluginRuntimeAccessRefresh } from '../../extensions/agent-plugins/refresh-runtime-access.js';
import { assertProviderUsage, isProviderUsageScopeError } from '../../providers/model-usage.js';
import crypto from 'node:crypto';
import { connectionObjectiveContext } from '../context/connection-objective-context.js';
import { traceRun, startObservation, traceOperation, setTraceIdentity } from '../../observability/runtime.js';
import { voicePresentationPrompt } from '../prompt/voice-presentation.js';
import { projectVoiceHistory } from '../prompt/voice-history.js';
import { createVoiceChatPublicationTool, publishVoiceChatMessage, voiceChatPublicationInstructions } from '../../voice/realtime/chat-publication.js';
import { isNaturalVoiceDelegation } from '../../session/voice-transcript.js';
import { isXopcDatabaseOpen, getSessionMetadata } from '../../storage/sqlite/index.js';
import { findSessionInputByRunId } from '../../storage/sqlite/session-input-repository.js';
import type { AgentMessage, ThinkingLevel } from '@earendil-works/pi-agent-core';
import { parseTurnOutcome } from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import type { AgentInstanceGateway } from '../agent-instance-gateway.js';
import type { ModelManager } from '../models/index.js';
import { resolveAvailableTaskModels, resolveTurnModelRefs } from '../models/turn-candidates.js';
import type { SessionStore } from '../../session/store.js';
import type { TranscriptStoredRow } from '../../session/session-context-for-llm.js';
import { resolveAgentAbortReason } from '../orchestration/run-termination.js';
import { resolveAgentTurnTimeoutMs } from '../orchestration/run-agent-turn-with-timeout.js';
import { runWithEmbeddedExecutionSession, type EmbeddedSecretConsumer } from './execution-context.js';
import type { EmbeddedStreamEvent, RunXopcEmbeddedTurnParams, RunXopcEmbeddedTurnResult } from './types.js';
import { applyStartupContextToUserMessage } from '../reply/apply-turn-user-enrichment.js';
import { createLogger } from '../../utils/logger.js';
import { resolveModel } from '../../providers/index.js';
import { isPersonalConversation } from '../../personal-agent/repository.js';
import { assessContext, recoverContext as recoverContextUntraced } from '../memory/context-recovery.js';
import { evaluateContextBudget } from '../memory/context-budget.js';
import { resolveCompactionPolicy } from '../memory/compaction-policy.js';
import { resolveEffectiveAgentProfileForSession } from '../../config/agent-profile.js';
import { resolvePromptCachePolicy } from '../../providers/prompt-cache-plan.js';
import { AgentRunSupervisor } from '../orchestration/agent-run-supervisor.js';
import { projectTurnOutcome } from '../../session/turn-outcome-projector.js';
import { getExternalAgentDriver, getExternalConversationAgent } from '../external/index.js';
import { appendDynamicPromptSection } from '../prompt/cache-boundary.js';
import { prepareNativeMcpConfig } from '../mcp/native-mcp.js';
import { materializeNativeExternalTools } from './external-tool-discovery.js';
import { filterExecutionTools, resolveExecutionToolPolicy } from './execution-tool-policy.js';
import { getTaskContinuation, getTaskExecutionDeadline } from '../../tasks/task-continuation.js';
import { boundAutomationMcpSource, restrictAutomationMcpConfig } from '../../automations/mcp-source.js';
import { recordRsiTurnOutcome, registerRsiSkillInvocation, withRsiSkillTurn } from '../../rsi/telemetry.js';
import type { RsiSkillVersion } from '../../rsi/skill-installations.js';

const log = createLogger('EmbeddedTurnForSession');

export type RunEmbeddedForSessionParams = {
  conversationId: string;
  runId?: string;
  gatewayRunStartedMonotonic?: number;
  preparationTimings?: Record<string, number>;
  userMessage: AgentMessage;
  invokedRsiSkill?: RsiSkillVersion;
  dynamicSystemContext?: string;
  llmImages?: import('@earendil-works/pi-ai').ImageContent[];
  sessionStore: SessionStore;
  agentManager: AgentInstanceGateway;
  modelManager: ModelManager;
  thinkingOverride?: string | null;
  presentation?: 'voice';
  requireVisibleReply?: boolean;
  abortSignal?: AbortSignal;
  /** Absolute parent deadline. The turn's own timeout is capped to the remaining budget. */
  deadlineAtMs?: number;
  onEvent?: (event: EmbeddedStreamEvent) => void;
  getConfig?: () => Config | undefined;
  beforeTurn?: () => void | Promise<void>;
  afterTurn?: (userPlain: string) => void | Promise<void>;
  startupAction?: 'new' | 'reset';
  forceStartupContext?: boolean;
  applyStartupContext?: boolean;
};

export async function runEmbeddedTurnForSession(
  params: RunEmbeddedForSessionParams,
): Promise<RunXopcEmbeddedTurnResult> {
  const external = getExternalConversationAgent(params.conversationId);
  if (external) {
    const driver = getExternalAgentDriver(external.execution.kind);
    return { ok: false, retryable: false, errorMessage: `Use a Project chat to run this ${driver.label} Agent.` };
  }
  const input = { ...params, runId: params.runId ?? crypto.randomUUID() };
  return traceRun('agent.run', { conversationId: input.conversationId, runId: input.runId },
    () => withRsiSkillTurn(input.conversationId, input.runId, () => runEmbeddedTurnForSessionInner(input)), input.userMessage);
}

async function runEmbeddedTurnForSessionInner(params: RunEmbeddedForSessionParams): Promise<RunXopcEmbeddedTurnResult> {
  const { runXopcEmbeddedTurn } = await import('./run-turn.js');
  const sessionStartedAt = performance.now();
  const { conversationId, agentManager, modelManager, sessionStore, userMessage } = params;
  const personal = isPersonalConversation(conversationId);
  const idleScheduler = sessionStore.idleCompaction;
  const idleGeneration = personal ? idleScheduler.beginTurn(conversationId) : undefined;
  let idleJob: Parameters<typeof idleScheduler.endTurn>[2];
  let turnCompleted = false;
  const runId = params.runId ?? crypto.randomUUID();
  const voiceTranscriptId = params.presentation === 'voice' && isXopcDatabaseOpen() ? getSessionMetadata(conversationId)?.transcriptId : undefined;
  let voiceToolExecuted = false;
  let voiceContentPublished = false;
  const taskContinuation = getTaskContinuation(conversationId, runId);
  const config = params.getConfig?.();
  if (config) setTraceIdentity({ agentId: resolveEffectiveAgentProfileForSession(conversationId).agentId });
  const supervisor = new AgentRunSupervisor({
    timeoutMs: resolveAgentTurnTimeoutMs(config, conversationId),
    deadlineAtMs: params.deadlineAtMs ?? getTaskExecutionDeadline(conversationId, runId),
    parentSignal: params.abortSignal,
  });
  const finish = async (result: RunXopcEmbeddedTurnResult): Promise<RunXopcEmbeddedTurnResult> => {
    if (supervisor.signal.aborted) {
      const terminationReason = resolveAgentAbortReason(supervisor.signal.reason);
      result = { ...result, ok: false, retryable: false, terminationReason,
        errorMessage: terminationReason === 'deadline_exceeded'
          ? supervisor.signal.reason instanceof Error ? supervisor.signal.reason.message : 'Agent run deadline expired'
          : 'aborted' };
    }
    log.info({ conversationId, runId, phase: 'agent_run_end', ok: result.ok,
      terminationReason: result.terminationReason, stopReason: result.stopReason,
      errorMessage: result.errorMessage, hostSignalAborted: supervisor.signal.aborted,
      deadlineAtMs: supervisor.deadlineAtMs,
    }, result.ok ? 'Agent run completed' : `Agent run ended: ${result.errorMessage ?? 'unknown failure'}`);
    turnCompleted = result.ok && result.stopReason !== 'connection_required' && result.stopReason !== 'clarification_required' && result.stopReason !== 'secret_request_required' && result.stopReason !== 'phone_assistance_required' && result.stopReason !== 'browser_assistance_required';
    if (voiceTranscriptId && (isNaturalVoiceDelegation(findSessionInputByRunId(conversationId, runId))
      || (voiceToolExecuted && !voiceContentPublished))) {
      const text = result.ok ? result.lastAssistantText
        : result.terminationReason === 'user_cancelled' || result.terminationReason === 'parent_cancelled'
          ? (config?.voice?.language === 'en' ? 'The task was cancelled. Actions already completed remain in effect.' : '刚才的任务已取消，已完成的操作不会撤销。')
          : (config?.voice?.language === 'en' ? 'The task could not be completed. We can review the issue here.' : '刚才的任务未能完成，可以在这里继续处理。');
      if (text?.trim() && text.trim() !== 'NO_REPLY') {
        try {
          await publishVoiceChatMessage(sessionStore, conversationId, voiceTranscriptId, {
            text: text.length <= 16_000 ? text : `${text.slice(0, 15_900)}\n\n${config?.voice?.language === 'en' ? '[Long result excerpted.]' : '（结果较长，此处为节选。）'}`,
            publicationId: `voice-result:${runId}`, source: 'agent_result', turnId: runId,
          });
        } catch (err) { log.warn({ err, conversationId, runId }, 'Voice task result could not be shared in Chat'); }
      }
    }
    if (result.stopReason === 'connection_required' || result.stopReason === 'clarification_required' || result.stopReason === 'secret_request_required' || result.stopReason === 'phone_assistance_required' || result.stopReason === 'browser_assistance_required') return result;
    const runStatus = result.ok
      ? 'success'
      : result.terminationReason === 'user_cancelled' || result.terminationReason === 'parent_cancelled'
        || (result.errorMessage === 'aborted' && supervisor.signal.aborted)
        ? 'cancelled'
        : 'error';
    let outcome: ReturnType<typeof projectTurnOutcome> | undefined;
    try {
      const rows = await sessionStore.loadTranscriptRows(conversationId);
      const hasTurn = rows.some((source) => {
        const row = source as TranscriptStoredRow & Record<string, unknown>;
        return row.turnId === runId;
      });
      const alreadyPersisted = rows.find((source) => {
        const row = source as TranscriptStoredRow & Record<string, unknown>;
        return row.type === 'custom'
          && row.customType === 'turn_outcome'
          && parseTurnOutcome(row.data)?.turnId === runId;
      });
      if (alreadyPersisted) {
        outcome = parseTurnOutcome((alreadyPersisted as TranscriptStoredRow & { data?: unknown }).data) ?? undefined;
        return result;
      }
      if (!hasTurn) return result;

      outcome = projectTurnOutcome({
        rows,
        turnId: runId,
        runStatus,
        summary: result.errorMessage,
      });
      await sessionStore.appendTranscriptCustomEntry(conversationId, {
        customType: 'turn_outcome',
        data: outcome,
      });
      params.onEvent?.({ type: 'turn_outcome', runId, outcome });
    } catch (err) {
      log.warn({ err, conversationId, runId }, 'Turn outcome persistence failed');
    } finally {
      recordRsiTurnOutcome(conversationId, runId,
        runStatus === 'cancelled' ? 'ignored'
          : runStatus === 'error' || outcome?.status === 'failed' || outcome?.evidence.some(item => item.status === 'failed') ? 'failure'
            : outcome?.status === 'succeeded' && !result.stopReason ? 'verified_success' : 'unverified');
    }
    return result;
  };

  try {
    await params.beforeTurn?.();
    if (supervisor.signal.aborted) return await finish({ ok: false, errorMessage: 'aborted' });

    const memoryStartedAt = performance.now();
    await agentManager.ensureMemoryReadyForSession?.(conversationId);
    const memoryReadyMs = performance.now() - memoryStartedAt;
    if (supervisor.signal.aborted) return await finish({ ok: false, errorMessage: 'aborted' });

    if (config) {
      schedulePluginRuntimeAccessRefresh(config, agentManager.getResolvedWorkspaceForSession(conversationId),
        resolveEffectiveAgentProfileForSession(conversationId).agentId);
    }

    const agent = (agentManager as any).getOrCreateAgent(conversationId) as {
      state: {
        tools: RunXopcEmbeddedTurnParams['tools'];
        systemPrompt?: string;
        thinkingLevel?: ThinkingLevel;
      };
    };
    const mm = modelManager as any;
    const voiceOptions = params.presentation === 'voice' ? config?.voice?.realtime?.assistant : undefined;
    const voiceModelRef = voiceOptions?.model;
    const voiceHistoryTokens = params.presentation === 'voice' ? voiceOptions?.historyTokens ?? 4000 : undefined;
    const effective = config ? resolveEffectiveAgentProfileForSession(conversationId).config : undefined;
    const dispatchedTask = config && isXopcDatabaseOpen() && Boolean(findSessionInputByRunId(conversationId, runId)?.taskRunId);
    const { configured: configuredModelRef, selected: selectedRef, refs, useSessionModel } =
      resolveTurnModelRefs(modelManager, conversationId, effective, voiceModelRef, dispatchedTask);
    const resolvedCandidates: Array<{
      ref: string;
      model: RunXopcEmbeddedTurnParams['model'];
    }> = dispatchedTask ? await resolveAvailableTaskModels(refs, selectedRef) : [];
    if (!dispatchedTask) {
      assertProviderUsage(selectedRef.split('/')[0]!);
      try {
        const selected = useSessionModel && typeof mm.getResolvedModelForSession === 'function'
          ? mm.getResolvedModelForSession(conversationId) : resolveModel(selectedRef);
        assertProviderUsage(selected.provider, selected.baseUrl);
      } catch (error) {
        if (isProviderUsageScopeError(error)) throw error;
      }
      for (const ref of refs) {
        try {
          const resolved = useSessionModel && ref === configuredModelRef && typeof mm.getResolvedModelForSession === 'function'
            ? mm.getResolvedModelForSession(conversationId) : resolveModel(ref);
          resolvedCandidates.push({ ref, model: resolved });
        } catch (err) {
          log.warn({ err, conversationId, runId, modelRef: ref }, 'Skipping unavailable model candidate');
        }
      }
    }
    const primary = resolvedCandidates[0];
    if (!primary) throw new Error(`No available model candidates for '${configuredModelRef}'`);

    const modelRef = primary.ref;
    const model = primary.model;
    assertProviderUsage(model.provider, model.baseUrl);
    if (typeof mm.applyResolvedModel === 'function') {
      mm.applyResolvedModel(agent, model, modelRef);
    } else {
      await mm.applyModelForSession(agent, conversationId);
    }
    agentManager.setModelForSession(conversationId, modelRef);
    const source = boundAutomationMcpSource(runId, conversationId);
    const baseToolPolicy = resolveExecutionToolPolicy(conversationId);
    if (source && !baseToolPolicy.nativeMcp) throw new Error('This execution surface does not permit native MCP tools.');
    const executionToolPolicy = source ? { ...baseToolPolicy, codemode: false, externalMaterialization: false,
      revision: `${baseToolPolicy.revision}:${source.id}` } : baseToolPolicy;
    const tools = source ? [] : filterExecutionTools(executionToolPolicy, agent.state.tools);
    if (voiceTranscriptId && !isNaturalVoiceDelegation(findSessionInputByRunId(conversationId, runId))) {
      tools.push(createVoiceChatPublicationTool({ store: sessionStore, conversationId, transcriptId: voiceTranscriptId, runId,
        onPublished: () => { voiceContentPublished = true; } }));
    }
    const turnPolicy = agentManager.createAgentTurnPolicy(conversationId);
    const thinkingLevel = voiceOptions?.thinkingLevel ?? (params.thinkingOverride as ThinkingLevel | undefined) ?? agent.state.thinkingLevel;
    const spokenPrompt = params.presentation === 'voice' && personal
      ? agentManager.buildVoiceSystemPrompt?.(conversationId, modelRef, thinkingLevel) : undefined;
    const baseSystemPrompt = [spokenPrompt ?? agent.state.systemPrompt ?? '', params.presentation === 'voice' ? `${voicePresentationPrompt}\n\n${voiceChatPublicationInstructions}` : '']
      .filter(Boolean).join('\n\n');
    const systemPrompt = appendDynamicPromptSection(baseSystemPrompt,
      [params.dynamicSystemContext, connectionObjectiveContext(conversationId), source
        ? `The host pinned this automation to MCP server ${source.serverId} and tools ${JSON.stringify(source.tools.map(tool => tool.name))}. Use these exact tools for the requested read. No other external source, configuration change or local file/shell fallback is permitted. An answer without a successful pinned tool call will fail verification.` : ''].filter(Boolean).join('\n\n'));
    const idlePolicy = resolveCompactionPolicy(config);
    if (personal && idlePolicy.enabled && idlePolicy.personalIdle.enabled) {
      idleJob = async (signal, isCurrent) => {
        const messages = await sessionStore.load(conversationId);
        if (!isCurrent()) return 'stale';
        const generationStartedAt = Date.now();
        const budget = evaluateContextBudget({ messages, contextWindow: model.contextWindow ?? 128_000,
          systemPrompt, tools, reserveTokens: idlePolicy.reserveTokens,
          triggerThreshold: idlePolicy.personalIdle.triggerThreshold });
        if (budget.estimatedTokens <= budget.triggerTokens || messages.length < idlePolicy.minMessagesBeforeCompact) return 'skipped';
        const summaryModel = idlePolicy.personalIdle.model ?? idlePolicy.model ?? effective?.models.background?.primary;
        const candidate = await sessionStore.prepareCompaction(conversationId,
          summaryModel ? resolveModel(summaryModel) as typeof model : model,
          { ...idlePolicy, keepRecentTokens: idlePolicy.personalIdle.keepRecentTokens,
            summaryMaxTokens: idlePolicy.personalIdle.summaryMaxTokens,
            summaryRetries: 0, summaryTimeoutMs: idlePolicy.personalIdle.timeoutMs }, signal);
        log.info({ conversationId, phase: 'idle_generate', tokensBefore: candidate.result.tokensBefore,
          tokensAfter: candidate.result.tokensAfter, durationMs: Date.now() - generationStartedAt }, 'Idle compaction candidate generated');
        if (!candidate.result.compacted) return 'skipped';
        if (!isCurrent()) return 'stale';
        const committed = await sessionStore.commitCompaction(candidate, isCurrent);
        if (committed && isCurrent()) agentManager.removeAgent(conversationId);
        return committed ? 'committed' : 'stale';
      };
    }
    const workspaceDir = agentManager.getResolvedWorkspaceForSession(conversationId);
    if (supervisor.signal.aborted) return await finish({ ok: false, errorMessage: 'aborted' });
    if (executionToolPolicy.externalMaterialization) {
      tools.push(...await materializeNativeExternalTools({ conversationId, tools }));
      if (supervisor.signal.aborted) return await finish({ ok: false, errorMessage: 'aborted' });
    }
    const preparedMcp = config && executionToolPolicy.nativeMcp ? await prepareNativeMcpConfig(config, workspaceDir, resolveEffectiveAgentProfileForSession(conversationId).agentId) : undefined;
    if (supervisor.signal.aborted) return await finish({ ok: false, errorMessage: 'aborted' });
    if (source && !preparedMcp) throw new Error('The bound MCP source cannot be loaded.');
    const mcp = preparedMcp ? restrictAutomationMcpConfig(runId, conversationId, preparedMcp) : undefined;
    if (mcp && config) mcp.assertPluginCallAccess = origin => assertPluginMcpCallAccess(config, workspaceDir, origin);
    const promptCachePolicy = resolvePromptCachePolicy(
      config
        ? resolveEffectiveAgentProfileForSession(conversationId).config.runtime.promptCache
        : undefined,
    );
    let userMessageForTurn = userMessage;
    if (params.applyStartupContext !== false) {
      userMessageForTurn = await applyStartupContextToUserMessage({
        userMessage,
        conversationId,
        workspaceDir,
        cfg: config,
        sessionStore,
        startupAction: params.startupAction,
        force: params.forceStartupContext,
      });
      if (supervisor.signal.aborted) return await finish({ ok: false, errorMessage: 'aborted' });
    }

    try {
      await maybeAutoCompactBeforeTurn({
        voiceHistoryTokens,
        conversationId,
        sessionStore,
        agentManager,
        model,
        config,
        systemPrompt,
        userMessage: userMessageForTurn,
        tools,
        imageCount: params.llmImages?.length ?? 0,
        fallbackModels: resolvedCandidates.slice(1).map((candidate) => candidate.model),
        abortSignal: supervisor.signal,
        onEvent: params.onEvent,
      });
    } catch (err) {
      if (supervisor.signal.aborted) return await finish({ ok: false, errorMessage: 'aborted' });
      throw err;
    }
    if (supervisor.signal.aborted) return await finish({ ok: false, errorMessage: 'aborted' });

    log.info(
      {
        conversationId,
        runId,
        configuredModelRef,
        primaryModelRef: modelRef,
        candidateModelRefs: resolvedCandidates.map((candidate) => candidate.ref),
      },
      'Agent model fallback candidates resolved',
    );

    let lastResult: RunXopcEmbeddedTurnResult | undefined;
    let lastError: unknown;
    let resumeLastUserMessage = false;
    const primaryModelRef = modelRef;

    for (let i = 0; i < resolvedCandidates.length; i++) {
      const candidate = resolvedCandidates[i]!;
      const candidateModelRef = candidate.ref;
      const isFallbackAttempt = i > 0;
      const candidateModel = candidate.model;
      const hasNextCandidate = i + 1 < resolvedCandidates.length;
      const attemptPlan = supervisor.planModelAttempt(isFallbackAttempt);
      if (attemptPlan.ok === false) {
        lastResult = { ok: false, errorMessage: attemptPlan.reason };
        break;
      }
      const rowsBeforeAttempt = hasNextCandidate
        ? await sessionStore.loadTranscriptRows(conversationId)
        : undefined;

      if (isFallbackAttempt) {
        if (typeof mm.applyResolvedModel === 'function') mm.applyResolvedModel(agent, candidateModel, candidateModelRef);
        agentManager.setModelForSession(conversationId, candidateModelRef);
      }

      if (isFallbackAttempt) {
        params.onEvent?.({ type: 'progress', runId, stage: 'model_fallback',
          message: 'Trying a configured fallback model' });
        log.info(
          {
            conversationId,
            runId,
            primaryModelRef,
            fallbackModelRef: candidateModelRef,
            attempt: i + 1,
            total: resolvedCandidates.length,
          },
          'Agent model fallback started',
        );
      }

      const attempt = startObservation(isFallbackAttempt ? 'model.fallback' : 'model.attempt', 'span');
      attempt.update({ 'xopc.attempt': i + 1, 'gen_ai.request.model': candidateModel.id, 'gen_ai.system': candidateModel.provider, 'xopc.fallback': isFallbackAttempt, 'xopc.fallbackReason': lastResult?.errorMessage ?? '' });
      try {
        if (i === 0 && params.invokedRsiSkill) registerRsiSkillInvocation(params.invokedRsiSkill);
        const turnResult = await attempt.run(() => runWithEmbeddedExecutionSession(
          conversationId,
          () => runXopcEmbeddedTurn({
            conversationId,
            verifyChanges: config ? resolveEffectiveAgentProfileForSession(conversationId).agentId === 'coder' : false,
            runId,
            gatewayRunStartedMonotonic: params.gatewayRunStartedMonotonic,
            preparationTimings: {
              ...params.preparationTimings,
              memoryReadyMs,
              sessionPreparationMs: performance.now() - sessionStartedAt,
            },
            userMessage: userMessageForTurn,
            images: params.llmImages,
            model: candidateModel,
            modelRef: candidateModelRef,
            tools,
            systemPrompt,
            thinkingLevel,
            voiceHistoryTokens,
            codemode: config && executionToolPolicy.codemode
              ? resolveEffectiveAgentProfileForSession(conversationId).config.runtime.codemode : undefined,
            mcp,
            promptCachePolicy,
            compactionPolicy: resolveCompactionPolicy(config),
            workspaceDir,
            isWorkspaceTrusted: agentManager.isProjectWorkspaceTrusted?.bind(agentManager),
            sessionStore,
            timeoutMs: attemptPlan.timeoutMs,
            turnPolicy,
            abortSignal: supervisor.signal,
            onEvent: event => {
              if (event.type === 'tool_execution_end' && event.toolName !== 'chat_publish') voiceToolExecuted = true;
              if (event.type === 'error') {
                log.warn({ conversationId, runId, modelRef: candidateModelRef, errorMessage: event.content }, 'Model attempt failed');
                return;
              }
              params.onEvent?.(event);
            },
            onAgentEvent: (event) => agentManager.emitRuntimeEvent(conversationId, event),
            resumeLastUserMessage,
            recoveryMessage: taskContinuation?.message,
            recoveryReason: taskContinuation?.reason,
            requireVisibleReply: params.requireVisibleReply,
          }),
          runId,
          { consumeSecretRef: (agentManager as { getSecretRefConsumer?: () => EmbeddedSecretConsumer | undefined }).getSecretRefConsumer?.() },
        ));
        attempt.finish(turnResult.ok ? 'success' : 'error', turnResult.errorMessage);

        if (turnResult.ok) {
          if (isFallbackAttempt) {
            log.info(
              {
                conversationId,
                runId,
                primaryModelRef,
                fallbackModelRef: candidateModelRef,
                attempt: i + 1,
                total: resolvedCandidates.length,
              },
              'Agent model fallback succeeded',
            );
          }
          return await finish(turnResult);
        }

        lastResult = turnResult;
        if (isProviderUsageScopeError(turnResult.errorMessage)) return await finish({ ...turnResult, retryable: false });
        if (supervisor.signal.aborted || turnResult.retryable === false) break;
        log.warn(
          {
            conversationId,
            runId,
            modelRef: candidateModelRef,
            attempt: i + 1,
            total: resolvedCandidates.length,
            hasNextCandidate,
            errorMessage: turnResult.errorMessage,
          },
          hasNextCandidate
            ? 'Agent model turn failed, trying fallback'
            : 'Agent model turn failed, no fallback remains',
        );
      } catch (err) {
        attempt.finish('error', err instanceof Error ? err.message : String(err));
        if (isProviderUsageScopeError(err)) return await finish({ ok: false, retryable: false, errorMessage: err instanceof Error ? err.message : String(err) });
        lastError = err;
        if (err instanceof DOMException && err.name === 'AbortError') {
          await finish({ ok: false, errorMessage: 'aborted' });
          throw err;
        }
        log.warn(
          { err, conversationId, runId, modelRef: candidateModelRef, attempt: i + 1, total: resolvedCandidates.length, hasNextCandidate },
          hasNextCandidate
            ? 'Agent model call threw, trying fallback'
            : 'Agent model call threw, no fallback remains',
        );
      }

      if (hasNextCandidate && rowsBeforeAttempt) {
        const preparation = await sessionStore.prepareModelFallback(conversationId, rowsBeforeAttempt,
          { resumeTaskContinuation: Boolean(taskContinuation?.message) });
        if (preparation === 'unsafe') {
          log.warn(
            { conversationId, runId, modelRef: candidateModelRef, attempt: i + 1 },
            'Agent model fallback skipped because the failed attempt changed the transcript',
          );
          break;
        }
        resumeLastUserMessage = preparation === 'resume';
      }
    }

    if (lastResult) return await finish(lastResult);
    if (lastError != null) {
      const result = await finish({
        ok: false,
        errorMessage: lastError instanceof Error ? lastError.message : String(lastError),
      });
      if (lastError instanceof Error) throw lastError;
      throw new Error(result.errorMessage);
    }
    return await finish({ ok: false, errorMessage: 'No model candidates available' });
  } finally {
    supervisor.dispose();
    if (idleGeneration !== undefined) {
      const policy = resolveCompactionPolicy(config);
      idleScheduler.endTurn(conversationId, idleGeneration, turnCompleted ? idleJob : undefined, policy.personalIdle);
    }
  }
}

// ---------------------------------------------------------------------------
// Pre-turn automatic compaction
// ---------------------------------------------------------------------------

async function maybeAutoCompactBeforeTurn(opts: {
  voiceHistoryTokens?: number;
  conversationId: string;
  sessionStore: SessionStore;
  agentManager: AgentInstanceGateway;
  model: RunXopcEmbeddedTurnParams['model'];
  config: Config | undefined;
  systemPrompt: string;
  userMessage: AgentMessage;
  tools: RunXopcEmbeddedTurnParams['tools'];
  imageCount: number;
  fallbackModels: RunXopcEmbeddedTurnParams['model'][];
  abortSignal?: AbortSignal;
  onEvent?: (event: EmbeddedStreamEvent) => void;
}): Promise<void> {
  const {
    conversationId,
    sessionStore,
    agentManager,
    model,
    config,
    systemPrompt,
    userMessage,
    tools,
    imageCount,
    fallbackModels,
    abortSignal,
    onEvent,
  } = opts;
  const policy = resolveCompactionPolicy(config);

  if (opts.voiceHistoryTokens) {
    const messages = await sessionStore.load(conversationId);
    const projected = projectVoiceHistory([...messages, userMessage], opts.voiceHistoryTokens, userMessage.timestamp);
    const assessed = assessContext({ messages: projected.messages, contextWindow: model.contextWindow ?? 128_000,
      systemPrompt, tools, imageCount, reserveTokens: policy.reserveTokens,
      minToolResultKeepChars: policy.minToolResultKeepChars }, policy.maxActiveTranscriptBytes);
    if (assessed.fits) return;
  }

  if (policy.enabled && policy.personalIdle.enabled && isPersonalConversation(conversationId)) {
    const messages = await sessionStore.load(conversationId);
    const assessed = assessContext({ messages, contextWindow: model.contextWindow ?? 128_000,
      systemPrompt, currentUserMessage: userMessage, tools, imageCount,
      reserveTokens: policy.reserveTokens, minToolResultKeepChars: policy.minToolResultKeepChars },
      policy.maxActiveTranscriptBytes);
    if (assessed.fits) return;
  }

  let started = false;
  const recoveryStartedAt = Date.now();
  try {
    const recovered = await recoverContext({
      conversationId,
      policy,
      budget: {
        contextWindow: model.contextWindow ?? 128_000, systemPrompt,
        currentUserMessage: userMessage, tools, imageCount,
        triggerThreshold: policy.triggerThreshold, reserveTokens: policy.reserveTokens,
        minToolResultKeepChars: policy.minToolResultKeepChars,
      },
      summaryModel: () => policy.model ? resolveModel(policy.model) as typeof model : model,
      fallbackModels: policy.model ? [model, ...fallbackModels] : fallbackModels,
      signal: abortSignal,
      transcript: {
        loadMessages: () => sessionStore.load(conversationId),
        compact: (...args) => {
          if (!started) {
            started = true;
            onEvent?.({ type: 'compaction', status: 'started' });
          }
          return sessionStore.compact(conversationId, ...args);
        },
      },
      onCompacted: () => agentManager.removeAgent(conversationId),
    });
    if (recovered.status === 'compacted' && recovered.result) {
      const result = recovered.result;
      onEvent?.({ type: 'compaction', status: 'completed', tokensBefore: result.tokensBefore,
        tokensAfter: result.tokensAfter, summary: result.summary.slice(0, 200) });
    } else if (started) onEvent?.({ type: 'compaction', status: 'skipped' });
  } catch (err) {
    log.warn({ err, conversationId }, 'Pre-turn context recovery failed');
    if (started) onEvent?.({ type: 'compaction', status: 'skipped' });
    throw err;
  } finally {
    if (started) log.info({ conversationId, phase: 'foreground_compaction',
      durationMs: Date.now() - recoveryStartedAt }, 'Foreground compaction wait finished');
  }
}

async function recoverContext(...args: Parameters<typeof recoverContextUntraced>) {
  return traceOperation('context.compaction', () => recoverContextUntraced(...args));
}
