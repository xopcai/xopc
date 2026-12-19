import { projectBrowserActivityDetails } from '@xopcai/gateway-contract';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { BuildChildToolsOptions } from '../child-agent-factory.js';
import { getEmbeddedExecutionRunId, getEmbeddedExecutionSession, runWithEmbeddedExecutionSession } from '../embedded/execution-context.js';
import { getEmbeddedCommandYieldSignal } from '../embedded/runs.js';
import { asyncHandleRegistry, type AsyncHandleRegistry, type AsyncHandleStatus } from '../async-handles/registry.js';
import { InMemoryTranscriptRuntime } from '../embedded/transcript-runtime.js';
import { EXTERNAL_TOOL_NAMES } from '../external-tools/index.js';
import { readWorkspaceRevision } from '../coding/workspace-revision.js';
import { LocalWorktreeManager } from '../../execution-environments/local-worktree-manager.js';
import { SessionEnvironmentService } from '../../execution-environments/session-environment-service.js';
import { inspectGitRepository, runGit } from '../../execution-environments/git.js';
import { DELEGATION_CAPABILITIES, DELEGATION_TOOL_CAPABILITIES, resolveDelegationTools, protectDelegatedTool, type DelegationMode } from './delegation-policy.js';
import { formatBrowserHostFacts, type BrowserHostFacts } from '../../browser/host-facts.js';
import type { BrowserRuntimeProfile } from '../../browser/runtime/browser-profile.js';
import type { BrowserPreferredTarget } from './browser/tool/schemas.js';
import { withBrowserWriteGuard } from '../../browser/runtime/write-guard.js';
import { browserDelegateContext, browserSubagentRegistry } from '../../browser/subagent-registry.js';
import type { AgentTurnPolicy } from '../orchestration/agent-turn-policy.js';
import { getDelegationScope } from '../orchestration/delegation-scope.js';
import { resolveAgentAbortReason } from '../orchestration/run-termination.js';
import { researchResumeContext, type ResearchCheckpointUpdate, type ResearchEvidence } from '../orchestration/research-checkpoint.js';
import { claimResearchCheckpoint, createResearchCheckpoint, finishResearchCheckpoint, getResearchCheckpoint, recordResearchEvidence, recordResearchSearch, saveResearchCheckpoint } from '../../storage/sqlite/research-checkpoint-repository.js';
import { DELEGATION_BUDGETS, type DelegationBudgetTier } from '../orchestration/delegation-budget.js';

export const DEFAULT_DELEGATE_TOOLS = resolveDelegationTools(Object.keys(DELEGATION_TOOL_CAPABILITIES), 'research').granted;
export const DELEGATE_SUBAGENT_TOOL_ID = 'delegate_subagent';

/** Tools never passed to a delegated sub-agent (even if requested). */
export const DELEGATE_BLOCKED_TOOLS = new Set([
  'delegate_task',
  DELEGATE_SUBAGENT_TOOL_ID,
  'clarify',
  'request_secret',
  'send_message',
  'send_media',
  'todo',
  'user_context_update',
  'knowledge_write',
  'automation',
  'skill_manage',
  'skill_install',
  EXTERNAL_TOOL_NAMES.requireConnection,
  EXTERNAL_TOOL_NAMES.updateConnectionObjective,
  'managed_job',
  'wait_async',
  'research_checkpoint',
  'worktree_delivery',
]);

const keyedMutexTails = new Map<string, Promise<void>>();
let childAgentFactoryPromise: Promise<typeof import('../child-agent-factory.js')> | undefined;

function loadChildAgentFactory() {
  return (childAgentFactoryPromise ??= import('../child-agent-factory.js'));
}

async function runWithKeyedLocks<T>(keys: readonly string[], fn: () => Promise<T>): Promise<T> {
  const uniqueKeys = [...new Set(keys)].sort();
  if (uniqueKeys.length === 0) return fn();
  const [first, ...rest] = uniqueKeys;
  const previous = keyedMutexTails.get(first) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  keyedMutexTails.set(first, current);
  await previous;
  try {
    return await runWithKeyedLocks(rest, fn);
  } finally {
    release();
    if (keyedMutexTails.get(first) === current) {
      keyedMutexTails.delete(first);
    }
  }
}

