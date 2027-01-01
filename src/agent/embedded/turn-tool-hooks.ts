import type { BrowserObservation } from '@xopcai/browser-control-contract';
import type { Agent, AgentTool } from '@earendil-works/pi-agent-core';

import { isBrowserAssistanceSuspended } from '../../browser/assistance.js';
import { isBrowserInputFormSuspended } from '../../browser/input-forms.js';
import {
  checkBrowserBeforeCall,
  checkPostBrowserBreakerBashBlock,
  createBrowserBreakerState,
  observeBrowserAfterCall,
  type BrowserBreakerState,
} from '../../browser/browser-breaker.js';
import { getExecutionAuthority } from '../../infra/execution-authority.js';
import {
  getActiveClarification,
  isClarificationSuspended,
} from '../../storage/sqlite/clarification-wait-repository.js';
import { isConnectionSuspended } from '../../storage/sqlite/connection-wait-repository.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/index.js';
import { isSecretRequestSuspended } from '../../storage/sqlite/secret-request-repository.js';
import {
  beginToolExecutionJournal,
  findCompletedToolJournalEntry,
  settleToolExecutionJournal,
} from '../../storage/sqlite/tool-execution-journal-repository.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import type { ScopedInstructionReader, WorkspaceContextSource } from '../../brain/context-source.js';
import type { BrainStorageProvider } from '../../brain/storage.types.js';
import type { ContextualLogger } from '../../utils/logger.js';
import { readWorkspaceRevision } from '../coding/workspace-revision.js';
import { isQueuedMcpAdvance } from '../mcp/setup-plan.js';
import { classifyToolSideEffect } from '../orchestration/tool-side-effect.js';
import { isNestedCodemodePolicy } from './codemode-extension.js';
import {
  allowsExecutionTool,
  resolveExecutionToolPolicy,
  type ExecutionToolPolicy,
} from './execution-tool-policy.js';
import { externalPolicyContext, getXopcToolMetadata } from './tool-metadata.js';
import {
  checkToolArgumentMarkupLeak,
  extractDeclaredToolProperties,
} from './tool-argument-guard.js';
import {
  isNormalizedToolResultError,
  recordToolLoopResultFailure,
} from '../tools/tool-loop-breaker.js';
import type { RunXopcEmbeddedTurnParams } from './types.js';

export interface TurnExecutionState {
  policyStopped: boolean;
  policyCompleted: boolean;
  policyStopReason?: string;
  quarantineReason?: string;
  recoveringModel: boolean;
  lengthRecoveryExhausted: boolean;
  browserStopped: boolean;
  browserNotice?: string;
  autoTakeoverTriggered: boolean;
  browserUsedInTurn: boolean;
  browserClosedInTurn: boolean;
  lastBrowserTarget?: 'builtin' | 'chrome';
  lastBrowserObservation?: BrowserObservation;
  lastBrowserUrl?: string;
  browserBreaker: BrowserBreakerState;
  connectionStopped: boolean;
  clarificationStopped: boolean;
  secretStopped: boolean;
  taskWaitStopped: boolean;
  sentVisibleMessage: boolean;
  readonly settledJournalToolCallIds: Set<string>;
  readonly executedToolCallIds: Set<string>;
  readonly confirmedArgumentSignatures: Set<string>;
  readonly pendingClarificationTools: Map<string, { waitId?: string; kind?: string; reason: string }>;
  readonly pendingSecretTools: Set<string>;
}

export function createTurnExecutionState(recoveringModel: boolean): TurnExecutionState {
  return {
    policyStopped: false,
    policyCompleted: false,
    recoveringModel,
    lengthRecoveryExhausted: false,
    browserStopped: false,
    autoTakeoverTriggered: false,
    browserUsedInTurn: false,
    browserClosedInTurn: false,
    browserBreaker: createBrowserBreakerState(),
    connectionStopped: false,
    clarificationStopped: false,
    secretStopped: false,
    taskWaitStopped: false,
    sentVisibleMessage: false,
    settledJournalToolCallIds: new Set<string>(),
    executedToolCallIds: new Set<string>(),
    confirmedArgumentSignatures: new Set<string>(),
    pendingClarificationTools: new Map(),
    pendingSecretTools: new Set<string>(),
  };
}

