import { getSessionMetadata, isXopcDatabaseOpen } from '../storage/sqlite/index.js';
import { randomUUID } from 'node:crypto';
import type { AgentMessage, AgentTool, AgentToolUpdateCallback } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';

import { monitorChildRun } from './orchestration/child-run-monitor.js';
import type { Config } from '../config/schema.js';
import type { EndpointToolRuntime } from '../endpoint-tools/index.js';
import type { MessageBus } from '../infra/bus/index.js';
import { cloudCreditBudgetStopMessage, isCloudCreditBudgetExhausted } from '../providers/xopc-cloud-credit-budget.js';
import { getCloudUsageReport } from '../usage/cloud-wire.js';
import { createLogger } from '../utils/logger.js';
import { startObservation } from '../observability/runtime.js';
import { runXopcEmbeddedTurn } from './embedded/run-turn.js';
import { buildTurnContextBlock } from './turn-context/index.js';
import { evictEmbeddedSessionRunner } from './embedded/session-runner.js';
import { getXopcToolMetadata, setXopcToolMetadata } from './embedded/tool-metadata.js';
import { InMemoryTranscriptRuntime, type EmbeddedTranscriptRuntime } from './embedded/transcript-runtime.js';
import { createAgentTurnPolicy } from './orchestration/agent-turn-policy.js';
import { createPreEffectGatePolicy, resolveTaskPreEffectGateForSession } from './orchestration/pre-effect-gate-policy.js';
import { classifyToolSideEffect } from './orchestration/tool-side-effect.js';
import { createDelegationBudgetPolicy, resolveDelegationBudget, type DelegationBudgetTier, type DelegationStopReason } from './orchestration/delegation-budget.js';
import type { RunVerification } from './coding/run-verification.js';
import { buildSubagentSystemPrompt } from './prompt/subagent-context.js';
import type { BrowserRuntimeProfile } from '../browser/runtime/browser-profile.js';
import { resolveResponseLanguageForSession } from './prompt/response-language.js';
import { BrowserProgress } from './tools/browser/tool/browser-progress.js';
import { BrowserReadBudget } from './tools/browser/tool/read-budget.js';
import { buildBrowserUseSchema } from './tools/browser/tool/schemas.js';
import { withDataToolPermissions } from './tools/dataBatch.js';
import { withSearchCache } from './tools/search/cache.js';
import { createResearchCheckpointTool } from './tools/research-checkpoint-tool.js';
import type { ResearchCheckpointSink } from './orchestration/research-checkpoint.js';
import { resolveAgentAbortReason, type AgentAbortReason } from './orchestration/run-termination.js';
import { executeWithTimeout } from './lifecycle/timeout-wrapper.js';
import type { ToolExecutorConfig } from './tools/executor.js';

const log = createLogger('DelegateChild');

export interface BuildChildToolsOptions {
  workspace: string;
  bus: MessageBus;
  model: Model<Api>;
  agentId?: string;
  getConfig: () => Config | undefined;
  toolExecutorConfig?: Partial<ToolExecutorConfig>;
  endpointTools?: EndpointToolRuntime;
  conversationId: string;
}

export interface ChildModelTiming {
  durationMs: number;
  firstDeltaMs?: number;
  /** Total prompt tokens include cache reads and writes. Missing means unreported. */
  inputTokens?: number;
  cacheRead?: number;
  cacheWrite?: number;
  outputTokens?: number;
}

export interface DelegateChildProgressHooks {
  mode: 'steps' | 'full';
  /** Client-side request to assistant completion, including network time. No content is retained. */
  onModelTiming?: (timing: ChildModelTiming) => void;
  onProgress: (event: {
    type: 'tool_start' | 'tool_end' | 'iteration' | 'text_delta' | 'thinking_delta';
    toolCallId?: string;
    toolName?: string;
    args?: Record<string, unknown>;
    isError?: boolean;
    count?: number;
    max?: number;
    delta?: string;
  }) => void;
}