function resolveSubagentHandleStatus(details: Record<string, unknown>): Exclude<AsyncHandleStatus, 'running'> {
  const status = details.status;
  const stopReason = details.stopReason;
  if (status === 'cancelled') return 'cancelled';
  if (status === 'failed') return 'failed';
  if (stopReason === 'timeout' || stopReason === 'deadline_exceeded') return 'timed_out';
  return 'completed';
}

function summarizeHandleLabel(mode: DelegationMode, goal: string): string {
  const compact = goal.replace(/\s+/g, ' ').trim();
  const clipped = compact.length > 96 ? `${compact.slice(0, 93)}...` : compact;
  return `${mode}: ${clipped}`;
}

export interface DelegateToolDeps {
  isWorkspaceTrusted?: (workspaceDir: string) => boolean | null | undefined;
  getParentTools: () => AgentTool<any, any>[];
  createParentPolicy?: () => AgentTurnPolicy;
  workspace: string;
  getSubagentModel: (mode?: DelegationMode) => import('@earendil-works/pi-ai').Model<import('@earendil-works/pi-ai').Api>;
  beginBrowserHostAudit?: (conversationId: string, preferredTarget?: BrowserPreferredTarget) => void;
  getBrowserHostFacts?: (conversationId: string, preferredTarget?: BrowserPreferredTarget) => BrowserHostFacts | undefined;
  getBrowserProfile?: (conversationId: string, preferredTarget?: BrowserPreferredTarget) => BrowserRuntimeProfile | undefined;
  setBrowserOverlayStatus?: (
    conversationId: string,
    status: { phase: 'idle' | 'thinking' | 'acting' | 'needs_user'; label?: string; x?: number; y?: number },
    preferredTarget?: BrowserPreferredTarget,
  ) => Promise<void> | void;
  bus: import('../../infra/bus/index.js').MessageBus;
  getConfig: () => import('../../config/schema.js').Config | undefined;
  getCurrentContext?: () => { conversationId?: string; channel?: string; accountId?: string; to?: string; threadId?: string | number } | null;
  toolExecutorConfig?: Partial<import('./executor.js').ToolExecutorConfig>;
  asyncHandles?: AsyncHandleRegistry;
  /**
   * Construct the child agent's tool set. Injected by `AgentToolsFactory` so
   * the child-agent-factory module does not import `tools/factory.ts`
   * (which would form a factory ↔ delegate-tool ↔ child-agent-factory cycle).
   */
  buildChildTools: (opts: BuildChildToolsOptions) => AgentTool<any, any>[];
}

const DelegateTaskSchema = Type.Object({
  goal: Type.String({ minLength: 1, maxLength: 8000 }),
  resumeId: Type.Optional(Type.String({ format: 'uuid', description: 'Resume a saved research checkpoint (preserving the original goal) or an idle browser subagent session in the same open browser tab and transcript (e.g. after user takeover or for follow-up actions).' })),
  maxAttempts: Type.Optional(Type.Integer({ minimum: 1, maximum: 3, description: 'Research attempts in this call, including bounded automatic continuation after budget exhaustion. Default 2; cancellation, permissions and provider failures are not automatically retried.' })),
  context: Type.Optional(Type.String()),
  mode: Type.Optional(Type.Union(['inspect', 'read', 'research', 'review', 'implement', 'browser', 'custom'].map(mode => Type.Literal(mode)))),
  browserTarget: Type.Optional(Type.Union([Type.Literal('auto'), Type.Literal('builtin'), Type.Literal('chrome')], {
    description: 'For mode="browser": optional browser preference ("auto", "builtin" for Electron/managed browser, or "chrome" for the user\'s connected Chrome extension).',
  })),
  capabilities: Type.Optional(Type.Array(Type.Union(DELEGATION_CAPABILITIES.map(capability => Type.Literal(capability))), { description: 'Optional capability subset. custom requires explicit capabilities; browser mode grants isolated browser_use only (no shell or workspace access). Writes and commands require implement.' })),
  toolset: Type.Optional(Type.Array(Type.String())),
  maxIterations: Type.Optional(Type.Integer({ minimum: 1, maximum: 80 })),
  budgetTier: Type.Optional(Type.Union(Object.keys(DELEGATION_BUDGETS).map(tier => Type.Literal(tier)), {
    description: 'light: 15 calls/50k cumulative tokens/2 min; standard (default for non-browser): 30/100k/5 min; deep (default for browser): 80/350k/15 min. maxIterations overrides the call limit only. Approaching limits reserves one tool-free handoff. Cloud Credit limits still apply.',
  })),
  background: Type.Optional(Type.Boolean({
    description: 'When true, starts the sub-agent asynchronously in the background and returns a running handleId immediately. Use wait_async to wait for completion; you will also be notified automatically when it finishes.',
  })),
});