export function hasTurnSuspension(state: TurnExecutionState): boolean {
  return state.connectionStopped
    || state.clarificationStopped
    || state.secretStopped
    || state.browserStopped
    || state.taskWaitStopped;
}

export function hasTurnStopOrSuspension(state: TurnExecutionState): boolean {
  return state.policyStopped || hasTurnSuspension(state);
}

function isTaskCollaborationWaitSuspended(conversationId: string): boolean {
  if (!isXopcDatabaseOpen()) return false;
  const active = new TaskConversationRepository().resolveActiveExecutionSession(conversationId);
  if (!active?.runId) return false;
  const runs = new TaskRunRepository();
  if (runs.get(active.runId)?.status !== 'waiting') return false;
  return runs.listActiveWaits(active.taskId).some(
    (wait) => wait.taskRunId === active.runId
      && wait.kind === 'external_event'
      && typeof (wait.condition as { collaborationEntryId?: unknown } | undefined)?.collaborationEntryId === 'string',
  );
}

export interface InstallTurnToolHooksDeps {
  agent: Agent;
  conversationId: string;
  toolPolicyConversationId: string;
  runId: string;
  workspaceDir: string;
  tools: readonly AgentTool[];
  liveTools: ReadonlyMap<string, AgentTool>;
  executionToolPolicy: ExecutionToolPolicy;
  transcriptRuntime: NonNullable<RunXopcEmbeddedTurnParams['transcriptRuntime']>;
  turnPolicy: RunXopcEmbeddedTurnParams['turnPolicy'];
  recoveryReason: RunXopcEmbeddedTurnParams['recoveryReason'];
  instructions: ScopedInstructionReader;
  brainStorage?: BrainStorageProvider;
  workspaceContextSource?: WorkspaceContextSource;
  diskless?: boolean;
  turnJournalSinceMs: number;
  runAbortSignal: AbortSignal;
  state: TurnExecutionState;
  log: ContextualLogger;
}

/**
 * Installs host-level `beforeToolCall` and `afterToolCall` hooks on `session.agent`
 * while preserving pi's native hooks and codemode nesting rules.
 */