export interface DelegateChildHandleOptions {
  isWorkspaceTrusted?: (workspaceDir: string) => boolean | null | undefined;
  /** Host-owned completion signal, e.g. a validated structured result. */
  isComplete?: () => boolean;
  authorizeToolCall?: import('./orchestration/agent-turn-policy.js').AgentTurnPolicyOptions['authorizeToolCall'];
  workspace: string;
  goal: string;
  context?: string;
  requesterConversationId?: string;
  allowedToolNames: string[];
  maxIterations: number;
  budgetTier?: DelegationBudgetTier;
  model: Model<Api>;
  bus: MessageBus;
  agentId?: string;
  getConfig: () => Config | undefined;
  toolExecutorConfig?: Partial<ToolExecutorConfig>;
  /**
   * Construct the child agent's tool set. Injected by the caller (delegate-tool)
   * so this module does not import `tools/factory.js` (which would form a
   * factory ↔ delegate-tool ↔ child-agent-factory cycle).
   */
  buildChildTools: (opts: BuildChildToolsOptions) => AgentTool<any, any>[];
  /** Optional live progress for delegated agents. */
  progressHooks?: DelegateChildProgressHooks;
  transcriptRuntime?: EmbeddedTranscriptRuntime;
  conversationId?: string;
  timeoutMs?: number;
  verifyChanges?: boolean;
  researchCheckpoint?: ResearchCheckpointSink;
  mode?: string;
  browserProfile?: BrowserRuntimeProfile;
  /** Invoked right before each LLM model turn begins (e.g. to display an in-page Thinking... overlay). */
  onModelRequestStart?: () => void;
}

export interface DelegateChildBrowserAssistance {
  waitId: string;
  reason: string;
  browserSessionId: string;
  url: string;
}

export interface SubagentExecutionSnapshot {
  writtenFiles: string[];
  completedSideEffects: Array<{ toolName: string; summary: string }>;
}

export interface DelegateChildRunResult {
  summary: string;
  finalAnswer?: string;
  toolIterations: number;
  messages: AgentMessage[];
  status: 'success' | 'failed' | 'cancelled' | 'partial';
  stopReason: DelegationStopReason;
  budget: ReturnType<ReturnType<typeof createDelegationBudgetPolicy>['snapshot']>;
  handoff: { requested: boolean; completed: boolean; summary: string };
  verification?: Awaited<ReturnType<RunVerification['summary']>>;
  browserAssistance?: DelegateChildBrowserAssistance;
  executionSnapshot?: SubagentExecutionSnapshot;
}

export interface DelegateChildHandle {
  run(): Promise<DelegateChildRunResult>;
  abort(reason?: AgentAbortReason): void;
  getExecutionSnapshot(): SubagentExecutionSnapshot;
}

const CHILD_FILE_WRITE_TOOLS = new Set(['write_file', 'edit_file', 'patch_file', 'apply_patch']);

function extractWrittenPathsFromToolArgs(toolName: string, args: Record<string, unknown> | undefined): string[] {
  if (!args || !CHILD_FILE_WRITE_TOOLS.has(toolName)) return [];
  for (const key of ['path', 'filePath', 'file_path', 'targetPath']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return [val.trim()];
  }
  const patchText = typeof args.patch === 'string'
    ? args.patch
    : typeof args.input === 'string'
      ? args.input
      : undefined;
  if (!patchText) return [];
  const paths: string[] = [];
  for (const match of patchText.matchAll(/^\*\*\*\s+(?:Add|Update|Move to)\s*(?:File)?:\s*(.+?)\s*$/gmu)) {
    const target = match[1]?.trim();
    if (target) paths.push(target);
  }
  return paths;
}

const CHILD_SECRET_RE = /\b(?:authorization\s*[:=]\s*(?:Bearer|Basic|Token)\s+[^\s"',;}{]+|Bearer\s+[A-Za-z0-9._~+/=-]{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|(?:api[_-]?key|token|password|passwd|secret|authorization)\s*[:=]\s*["']?[^\s"',;}{]{6,})/gi;

function summarizeChildSideEffect(toolName: string, args: Record<string, unknown> | undefined): string {
  if (!args) return toolName;
  const patchPaths = (toolName === 'apply_patch' || toolName === 'patch_file')
    ? extractWrittenPathsFromToolArgs(toolName, args)
    : [];
  if (patchPaths.length > 0) {
    return `${toolName}(${patchPaths.slice(0, 4).join(', ').slice(0, 180)})`;
  }
  for (const key of ['path', 'filePath', 'file_path', 'command', 'cmd', 'url', 'target']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      const redacted = val.trim().replace(CHILD_SECRET_RE, '[REDACTED]');
      return `${toolName}(${redacted.slice(0, 180)})`;
    }
  }
  return toolName;
}