export function delegateToolNames(mode: DelegationMode, requested?: string[]): string[] {
  return resolveDelegationTools(Object.keys(DELEGATION_TOOL_CAPABILITIES), mode, requested).granted;
}

export function createDelegateTool(deps: DelegateToolDeps): AgentTool {
  return {
    name: DELEGATE_SUBAGENT_TOOL_ID, label: 'Delegate to a sub-agent', parameters: DelegateTaskSchema,
    description: 'Delegate a bounded task with a fresh context; supply relevant facts and constraints in context. Default research inherits the parent\'s local, web, knowledge, skill and approved external read tools. read/inspect/review are local read-only. browser runs an isolated browser subagent with browser_use only (no shell or workspace access), fast/browser model routing, and host-verified origin/block facts. toolset and capabilities only narrow parent access; custom requires explicit capabilities. implement requires a project Git workspace and returns changes in a separate worktree (branched from HEAD even when the parent checkout is dirty) for review and integration via worktree_delivery. Multiple independent subagents can run in parallel (browser sessions and shared resumeIds serialize automatically). Set background:true to start asynchronously and return a running handleId immediately, then continue other work or use wait_async. Foreground calls also yield to background on user steer. No nested delegation, external writes, installation or background jobs. budgetTier selects light, standard (default), or deep; token budgets sum all model requests, not context size. Research saves structured findings and source evidence durably for the current conversation. Use resumeId to continue unfinished work; maxAttempts bounds automatic budget continuation (default 2). Reports stop reason, budget usage, partial handoff and rejected tools.',
    supportsParallel: true, mutatesWorkspace: false, mutationScope: 'none', idempotent: false, timeoutMs: DELEGATION_BUDGETS.deep.timeoutMs * 3 + 30_000,
    async execute(_id: string, input: Static<typeof DelegateTaskSchema>, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const mode = (input.mode ?? 'research') as DelegationMode;
      if (input.resumeId && mode !== 'research' && mode !== 'browser') {
        throw new Error('resumeId is only supported for research and browser');
      }
      const scope = getDelegationScope();
      const parentTools = scope?.tools ?? deps.getParentTools();
      const access = resolveDelegationTools(parentTools.map(tool => tool.name), mode, input.toolset, input.capabilities);
      const tools = access.granted;
      const parentConversationId = deps.getCurrentContext?.()?.conversationId;
      const owner = parentConversationId ?? deps.workspace;
      const browserParentRunId = mode === 'browser' && parentConversationId === getEmbeddedExecutionSession()
        ? getEmbeddedExecutionRunId() : undefined;
      const resumedBrowser = mode === 'browser' && input.resumeId
        ? browserSubagentRegistry.get(input.resumeId, parentConversationId)
        : undefined;
      if (mode === 'browser' && input.resumeId && !resumedBrowser) {
        throw new Error('Browser subagent session not found or expired in this conversation');
      }
      let workspace = deps.workspace, environmentId: string | undefined, dirtyBase = false, baseSha: string | undefined;
      if (mode === 'implement') {
        if (!parentConversationId) throw new Error('Implementation delegation requires a project session');
        const parent = new SessionEnvironmentService().get(parentConversationId);
        if (!parent?.projectId) throw new Error('Attach this session to a project before implementation delegation');
        dirtyBase = (await inspectGitRepository(workspace).catch(() => undefined))?.dirty ?? false;
        const environment = await new LocalWorktreeManager().provisionManagedWorktree({
          projectId: parent.projectId,
          repositoryPath: workspace,
          allowDirtyBase: true,
        });
        workspace = environment.rootPath;
        environmentId = environment.id;
        baseSha = environment.baseSha;
      }
      const revision = mode === 'review' ? await readWorkspaceRevision(workspace) : undefined;
      const authorizeToolCall = scope?.authorizeToolCall ?? deps.createParentPolicy?.().beforeToolCall;
      let research = mode === 'research' && parentConversationId && (tools.length > 0 || input.resumeId)
        ? input.resumeId
          ? getResearchCheckpoint(input.resumeId, parentConversationId, resolve(workspace))
          : createResearchCheckpoint(parentConversationId, resolve(workspace), input.goal)
        : undefined;
      if (mode === 'research' && input.resumeId && !research) throw new Error('Research checkpoint not found in this conversation and workspace');
      if (research && research.goal !== input.goal) throw new Error('Resuming research must preserve the original goal');
      if (research?.status === 'completed') return { content: [{ type: 'text', text: research.summary + '\n' + JSON.stringify(research.checkpoint) }],
        details: { status: 'success', stopReason: 'completed', resumeId: research.id, checkpoint: research.checkpoint } };
      if (!tools.length) return { content: [{ type: 'text', text: JSON.stringify({ error: 'No permitted tools in the requested delegation', ...access }) }],
        details: { status: 'failed', stopReason: 'parent_policy', mode, grantedTools: tools, rejectedTools: access.rejected,
          ...(research ? { resumeId: research.id, checkpoint: research.checkpoint } : {}) } };
      const model = deps.getSubagentModel(mode);
      const browserChildId = mode === 'browser'
        ? (resumedBrowser?.resumeId ?? randomUUID())
        : undefined;
      const browserTranscriptRuntime = mode === 'browser'
        ? (resumedBrowser?.transcriptRuntime ?? new InMemoryTranscriptRuntime({ runtimeId: browserChildId!, cwd: workspace }))
        : undefined;
      const browserResumeHint = resumedBrowser
        ? [
            `Resuming existing browser subagent session (${resumedBrowser.resumeId}).`,
            resumedBrowser.browserSessionId ? `Active browser sessionId: ${resumedBrowser.browserSessionId}.` : '',
            resumedBrowser.lastUrl ? `Last observed URL: ${resumedBrowser.lastUrl}.` : '',
            resumedBrowser.summary ? `Prior checkpoint summary: ${resumedBrowser.summary.slice(0, 600)}` : '',
            'Reuse the already-open browser session/tab; call observe first if the user may have interacted with the live page (e.g. completed login, CAPTCHA, or payment).',
          ].filter(Boolean).join(' ')
        : undefined;
      const effectiveBudgetTier = (input.budgetTier ?? (mode === 'browser' ? 'deep' : 'standard')) as DelegationBudgetTier;
      const effectiveMaxIterations = input.maxIterations ?? (mode === 'browser' ? 30 : DELEGATION_BUDGETS[effectiveBudgetTier].maxToolCalls);
      const attemptLimit = research ? Math.min(3, Math.max(1, input.maxAttempts ?? 2)) : 1;
      const lockKeys: string[] = [];
      if (mode === 'browser') lockKeys.push(`browser:${owner}`);
      if (input.resumeId) lockKeys.push(`resume:${input.resumeId}`);

      const requestedTarget = mode === 'browser' && input.browserTarget !== 'auto' ? input.browserTarget : undefined;
      if (requestedTarget && resumedBrowser?.browserTarget && requestedTarget !== resumedBrowser.browserTarget) {
        throw new Error('Cannot switch browsers while resuming a browser task. Continue on the original target.');
      }
      const browserTarget = resumedBrowser?.browserTarget ?? requestedTarget;
      const executeLifecycle = async (childSignal: AbortSignal) => runWithKeyedLocks(lockKeys, async () => {
        if (mode === 'browser' && parentConversationId && !resumedBrowser) {
          deps.beginBrowserHostAudit?.(parentConversationId, browserTarget);
        }
        const { createDelegateChildHandle } = await loadChildAgentFactory();
        let attempt = 0;
        const attemptBudgets: Array<import('../child-agent-factory.js').DelegateChildRunResult['budget']> = [];
        let result: Awaited<ReturnType<ReturnType<typeof createDelegateChildHandle>['run']>>;
        do {
          childSignal.throwIfAborted();
          attempt++;
          if (research) research = claimResearchCheckpoint(research, DELEGATION_BUDGETS[effectiveBudgetTier].timeoutMs + 10_000);
          const claimedResearch = research;
          const checkpointSink = claimedResearch ? {
            read: () => getResearchCheckpoint(claimedResearch.id, claimedResearch.conversationId, claimedResearch.workspace)!.checkpoint,
            save: (update: ResearchCheckpointUpdate) => saveResearchCheckpoint(claimedResearch, update),
            recordEvidence: (evidence: ResearchEvidence) => recordResearchEvidence(claimedResearch, evidence),
            recordSearch: (entry: import('./search/cache.js').SearchCacheEntry) => recordResearchSearch(claimedResearch, entry),
          } : undefined;
          let child: ReturnType<typeof createDelegateChildHandle> | undefined;
          const abort = () => child?.abort(resolveAgentAbortReason(childSignal.reason));
          try {
            child = createDelegateChildHandle({
              isWorkspaceTrusted: deps.isWorkspaceTrusted,
              mode,
              browserProfile: mode === 'browser' && parentConversationId
                ? deps.getBrowserProfile?.(parentConversationId, browserTarget)
                : undefined,
              onModelRequestStart: mode === 'browser' && parentConversationId
                ? () => {
                    void Promise.resolve(
                      deps.setBrowserOverlayStatus?.(
                        parentConversationId,
                        { phase: 'thinking', label: 'Thinking...' },
                        browserTarget,
                      ),
                    ).catch(() => {});
                  }
                : undefined,
              conversationId: browserChildId,
              transcriptRuntime: browserTranscriptRuntime,
              workspace, goal: mode === 'review'
                ? `Independently review the actual changes. Inspect review_workspace and relevant source/tests. Report actionable defects with file and line evidence, severity and a concrete failure example. If there are no findings, state the checks and remaining uncertainty. Do not treat the parent's completion claim as evidence.\n\n${input.goal}` : input.goal,
              context: [input.context, browserResumeHint, research ? researchResumeContext(research.checkpoint) : undefined].filter(Boolean).join('\n\n') || undefined,
              researchCheckpoint: checkpointSink, requesterConversationId: parentConversationId, allowedToolNames: tools,
              budgetTier: effectiveBudgetTier,
              maxIterations: effectiveMaxIterations, model, bus: deps.bus,
              getConfig: deps.getConfig, toolExecutorConfig: deps.toolExecutorConfig,
              authorizeToolCall,
              buildChildTools: opts => {
                const local = mode === 'implement' ? new Map(deps.buildChildTools(opts).map(tool => [tool.name, tool])) : undefined;
                const rebound = new Set(['data_batch', 'read_file', 'grep', 'find', 'list_dir', 'review_workspace', 'code_intelligence', 'workspace_checkpoint', 'write_file', 'apply_patch', 'exec_command', 'language_diagnostics']);
                return parentTools.flatMap(tool => {
                  const candidate = local && rebound.has(tool.name) ? local.get(tool.name) : tool;
                  if (!candidate) return [];
                  if (candidate.name === 'browser_use' && parentConversationId && browserParentRunId) {
                    // Preview and durable assistance belong to the user's run, not the isolated model session.
                    const supportsVision = Boolean(model.input?.includes('image'));
                    return [{ ...candidate, execute: (id, args, toolSignal, onUpdate) => {
                      const effectiveArgs = browserTarget && args && typeof args === 'object'
                        ? { ...(args as Record<string, unknown>), browserTarget }
                        : args;
                      return browserDelegateContext.run({ resumeId: browserChildId!, browserTarget, supportsVision }, () =>
                        runWithEmbeddedExecutionSession(parentConversationId, () => candidate.execute(id, effectiveArgs, toolSignal, onUpdate), browserParentRunId));
                    } }];
                  }
                  return [protectDelegatedTool(candidate)];
                });
              },
              verifyChanges: mode === 'implement',
            });

            childSignal.addEventListener('abort', abort, { once: true });
            if (childSignal.aborted) abort();
            const runChild = child.run.bind(child);
            result = browserTranscriptRuntime ? await withBrowserWriteGuard(runChild, browserTranscriptRuntime) : await runChild();
            attemptBudgets.push(result.budget);
            if (research && checkpointSink) {
              const checkpoint = checkpointSink.read();
              if (result.status === 'success' && (!checkpoint.findings.length || checkpoint.nextSteps.length || checkpoint.findings.some(finding => finding.status === 'unverified'))) {
                result = { ...result, status: 'partial', stopReason: 'verification',
                  summary: result.summary + '\nResearch checkpoint still has unfinished work; do not claim completion.' };
              }
              finishResearchCheckpoint(research, result.status === 'success' ? 'completed' : result.status,
                result.stopReason, result.summary);
              research = getResearchCheckpoint(research.id, research.conversationId, research.workspace)!;
            }
          } catch (error) {
            const stopReason = childSignal.aborted ? resolveAgentAbortReason(childSignal.reason) : 'runtime_error';
            const status = stopReason === 'deadline_exceeded' ? 'partial' : childSignal.aborted ? 'cancelled' : 'failed';
            if (research) {
              const current = getResearchCheckpoint(research.id, research.conversationId, research.workspace);
              if (current?.leaseToken === research.leaseToken) finishResearchCheckpoint(research, status, stopReason, String(error));
              research = getResearchCheckpoint(research.id, research.conversationId, research.workspace) ?? research;
            }
            if (mode === 'browser' && parentConversationId) {
              void Promise.resolve(
                deps.setBrowserOverlayStatus?.(parentConversationId, { phase: 'idle' }, browserTarget),
              ).catch(() => {});
            }
            const executionSnapshot = child?.getExecutionSnapshot?.();
            const hasUnanswered = Boolean(
              executionSnapshot
              && (executionSnapshot.writtenFiles.length > 0 || executionSnapshot.completedSideEffects.length > 0),
            );
            const unansweredText = hasUnanswered && executionSnapshot
              ? [
                  executionSnapshot.writtenFiles.length > 0
                    ? `; written files: ${executionSnapshot.writtenFiles.join(', ')}`
                    : '',
                  executionSnapshot.completedSideEffects.length > 0
                    ? `; completed side effects: ${executionSnapshot.completedSideEffects.map((item) => item.summary).join(', ')}`
                    : '',
                ].join('')
              : '';
            return { content: [{ type: 'text' as const, text: `Delegation failed: ${String(error)}${environmentId ? `; work retained in ${workspace} (${environmentId})` : ''}${unansweredText}` }], details: {
              status, stopReason, mode,
              grantedTools: tools, rejectedTools: access.rejected,
              ...(research ? { resumeId: research.id, checkpoint: research.checkpoint } : {}),
              ...(environmentId ? { environmentId, workspace } : {}),
              ...(hasUnanswered && executionSnapshot ? { unansweredSnapshot: { stopReason, ...executionSnapshot } } : {}),
            } };
          } finally { childSignal.removeEventListener('abort', abort); }
        } while (research && attempt < attemptLimit && !childSignal.aborted && result.status === 'partial'
          && ['tool_calls', 'total_tokens', 'model_turns', 'timeout', 'deadline_exceeded'].includes(result.stopReason)
          && research.checkpoint.nextSteps.length > 0);
        const currentRevision = mode === 'review' ? await readWorkspaceRevision(workspace) : undefined;
        const stale = mode === 'review' && (!revision || revision !== currentRevision);
        const patch = mode === 'implement' ? await runGit(workspace, ['diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD']).catch(() => '') : undefined;
        const hostFacts = mode === 'browser' && parentConversationId
          ? deps.getBrowserHostFacts?.(parentConversationId, browserTarget)
          : undefined;
        const browserDetails = mode === 'browser' ? result.messages.flatMap(message => {
          if (message.role !== 'toolResult' || message.toolName !== 'browser_use') return [];
          const details = projectBrowserActivityDetails(message.details);
          return details ? [details] : [];
        }) : [];
        const browserArtifacts = [...new Map(browserDetails.flatMap(details =>
          (details.artifacts ?? []).map(file => [file.artifactId, file] as const),
        )).values()];
        const lastBrowserActivity = browserDetails.findLast(details => details.browserActivity)?.browserActivity;
        const assistance = result.browserAssistance;
        if (mode === 'browser' && parentConversationId) {
          void Promise.resolve(
            deps.setBrowserOverlayStatus?.(
              parentConversationId,
              assistance
                ? { phase: 'needs_user', label: assistance.reason }
                : { phase: 'idle' },
              browserTarget,
            ),
          ).catch(() => {});
        }
        if (mode === 'browser' && browserChildId && browserTranscriptRuntime) {
          browserSubagentRegistry.save({
            resumeId: browserChildId,
            browserTarget,
            parentConversationId,
            workspace,
            transcriptRuntime: browserTranscriptRuntime,
            browserSessionId: result.browserAssistance?.browserSessionId || hostFacts?.browserSessionId || resumedBrowser?.browserSessionId,
            lastUrl: result.browserAssistance?.url || hostFacts?.finalUrl || resumedBrowser?.lastUrl,
            summary: result.summary,
            messages: result.messages,
          });
        }
        return { content: [{ type: 'text' as const, text: [result.summary,
          hostFacts ? formatBrowserHostFacts(hostFacts) : '',
          result.browserAssistance
            ? `Browser takeover requested (${result.browserAssistance.waitId}): ${result.browserAssistance.reason}. Inform the user to complete this step in the live browser tab and pause instead of retrying. Once the user confirms completion, resume with mode="browser" and resumeId="${browserChildId}".`
            : '',
          mode === 'browser' && browserChildId && !result.browserAssistance
            ? `Browser subagent session ${browserChildId} is idle and resumable. Pass resumeId="${browserChildId}" with mode="browser" to continue in the same open browser tab for follow-up actions.`
            : '',
          research ? `Research checkpoint ${research.id}: ${JSON.stringify(research.checkpoint)}. Resume unfinished work with resumeId and the same goal.` : '',
          `Budget (${result.budget.tier}): ${JSON.stringify({ stopReason: result.stopReason, usage: result.budget.usage, limits: result.budget.limits, handoffRequested: result.handoff.requested })}`,
          stale ? 'Workspace changed or could not be fingerprinted; review findings require revalidation.' : '',
          access.rejected.length ? `Rejected tools: ${JSON.stringify(access.rejected)}` : '',
          environmentId
            ? `Changes retained in ${workspace} (environment ${environmentId}).${dirtyBase ? ` Note: worktree branched from HEAD (${baseSha?.slice(0, 12) ?? 'HEAD'}); uncommitted edits in the parent checkout were not copied.` : ''} Use worktree_delivery(action="inspect"|"apply"|"discard", environmentId="${environmentId}") to review, integrate, or clean up, then verify the parent workspace.`
            : '',
          patch ? `Patch preview:\n${patch.slice(0, 30_000)}` : '',
        ].filter(Boolean).join('\n\n') }], details: {
          status: stale && result.status === 'success' ? 'partial' : result.status, mode, summary: result.summary,
          grantedTools: tools, rejectedTools: access.rejected,
          iterations: attemptBudgets.reduce((total, budget) => total + (budget.usage.toolCalls ?? 0), 0), revision: currentRevision, reviewedRevision: revision,
          stopReason: result.stopReason, budget: result.budget, handoff: result.handoff,
          ...(hostFacts ? { hostFacts } : {}),
          ...(mode === 'browser' && browserChildId ? { resumeId: browserChildId } : {}),
          ...(lastBrowserActivity ? { browserActivity: lastBrowserActivity } : {}),
          ...(browserDetails.length ? { browserSteps: browserDetails.flatMap(details => details.browserSteps ?? []).slice(-20) } : {}),
          ...(browserArtifacts.length ? { artifacts: browserArtifacts } : {}),
          ...(assistance ? {
            browserAssistance: assistance, kind: 'browser_assistance_required',
            waitId: assistance.waitId, browserSessionId: assistance.browserSessionId,
          } : {}),
          ...(research ? { resumeId: research.id, checkpoint: research.checkpoint, attempts: attempt, totalAttempts: research.attempts, attemptBudgets } : {}),
          ...(result.verification ? { childVerification: result.verification } : {}),
          ...(result.status !== 'success' && result.executionSnapshot
            ? { unansweredSnapshot: { stopReason: result.stopReason, ...result.executionSnapshot } }
            : {}),
          ...(environmentId ? { environmentId, workspace, patchTruncated: (patch?.length ?? 0) > 30_000 } : {}),
        } };
      });

      const handles = deps.asyncHandles ?? asyncHandleRegistry();
      const childController = new AbortController();
      const attachHandle = (
        handleId: string,
        runPromise: Promise<{ content: Array<{ type: 'text'; text: string }>; details: Record<string, unknown> }>,
        yielded: boolean,
      ) => {
        const createdAtMs = Date.now();
        handles.register({
          id: handleId,
          owner,
          kind: 'subagent',
          label: summarizeHandleLabel(mode, input.goal),
          createdAtMs,
          detached: true,
          details: {
            mode,
            goal: input.goal,
            grantedTools: tools,
            ...(research ? { resumeId: research.id } : {}),
            ...(environmentId ? { environmentId, workspace } : {}),
          },
          cancel: async () => {
            childController.abort(Object.assign(new Error('user_cancelled'), { code: 'user_cancelled' }));
            await runPromise.catch(() => undefined);
            return handles.get(owner, handleId);
          },
        });
        void runPromise.then(
          (outcome) => {
            const text = outcome.content.map((block) => block.text).join('\n').trim();
            const handleStatus = resolveSubagentHandleStatus(outcome.details);
            handles.settle(owner, handleId, {
              status: handleStatus,
              summary: text,
              ...(handleStatus === 'failed' ? { error: text || 'Sub-agent failed' } : {}),
              details: { ...outcome.details, handleId, mode, goal: input.goal },
            });
          },
          (error) => {
            const errorText = error instanceof Error ? error.message : String(error);
            const cancelled = childController.signal.aborted;
            handles.settle(owner, handleId, {
              status: cancelled ? 'cancelled' : 'failed',
              summary: `Sub-agent ${cancelled ? 'cancelled' : 'failed'}: ${errorText}`,
              ...(cancelled ? {} : { error: errorText }),
              details: { status: cancelled ? 'cancelled' : 'failed', mode, goal: input.goal, handleId },
            });
          },
        );
        return {
          content: [{
            type: 'text' as const,
            text: [
              yielded
                ? `Sub-agent yielded to background on user steer (handleId: ${handleId}, mode: ${mode}).`
                : `Sub-agent started in background (handleId: ${handleId}, mode: ${mode}).`,
              research ? `Research checkpoint: ${research.id}.` : '',
              'Continue other work or call wait_async to wait for completion. You will also be notified automatically when it finishes.',
            ].filter(Boolean).join(' '),
          }],
          details: {
            status: 'running',
            handleId,
            kind: 'subagent',
            ...(yielded ? { yielded: true } : {}),
            mode,
            goal: input.goal,
            grantedTools: tools,
            rejectedTools: access.rejected,
            ...(research ? { resumeId: research.id } : {}),
            ...(environmentId ? { environmentId, workspace } : {}),
          },
        };
      };

      if (input.background) {
        const handleId = randomUUID();
        const runPromise = executeLifecycle(childController.signal);
        return attachHandle(handleId, runPromise, false);
      }

      const forwardParentAbort = () => childController.abort(signal?.reason);
      signal?.addEventListener('abort', forwardParentAbort, { once: true });
      if (signal?.aborted) forwardParentAbort();

      const runPromise = executeLifecycle(childController.signal);
      const yieldSignal = getEmbeddedCommandYieldSignal();
      if (!yieldSignal) {
        try {
          return await runPromise;
        } finally {
          signal?.removeEventListener('abort', forwardParentAbort);
        }
      }

      let yielded = false;
      let onYield: (() => void) | undefined;
      try {
        const outcome = await Promise.race([
          runPromise.then((res) => ({ kind: 'done' as const, res })),
          new Promise<{ kind: 'yield' }>((resolve) => {
            onYield = () => {
              if (!signal?.aborted) {
                yielded = true;
                resolve({ kind: 'yield' });
              }
            };
            if (yieldSignal.aborted) onYield();
            else yieldSignal.addEventListener('abort', onYield, { once: true });
          }),
        ]);
        if (outcome.kind === 'yield') {
          signal?.removeEventListener('abort', forwardParentAbort);
          return attachHandle(randomUUID(), runPromise, true);
        }
        return outcome.res;
      } finally {
        if (onYield) yieldSignal.removeEventListener('abort', onYield);
        if (!yielded) signal?.removeEventListener('abort', forwardParentAbort);
      }
    },
  } as AgentTool;
}