export function installTurnToolHooks(deps: InstallTurnToolHooksDeps): () => void {
  const {
    agent,
    conversationId,
    toolPolicyConversationId,
    runId,
    workspaceDir,
    tools,
    liveTools,
    executionToolPolicy,
    transcriptRuntime,
    turnPolicy,
    recoveryReason,
    instructions,
    brainStorage,
    workspaceContextSource,
    diskless,
    turnJournalSinceMs,
    runAbortSignal,
    state,
    log,
  } = deps;

  const journalEnabled = Boolean(brainStorage || isXopcDatabaseOpen()) && transcriptRuntime.persistent;

  const pauseForClarification = async (toolCallId: string) => {
    const wait = brainStorage
      ? await brainStorage.turnState.getActiveClarification(conversationId)
      : getActiveClarification(conversationId);
    const reason = wait?.kind === 'approval'
      ? 'Approval required. This operation has not executed.'
      : 'User input required. This operation has not executed.';
    state.pendingClarificationTools.set(toolCallId, { waitId: wait?.id, kind: wait?.kind, reason });
    state.clarificationStopped = true;
    return { block: true as const, terminate: true, reason };
  };
  const pauseForSecret = (toolCallId: string) => {
    const reason = 'Secret input required. This operation has not executed.';
    state.pendingSecretTools.add(toolCallId);
    state.secretStopped = true;
    return { block: true as const, terminate: true, reason };
  };

  const nativeBeforeTool = agent.beforeToolCall;
  const nativeAfterTool = agent.afterToolCall;

  const hostBeforeTool: NonNullable<typeof nativeBeforeTool> = async (context, signal) => {
    const policyContext = externalPolicyContext(context, liveTools);
    getExecutionAuthority()?.assertTool?.(policyContext.toolCall.name, policyContext.args);
    if (!allowsExecutionTool(executionToolPolicy, policyContext.toolCall.name)) {
      return { block: true, reason: 'Tool is outside this execution scope.' };
    }
    const targetTool = liveTools.get(context.toolCall.name)
      ?? agent.state.tools?.find((tool) => tool.name === context.toolCall.name);
    const argumentLeak = checkToolArgumentMarkupLeak({
      toolName: context.toolCall.name,
      args: context.args,
      declaredProperties: extractDeclaredToolProperties(targetTool?.parameters),
      confirmedSignatures: state.confirmedArgumentSignatures,
    });
    if (argumentLeak.block && argumentLeak.reason) {
      log.warn(
        {
          conversationId,
          runId,
          toolName: context.toolCall.name,
          leakKind: argumentLeak.kind,
          field: argumentLeak.field,
          swallowedField: argumentLeak.swallowedField,
        },
        `Blocked tool call due to argument markup leak (${argumentLeak.kind})`,
      );
      return { block: true, reason: argumentLeak.reason };
    }
    const currentInteraction = brainStorage
      ? await brainStorage.turnState.getInteractionPolicy(toolPolicyConversationId)
      : undefined;
    const currentToolPolicy = resolveExecutionToolPolicy(toolPolicyConversationId, currentInteraction);
    if (currentToolPolicy.revision !== executionToolPolicy.revision
      || currentToolPolicy.readOnly !== executionToolPolicy.readOnly
      || currentToolPolicy.assistantConversation !== executionToolPolicy.assistantConversation
      || currentToolPolicy.taskExecution !== executionToolPolicy.taskExecution) {
      state.policyStopped = true;
      state.policyStopReason = 'Execution identity changed during the run';
      state.quarantineReason = 'execution_identity_changed';
      return { block: true, terminate: true, reason: 'Execution identity changed. Start a new turn with the current tool policy.' };
    }
    state.browserStopped ||= isBrowserAssistanceSuspended(conversationId, runId)
      || isBrowserInputFormSuspended(conversationId, runId);
    if (state.browserStopped) return { block: true, reason: 'Waiting for the user to finish operating the browser.', terminate: true };
    if (context.toolCall.name === 'browser') {
      const args = context.args as { code?: unknown } | undefined;
      const breakerDecision = checkBrowserBeforeCall({
        conversationId,
        state: state.browserBreaker,
        code: typeof args?.code === 'string' ? args.code : undefined,
      });
      if (breakerDecision.block) {
        return { block: true, reason: breakerDecision.reason };
      }
    } else if (
      context.toolCall.name === 'exec_command'
      || context.toolCall.name === 'bash'
      || context.toolCall.name === 'shell'
    ) {
      const args = context.args as { command?: unknown; cmd?: unknown } | undefined;
      const shellCmd = typeof args?.command === 'string'
        ? args.command
        : typeof args?.cmd === 'string'
          ? args.cmd
          : '';
      if (shellCmd) {
        const bashGuard = checkPostBrowserBreakerBashBlock({
          conversationId,
          runId,
          state: state.browserBreaker,
          command: shellCmd,
        });
        if (bashGuard.block) {
          return { block: true, reason: bashGuard.reason };
        }
      }
    }
    if (state.connectionStopped) return { block: true, reason: 'Waiting for the user to connect an app.', terminate: true };
    if (state.clarificationStopped) return await pauseForClarification(context.toolCall.id);
    if (state.secretStopped) return pauseForSecret(context.toolCall.id);
    if (state.taskWaitStopped) return { block: true, reason: 'Waiting for owner response on task question.', terminate: true };

    const assistantContent = Array.isArray(context.assistantMessage?.content)
      ? context.assistantMessage.content
      : [];
    const currentToolCallIndex = assistantContent.findIndex(
      (block) => block.type === 'toolCall' && block.id === context.toolCall.id,
    );
    if (tools.some((t) => t.name === 'request_secret') && allowsExecutionTool(executionToolPolicy, 'request_secret')) {
      const firstPausingSecretIndex = assistantContent.findIndex(
        (block) =>
          block.type === 'toolCall'
          && block.name === 'request_secret'
          && (block.arguments as Record<string, unknown> | undefined)?.value === undefined,
      );
      if (firstPausingSecretIndex !== -1) {
        const firstPausingSecret = assistantContent[firstPausingSecretIndex] as { type: 'toolCall'; id: string };
        if (context.toolCall.id !== firstPausingSecret.id) {
          if (currentToolCallIndex > firstPausingSecretIndex) {
            return pauseForSecret(context.toolCall.id);
          }
          return {
            block: true,
            reason: 'Complete the secret request before executing other tools in this turn.',
          };
        }
      }
    }
    if (tools.some((t) => t.name === 'clarify') && allowsExecutionTool(executionToolPolicy, 'clarify')) {
      const firstClarifyIndex = assistantContent.findIndex(
        (block) => block.type === 'toolCall' && block.name === 'clarify',
      );
      if (firstClarifyIndex !== -1) {
        const firstClarify = assistantContent[firstClarifyIndex] as { type: 'toolCall'; id: string };
        if (context.toolCall.id !== firstClarify.id) {
          if (currentToolCallIndex > firstClarifyIndex) {
            return await pauseForClarification(context.toolCall.id);
          }
          return {
            block: true,
            reason: 'Complete the clarification request before executing other tools in this turn.',
          };
        }
      }
    }
    const decision = await turnPolicy?.beforeToolCall(policyContext, signal);
    if (decision?.block) {
      const clarificationPaused = brainStorage
        ? await brainStorage.turnState.isClarificationSuspended(conversationId, runId)
        : isClarificationSuspended(conversationId, runId);
      if (clarificationPaused) return await pauseForClarification(context.toolCall.id);
      const secretPaused = brainStorage
        ? await brainStorage.turnState.isSecretRequestSuspended(conversationId, runId)
        : isSecretRequestSuspended(conversationId, runId);
      if (secretPaused) return pauseForSecret(context.toolCall.id);
      state.policyStopped ||= decision.terminate === true;
      if (decision.terminate) state.policyStopReason = decision.reason;
      return decision;
    }
    const tool = liveTools.get(context.toolCall.name);
    const metadata = tool && getXopcToolMetadata(tool);
    const sideEffectLevel = classifyToolSideEffect(context.toolCall.name, context.args, metadata);
    const readOnly = sideEffectLevel === 'read_only';
    const repairPublication = ['acceptance_repair', 'model_failure'].includes(recoveryReason ?? '')
      && context.toolCall.name === 'publish_artifacts';
    if (state.recoveringModel && !readOnly && !repairPublication && journalEnabled) {
      const recorded = brainStorage
        ? await brainStorage.turnState.findCompletedToolJournalEntry({
            conversationId,
            transcriptId: transcriptRuntime.transcriptId,
            toolName: context.toolCall.name,
            args: context.args,
            sinceMs: turnJournalSinceMs,
          })
        : findCompletedToolJournalEntry({
            conversationId,
            transcriptId: transcriptRuntime.transcriptId,
            toolName: context.toolCall.name,
            args: context.args,
            sinceMs: turnJournalSinceMs,
          });
      if (recorded) {
        return {
          block: true,
          reason: `This operation already completed before recovery. Do not execute it again. Use its recorded result and continue the remaining work:\n${JSON.stringify(recorded.result ?? {}).slice(0, 8000)}`,
        };
      }
    }
    if (context.toolCall.name !== 'read_file') {
      const scoped = await instructions.forTool(context.toolCall.name, context.args);
      if (scoped) return { block: true, reason: `${scoped}\n\nApply these instructions, then retry the operation.` };
    }
    if (!decision?.block && journalEnabled) {
      const preWorkspaceRev = sideEffectLevel === 'reconcilable' || sideEffectLevel === 'irreversible'
        ? (workspaceContextSource?.readWorkspaceRevision
            ? await workspaceContextSource.readWorkspaceRevision(workspaceDir).catch(() => undefined)
            : diskless
              ? undefined
              : await readWorkspaceRevision(workspaceDir).catch(() => undefined))
        : undefined;
      try {
        if (brainStorage) {
          await brainStorage.turnState.beginToolExecutionJournal({
            conversationId,
            transcriptId: transcriptRuntime.transcriptId,
            runId,
            toolCallId: context.toolCall.id,
            toolName: context.toolCall.name,
            args: context.args,
            sideEffectLevel,
            preWorkspaceRev,
          });
        } else {
          beginToolExecutionJournal({
            conversationId,
            transcriptId: transcriptRuntime.transcriptId,
            runId,
            toolCallId: context.toolCall.id,
            toolName: context.toolCall.name,
            args: context.args,
            sideEffectLevel,
            preWorkspaceRev,
          });
        }
      } catch (err) {
        log.warn({ err, conversationId, runId, toolCallId: context.toolCall.id }, 'Failed to write tool execution journal start entry');
      }
    }
    return decision;
  };

  const hostAfterTool: NonNullable<typeof nativeAfterTool> = async (context, signal) => {
    state.browserStopped ||= isBrowserAssistanceSuspended(conversationId, runId)
      || isBrowserInputFormSuspended(conversationId, runId);
    const isBrowserTool = context.toolCall.name === 'browser'
      || context.toolCall.name === 'browser_request_input'
      || context.toolCall.name === 'browser_takeover';
    if (state.browserStopped && isBrowserTool) {
      const details = context.result.details as { reason?: string } | undefined;
      if (typeof details?.reason === 'string') state.browserNotice = details.reason.slice(0, 500);
    }
    let browserBreakerNote: string | undefined;
    if (isBrowserTool) {
      const args = context.args as { action?: unknown; browserTarget?: unknown; code?: unknown } | undefined;
      const action = typeof args?.action === 'string' ? args.action : undefined;
      const details = context.result.details as {
        closed?: boolean;
        kind?: string;
        url?: string;
        title?: string;
        receipt?: { observation?: BrowserObservation };
        error?: { code?: string; observation?: BrowserObservation };
      } | undefined;
      const isClosed = (action === 'close' || details?.closed === true) && !context.isError;
      if (isClosed) {
        state.browserClosedInTurn = true;
      } else {
        state.browserUsedInTurn = true;
        state.browserClosedInTurn = false;
        if (args?.browserTarget === 'builtin' || args?.browserTarget === 'chrome') {
          state.lastBrowserTarget = args.browserTarget;
        }
        const obs = details?.receipt?.observation ?? details?.error?.observation;
        if (obs) {
          state.lastBrowserObservation = obs;
          if (obs.url) state.lastBrowserUrl = obs.url;
        } else if (details?.url) {
          state.lastBrowserUrl = details.url;
        }
      }
      const textOutput = context.result.content
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
        .map((part) => part.text)
        .join('\n');
      const breakerObs = observeBrowserAfterCall(conversationId, state.browserBreaker, {
        runId,
        code: typeof args?.code === 'string' ? args.code : undefined,
        url: details?.url ?? state.lastBrowserUrl,
        title: details?.title,
        outputText: textOutput,
        isError: context.isError || details?.kind === 'browser_error' || details?.kind === 'browser_not_ready',
        errorCode: details?.error?.code,
        takeoverTriggered: state.browserStopped || details?.kind === 'browser_assistance_required',
      });
      browserBreakerNote = breakerObs.trippedNote;
    } else if (context.toolCall.name === 'delegate_subagent') {
      const args = context.args as { mode?: unknown; browserTarget?: unknown } | undefined;
      if (args?.mode === 'browser') {
        state.browserUsedInTurn = true;
        state.browserClosedInTurn = false;
        if (args.browserTarget === 'builtin' || args.browserTarget === 'chrome') {
          state.lastBrowserTarget = args.browserTarget;
        }
        const details = context.result.details as { hostFacts?: { finalUrl?: string } } | undefined;
        if (details?.hostFacts?.finalUrl) state.lastBrowserUrl = details.hostFacts.finalUrl;
      }
    }
    // A queued MCP continuation owns the visible reply and has the refreshed tool catalog.
    if (!context.isError && (context.toolCall.name === 'mcp_setup' || context.toolCall.name === 'xopc_use')) {
      state.connectionStopped ||= isQueuedMcpAdvance(context.result.details);
    }
    state.connectionStopped ||= brainStorage
      ? await brainStorage.turnState.isConnectionSuspended(conversationId, runId)
      : isConnectionSuspended(conversationId, runId);
    state.clarificationStopped ||= brainStorage
      ? await brainStorage.turnState.isClarificationSuspended(conversationId, runId)
      : isClarificationSuspended(conversationId, runId);
    state.secretStopped ||= brainStorage
      ? await brainStorage.turnState.isSecretRequestSuspended(conversationId, runId)
      : isSecretRequestSuspended(conversationId, runId);
    if (!context.isError && (context.toolCall.name === 'task_collaboration' || context.toolCall.name === 'xopc_use')) {
      state.taskWaitStopped ||= brainStorage
        ? await brainStorage.turnState.isTaskWaitSuspended(conversationId)
        : isTaskCollaborationWaitSuspended(conversationId);
    }
    const effectiveSignal = signal?.aborted ? signal : runAbortSignal;
    const scoped = effectiveSignal.aborted
      ? ''
      : context.toolCall.name === 'read_file' ? await instructions.forTool(context.toolCall.name, context.args) : '';
    const normalizedError = context.isError || isNormalizedToolResultError(context.result);
    const checked = {
      result: { ...context.result, content: [...context.result.content] },
      isError: normalizedError,
    };
    if (browserBreakerNote) checked.result.content.push({ type: 'text', text: browserBreakerNote });
    // Fallback for tools bypassing wrapToolWithProtection (e.g. native MCP/pi tools); deduplicated by toolCallId.
    if (checked.isError) {
      const errorText = checked.result.content
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
        .map((part) => part.text)
        .join('\n');
      const loopGuardNote = recordToolLoopResultFailure(
        context.toolCall.name,
        context.args,
        errorText,
        context.toolCall.id,
      );
      if (loopGuardNote) {
        checked.result.content.push({ type: 'text', text: loopGuardNote.trim() });
      }
    }
    if (scoped) checked.result.content.unshift({ type: 'text', text: scoped });
    const afterPolicyResult = await turnPolicy?.afterToolCall({
      ...externalPolicyContext(context, liveTools),
      result: checked.result,
      isError: checked.isError,
    });
    if (afterPolicyResult && typeof afterPolicyResult === 'object' && afterPolicyResult.appendText?.trim()) {
      checked.result = {
        ...checked.result,
        content: [...checked.result.content, { type: 'text', text: afterPolicyResult.appendText.trim() }],
      };
    }
    if (journalEnabled) {
      state.settledJournalToolCallIds.add(context.toolCall.id);
      try {
        const settlement = {
          conversationId,
          transcriptId: transcriptRuntime.transcriptId,
          toolCallId: context.toolCall.id,
          status: (checked.isError ? 'failed' : 'completed') as 'failed' | 'completed',
          result: checked.isError ? undefined : checked.result.content,
          error: checked.isError ? JSON.stringify(checked.result.content).slice(0, 2000) : undefined,
        };
        if (brainStorage) {
          await brainStorage.turnState.settleToolExecutionJournal(settlement);
        } else {
          settleToolExecutionJournal(settlement);
        }
      } catch (err) {
        log.warn({ err, conversationId, runId, toolCallId: context.toolCall.id }, 'Failed to settle tool execution journal entry');
      }
    }
    return { ...checked.result, isError: checked.isError };
  };

  // Keep pi's MCP readiness and result hooks alongside the per-turn host policy.
  const beforeTool: NonNullable<typeof nativeBeforeTool> = async (context, signal) => {
    const decision = await hostBeforeTool(context, signal);
    if (decision?.block || isNestedCodemodePolicy(context)) return decision;
    return await nativeBeforeTool?.(context, signal) ?? decision;
  };
  const afterTool: NonNullable<typeof nativeAfterTool> = async (context, signal) => {
    const checked = await hostAfterTool(context, signal);
    if (isNestedCodemodePolicy(context)) return checked;
    const native = await nativeAfterTool?.({
      ...context,
      result: { ...context.result, ...checked },
      isError: checked?.isError ?? context.isError,
    }, signal);
    return native ? { ...checked, ...native } : checked;
  };

  agent.beforeToolCall = beforeTool;
  agent.afterToolCall = afterTool;
  return () => {
    if (agent.beforeToolCall === beforeTool) agent.beforeToolCall = nativeBeforeTool;
    if (agent.afterToolCall === afterTool) agent.afterToolCall = nativeAfterTool;
  };
}