/** Leaf workers use the same execution, transcript and verification harness as foreground turns. */
export function createDelegateChildHandle(options: DelegateChildHandleOptions): DelegateChildHandle {
  const controller = new AbortController();
  const conversationId = options.conversationId ?? randomUUID();
  const runtime = options.transcriptRuntime ?? new InMemoryTranscriptRuntime({ runtimeId: conversationId, cwd: options.workspace });
  let started = false;
  const inFlightToolArgs = new Map<string, { toolName: string; args?: Record<string, unknown> }>();
  const writtenFiles = new Set<string>();
  const completedSideEffects: Array<{ toolName: string; summary: string }> = [];
  const getExecutionSnapshot = (): SubagentExecutionSnapshot => ({
    writtenFiles: [...writtenFiles],
    completedSideEffects: [...completedSideEffects],
  });
  return {
    abort: (reason = 'parent_cancelled') => { controller.abort(Object.assign(new Error(reason), { code: reason })); },
    getExecutionSnapshot,
    async run() {
      if (started) throw new Error('A child handle can only run once');
      started = true;
      controller.signal.throwIfAborted();
      const allow = new Set(options.allowedToolNames);
      const budget = createDelegationBudgetPolicy(resolveDelegationBudget(options.budgetTier, options.maxIterations, options.timeoutMs), {
        finalizeFromEvidence: options.mode === 'browser',
        isComplete: options.isComplete, authorizeToolCall: async (context, signal) =>
          options.researchCheckpoint && context.toolCall.name === 'research_checkpoint' ? undefined : options.authorizeToolCall?.(context, signal),
      });
      let tools = options.buildChildTools({ workspace: options.workspace, bus: options.bus,
        model: options.model, agentId: options.agentId, getConfig: options.getConfig,
        toolExecutorConfig: options.toolExecutorConfig,
        conversationId,
      }).filter(tool => allow.has(tool.name)).map(tool => {
        if (options.mode === 'browser' && tool.name === 'browser_use') {
          const prunedParameters = buildBrowserUseSchema({
            profile: options.browserProfile,
            compact: true,
            omitBrowserTarget: true,
          });
          const reads = new BrowserReadBudget();
          const progressMonitor = new BrowserProgress();
          const prunedTool = {
            ...tool, parameters: prunedParameters,
            async execute(...[id, args, signal, onUpdate]: Parameters<typeof tool.execute>) {
              const planned = reads.plan(args, budget.snapshot());
              const result = await tool.execute(id, planned, signal, onUpdate);
              reads.record(result);
              const { usage, limits } = budget.snapshot();
              const action = progressMonitor.record(result, usage.totalTokens / limits.maxTotalTokens);
              if (action === 'handoff') budget.requestHandoff('no_progress');
              if (action === 'review' || action === 'recover') return { ...result, content: [...result.content, {
                type: 'text' as const,
                text: action === 'review'
                  ? 'Check the requested facts against evidence already collected. If complete, answer now. Otherwise target only the missing fact or required action.'
                  : 'No new evidence in recent results. Change source, range or method to resolve the missing fact, or finish from verified evidence. Never retry a write to check it.',
              }] };
              return result;
            },
          };
          const metadata = getXopcToolMetadata(tool);
          // Browser delegation has no tool_search permission, so expose its already granted tool directly.
          if (metadata) {
            return setXopcToolMetadata(prunedTool, { ...metadata, exposure: 'direct' });
          }
          return prunedTool;
        }
        if (tool.name === 'data_batch') {
          return {
            ...tool, execute: (id: string, args: unknown, signal?: AbortSignal, onUpdate?: AgentToolUpdateCallback) =>
              withDataToolPermissions(allow, () => tool.execute(id, args, signal, onUpdate)),
          };
        }
        return tool;
      });
      if (options.researchCheckpoint) {
        const checkpointTool = createResearchCheckpointTool(options.researchCheckpoint);
        tools = [...tools.filter(tool => tool.name !== checkpointTool.name), checkpointTool];
        allow.add(checkpointTool.name);
        // Long reads cannot consume the time reserved for the handoff.
        tools = tools.map(tool => tool.name === checkpointTool.name ? tool : {
          ...tool,
          execute: async (id, args, signal, onUpdate) => {
            const remainingMs = budget.researchRemainingMs();
            if (!remainingMs) throw new Error('Research phase deadline exceeded; save findings and hand off');
            const toolController = new AbortController();
            const forwardAbort = () => toolController.abort(signal?.reason);
            if (signal?.aborted) forwardAbort();
            else signal?.addEventListener('abort', forwardAbort, { once: true });
            try {
              return await executeWithTimeout(() => tool.execute(id, args, toolController.signal, onUpdate), {
                toolName: tool.name, timeoutMs: remainingMs, signal,
                onTimeout: error => { toolController.abort(error); budget.requestHandoff('deadline_exceeded'); },
              });
            } finally { signal?.removeEventListener('abort', forwardAbort); }
          },
        });
      }
      const limit = budget.snapshot().limits.maxToolCalls;
      let handoffCompleted = false;
      let browserAssistance: DelegateChildBrowserAssistance | undefined;
      const childRunId = randomUUID();
      const parentPreEffectGate = (options.requesterConversationId
        ? resolveTaskPreEffectGateForSession(options.requesterConversationId, undefined, controller.signal)
        : undefined) ?? createPreEffectGatePolicy({
        conversationId,
        runId: childRunId,
        parentSignal: controller.signal,
      });
      const expanded = createAgentTurnPolicy({
        authorizeToolCall: async (context, signal) => {
          const { toolCall } = context;
          const creditStop = cloudCreditBudgetStopMessage();
          if (creditStop) {
            budget.stop('credit_budget', creditStop);
            return { block: true, terminate: true, reason: creditStop };
          }
          if (!allow.has(toolCall.name)) return { block: true, reason: 'Tool is outside the delegated capability set.' };
          const gateDecision = await parentPreEffectGate.beforeToolCall(context, signal);
          if (gateDecision?.block) {
            if (gateDecision.terminate) {
              budget.stop(resolveAgentAbortReason(controller.signal.reason), gateDecision.reason ?? 'Pre-effect gate blocked tool call');
            }
            return gateDecision;
          }
          return budget.policy.beforeToolCall(context, signal);
        },
      });
      let modelStartedAt: number | undefined;
      let firstDeltaMs: number | undefined;
      const policy = { ...budget.policy, beforeToolCall: expanded.beforeToolCall,
        beforeModelRequest: (signal?: AbortSignal) => {
          const creditStop = cloudCreditBudgetStopMessage();
          if (creditStop) budget.stop('credit_budget', creditStop);
          if (controller.signal.aborted) budget.stop(resolveAgentAbortReason(controller.signal.reason), 'Sub-agent cancelled');
          const stop = budget.policy.beforeModelRequest?.(signal);
          if (!stop) {
            options.onModelRequestStart?.();
            if (options.progressHooks?.onModelTiming) {
              modelStartedAt = performance.now();
              firstDeltaMs = undefined;
            }
          }
          return stop;
        },
        shouldStopAfterTurn: (context: Parameters<typeof budget.policy.shouldStopAfterTurn>[0]) => {
          const creditStop = cloudCreditBudgetStopMessage();
          if (creditStop) budget.stop('credit_budget', creditStop);
          return budget.policy.shouldStopAfterTurn(context);
        },
      };
      const childAgentId = options.agentId ?? (isXopcDatabaseOpen() && options.requesterConversationId ? getSessionMetadata(options.requesterConversationId)?.agentId : undefined);
      const childModelRef = `${options.model.provider}/${options.model.id}`;
      const monitor = monitorChildRun({ id: conversationId, parentConversationId: options.requesterConversationId, task: options.goal, workspace: options.workspace, modelRef: childModelRef, agentId: childAgentId, allowedTools: [...allow], maxIterations: options.maxIterations,
        abort: () => controller.abort(Object.assign(new Error('user_cancelled'), { code: 'user_cancelled' })) });
      const subagentObservation = startObservation(`subagent.${options.mode ?? 'research'}`, 'span', {
        conversationId,
        runId: childRunId,
        agentId: childAgentId,
      });
      subagentObservation.update({
        'xopc.subagent.mode': options.mode ?? 'research',
        'xopc.subagent.goal': options.goal.slice(0, 500),
        'xopc.subagent.childConversationId': conversationId,
        'xopc.subagent.modelRef': childModelRef,
        'xopc.subagent.allowedTools': [...allow].join(','),
        ...(options.requesterConversationId ? { 'xopc.subagent.parentConversationId': options.requesterConversationId } : {}),
      });
      try {
        const childUserMessage = { role: 'user' as const, content: options.goal, timestamp: Date.now() };
        const params: Parameters<typeof runXopcEmbeddedTurn>[0] = {
          toolPolicyConversationId: options.requesterConversationId, conversationId, runId: childRunId, workspaceDir: options.workspace,
          isWorkspaceTrusted: options.isWorkspaceTrusted,
          userMessage: childUserMessage,
          turnContextBlock: buildTurnContextBlock({
            conversationId: options.requesterConversationId ?? conversationId,
            runId: childRunId,
            userMessage: childUserMessage,
            config: options.getConfig(),
            modeOverride: 'execution',
          }),
          model: options.model, modelRef: `${options.model.provider}/${options.model.id}`,
          tools, transcriptRuntime: runtime, turnPolicy: policy, abortSignal: controller.signal,
          timeoutMs: options.researchCheckpoint ? Math.max(1, budget.researchRemainingMs()) : budget.snapshot().limits.timeoutMs,
          thinkingLevel: options.mode === 'browser' || options.mode === 'read' || options.mode === 'inspect'
            ? 'low'
            : options.mode === 'research' && options.budgetTier === 'deep'
              ? 'high'
              : 'medium',
          verifyChanges: options.verifyChanges,
          timeoutExtensionMs: options.researchCheckpoint ? () => budget.snapshot().handoffRequestStarted ? budget.remainingMs() : 0 : undefined,
          systemPrompt: buildSubagentSystemPrompt({ goal: options.goal, context: options.context,
            workspace: options.workspace, toolNames: tools.map(tool => tool.name),
            mode: options.mode,
            browserProfile: options.browserProfile,
            modelSupportsVision: Boolean(options.model.input?.includes('image')),
            responseLanguage: resolveResponseLanguageForSession(options.getConfig(), options.requesterConversationId) })
            + (options.researchCheckpoint ? '\n\nUse research_checkpoint after each verified source, before further searching. Address every requested field, including not_disclosed; keep nextSteps current. A final answer alone does not save findings.' : '')
            + `\n\nDelegation budget: ${JSON.stringify(budget.snapshot().limits)}. Tokens are cumulative across requests. Search before reading targeted chunks; continue truncated reads from their returned next position. If asked for a budget handoff, stop tools and summarize evidence, incomplete work and precise next steps.`,
          onEvent: event => {
            if (event.type === 'message_end') void runtime.loadMessages().then(messages => monitor.snapshot(messages)).catch(error => log.warn({ err: error }, 'Child transcript snapshot failed'));
            if (event.type === 'tool_execution_start') monitor.append(`\n[tool] ${event.toolName}\n`);
            if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') monitor.append(event.assistantMessageEvent.delta);
            const progress = options.progressHooks;
            if (modelStartedAt !== undefined && firstDeltaMs === undefined && event.type === 'message_update') {
              const delta = event.assistantMessageEvent;
              if ((delta?.type === 'text_delta' || delta?.type === 'thinking_delta' || delta?.type === 'toolcall_delta') && delta.delta) {
                firstDeltaMs = performance.now() - modelStartedAt;
              }
            }
            if (event.type === 'message_end' && event.message.role === 'assistant') {
              const cloud = getCloudUsageReport(event.message);
              const usage = event.message.usage;
              if (modelStartedAt !== undefined) {
                progress?.onModelTiming?.({
                  durationMs: performance.now() - modelStartedAt, firstDeltaMs,
                  ...(usage && {
                    inputTokens: cloud ? cloud.totalInputTokens : usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0),
                    cacheRead: cloud ? cloud.cacheRead : usage.cacheRead,
                    cacheWrite: cloud ? cloud.cacheWrite : usage.cacheWrite,
                    outputTokens: usage.output,
                  }),
                });
                modelStartedAt = undefined;
              }
              if (usage) {
                budget.addTokens({
                  input: usage.input,
                  output: usage.output,
                  cacheRead: cloud?.cacheRead ?? usage.cacheRead,
                  cacheWrite: cloud?.cacheWrite ?? usage.cacheWrite,
                  totalTokens: usage.totalTokens,
                });
              }
              if (budget.snapshot().handoffRequested && event.message.stopReason === 'stop'
                && event.message.content.some(item => item.type === 'text' && item.text.trim())
                && !event.message.content.some(item => item.type === 'toolCall')) handoffCompleted = true;
            }
            if (event.type === 'tool_execution_start') {
              const args = event.args && typeof event.args === 'object' && !Array.isArray(event.args)
                ? (event.args as Record<string, unknown>)
                : undefined;
              if (event.toolCallId) {
                inFlightToolArgs.set(event.toolCallId, { toolName: event.toolName, args });
              }
              progress?.onProgress({ type: 'tool_start', toolCallId: event.toolCallId, toolName: event.toolName, args });
            }
            if (event.type === 'tool_execution_end') {
              const startedCall = event.toolCallId ? inFlightToolArgs.get(event.toolCallId) : undefined;
              if (event.toolCallId) inFlightToolArgs.delete(event.toolCallId);
              if (!event.isError) {
                for (const filePath of extractWrittenPathsFromToolArgs(event.toolName, startedCall?.args)) {
                  writtenFiles.add(filePath);
                }
                if (classifyToolSideEffect(event.toolName, startedCall?.args) !== 'read_only' && completedSideEffects.length < 20) {
                  completedSideEffects.push({
                    toolName: event.toolName,
                    summary: summarizeChildSideEffect(event.toolName, startedCall?.args),
                  });
                }
              }
              if (event.toolName === 'browser_use') {
                const details = event.result.details as Record<string, unknown> | undefined;
                if (details?.kind === 'browser_assistance_required' && typeof details.waitId === 'string') {
                  browserAssistance = {
                    waitId: details.waitId,
                    reason: typeof details.reason === 'string' ? details.reason : 'Manual browser takeover required.',
                    browserSessionId: typeof details.browserSessionId === 'string' ? details.browserSessionId : '',
                    url: typeof details.url === 'string' ? details.url : '',
                  };
                  budget.stop('needs_user', browserAssistance.reason);
                }
              }
              if (options.researchCheckpoint && event.toolName !== 'research_checkpoint') {
                const excerpt = event.result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
                options.researchCheckpoint.recordEvidence({ toolCallId: event.toolCallId, runId: event.runId ?? params.runId, toolName: event.toolName,
                  isError: event.isError, excerpt, recordedAt: Date.now() });
              }
              progress?.onProgress({ type: 'tool_end', toolCallId: event.toolCallId, toolName: event.toolName, isError: event.isError });
              progress?.onProgress({ type: 'iteration', count: budget.snapshot().usage.toolCalls, max: limit });
            }
            if (progress?.mode === 'full' && event.type === 'message_update') {
              const delta = event.assistantMessageEvent;
              if (delta?.type === 'text_delta' || delta?.type === 'thinking_delta') progress.onProgress({ type: delta.type, delta: delta.delta });
            }
          },
        };
        const runResearchTurn = (turn: Parameters<typeof runXopcEmbeddedTurn>[0]) => subagentObservation.run(() =>
          options.researchCheckpoint?.recordSearch
            ? withSearchCache({
              get: key => options.researchCheckpoint!.read().searches?.find(entry => entry.key === key),
              set: entry => options.researchCheckpoint!.recordSearch!(entry),
            }, () => runXopcEmbeddedTurn(turn))
            : runXopcEmbeddedTurn(turn),
        );
        let result = await runResearchTurn(params);
        const phaseTimedOut = result.terminationReason === 'deadline_exceeded' || /timed out|deadline expired/i.test(result.errorMessage ?? '');
        // A settled research deadline leaves one fresh, tool-free summary attempt.
        if (options.researchCheckpoint && phaseTimedOut && !/did not settle/i.test(result.errorMessage ?? '')
          && !controller.signal.aborted && budget.remainingMs() > 0 && !budget.snapshot().handoffRequestStarted) {
          budget.requestHandoff('deadline_exceeded');
          result = await runResearchTurn({ ...params, runId: randomUUID(),
            tools: [], timeoutMs: Math.max(1, budget.remainingMs()), timeoutExtensionMs: undefined,
            userMessage: { role: 'user', timestamp: Date.now(), content:
              'Research time expired. Do not perform more research. Summarize saved findings, source evidence and precise unfinished steps. Do not claim completion.\n'
              + JSON.stringify(options.researchCheckpoint.read()) },
          });
        }
        const verification = runtime.openSessionManager(options.workspace).getBranch().findLast(entry => entry.type === 'custom' && entry.customType === 'coding_verification');
        const proof = verification?.type === 'custom' ? verification.data as Awaited<ReturnType<RunVerification['summary']>> : undefined;
        const unverified = options.verifyChanges && proof?.changed && (!proof.evidence.some(item => item.kind === 'check' && item.status === 'passed') || proof.evidence.some(item => item.status !== 'passed'));
        const snapshot = budget.snapshot();
        const stopReason: DelegationStopReason = controller.signal.aborted ? resolveAgentAbortReason(controller.signal.reason)
          : isCloudCreditBudgetExhausted(result.errorMessage ?? '') ? 'credit_budget'
          : /timed out|did not settle|deadline expired/i.test(result.errorMessage ?? '') ? 'deadline_exceeded'
          : (snapshot.stopReason === 'timeout' ? 'deadline_exceeded' : snapshot.stopReason) ?? (!result.ok ? result.terminationReason ?? 'runtime_error' : unverified ? 'verification' : 'completed');
        const budgetHandoff = result.stopReason === 'policy_limit'
          && ['tool_calls', 'total_tokens', 'model_turns', 'tool_failures', 'no_progress', 'timeout', 'deadline_exceeded'].includes(stopReason)
          && (!snapshot.handoffRequested || handoffCompleted);
        const messages = await runtime.loadMessages();
        const evidence = stopReason !== 'completed' && !handoffCompleted
          ? messages.filter(message => message.role === 'toolResult').slice(-3).map(message => {
            if (message.role !== 'toolResult') return '';
            const text = message.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
            return `${message.toolName}: ${text.slice(0, 1500)}`;
          }).join('\n\n') : '';
        const summary = [result.lastAssistantText, result.errorMessage, snapshot.stopMessage,
          evidence ? `Recent tool evidence (bounded excerpts; not a completion claim):\n${evidence}` : '',
          stopReason !== 'completed' ? `Delegation stopped: ${stopReason}. Treat this as a partial handoff; validate completion before continuing.` : '',
        ].filter(Boolean).join('\n\n') || '(no final response)';
        log.info({ conversationId, stopReason, budgetTier: snapshot.tier, usage: snapshot.usage,
          limits: snapshot.limits, handoffRequested: snapshot.handoffRequested, handoffCompleted }, `Delegation stopped: ${stopReason}`);
        const status = ['user_cancelled', 'parent_cancelled'].includes(stopReason) ? 'cancelled' as const
          : options.researchCheckpoint && stopReason === 'deadline_exceeded' && !/did not settle/i.test(result.errorMessage ?? '') ? 'partial' as const
          : !result.ok && !budgetHandoff ? 'failed' as const : stopReason !== 'completed' ? 'partial' as const : 'success' as const;
        monitor.snapshot(messages);
        monitor.finish(status, summary);
        subagentObservation.update({
          'xopc.subagent.stopReason': stopReason,
          'xopc.subagent.toolIterations': snapshot.usage.toolCalls,
        });
        subagentObservation.finish(status === 'failed' ? 'error' : status === 'cancelled' ? 'cancelled' : 'success', summary.slice(0, 1000));
        const executionSnapshot = getExecutionSnapshot();
        const hasExecutionSnapshot = executionSnapshot.writtenFiles.length > 0
          || executionSnapshot.completedSideEffects.length > 0;
        return { summary, finalAnswer: result.lastAssistantText, stopReason, budget: { ...snapshot, stopReason }, handoff: { requested: snapshot.handoffRequested, completed: handoffCompleted, summary },
          toolIterations: snapshot.usage.toolCalls, messages,
          status,
          ...(verification?.type === 'custom' ? { verification: verification.data as Awaited<ReturnType<RunVerification['summary']>> } : {}),
          ...(browserAssistance ? { browserAssistance } : {}),
          ...(hasExecutionSnapshot ? { executionSnapshot } : {}),
        };
      } catch (error) {
        subagentObservation.finish('error', error instanceof Error ? error.message : String(error));
        throw error;
      } finally {
        subagentObservation.finish('cancelled');
        monitor.dispose();
        evictEmbeddedSessionRunner(runtime.runtimeId, 'leaf_worker_complete');
      }
    },
  };
}
