import { projectBrowserActivityDetails } from '@xopcai/gateway-contract';
import { randomUUID } from 'node:crypto';

import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { BuildChildToolsOptions } from '../child-agent-factory.js';
import { getEmbeddedExecutionRunId, getEmbeddedExecutionSession, runWithEmbeddedExecutionSession } from '../embedded/execution-context.js';
import { getEmbeddedCommandYieldSignal } from '../embedded/runs.js';
import { asyncHandleRegistry, type AsyncHandleRegistry, type AsyncHandleStatus } from '../async-handles/registry.js';
import { InMemoryTranscriptRuntime } from '../embedded/transcript-runtime.js';
import { EXTERNAL_TOOL_NAMES } from '../external-tools/index.js';
import { LocalWorktreeManager } from '../../execution-environments/local-worktree-manager.js';
import { SessionEnvironmentService } from '../../execution-environments/session-environment-service.js';
import { inspectGitRepository, runGit } from '../../execution-environments/git.js';
import { DELEGATION_CAPABILITIES, DELEGATION_TOOL_CAPABILITIES, resolveDelegationTools, protectDelegatedTool, type DelegationMode } from './delegation-policy.js';
import { formatBrowserHostFacts, type BrowserHostFacts } from '../../browser/host-facts.js';
import type { BrowserRuntimeProfile } from '../../browser/runtime/browser-profile.js';
import type { BrowserPreferredTarget } from '../../browser/engine/browser-session-manager.js';
import { browserDelegateContext, browserSubagentRegistry } from '../../browser/subagent-registry.js';
import type { AgentTurnPolicy } from '../orchestration/agent-turn-policy.js';
import { getDelegationScope } from '../orchestration/delegation-scope.js';
import { resolveAgentAbortReason } from '../orchestration/run-termination.js';
import { DELEGATION_BUDGETS, type DelegationBudgetTier } from '../orchestration/delegation-budget.js';

export const DEFAULT_DELEGATE_TOOLS = resolveDelegationTools(Object.keys(DELEGATION_TOOL_CAPABILITIES), 'general').granted;
export const DELEGATE_SUBAGENT_TOOL_ID = 'delegate_subagent';

/** Tools never passed to a delegated sub-agent (even if requested). */
export const DELEGATE_BLOCKED_TOOLS = new Set([
  'delegate_task',
  DELEGATE_SUBAGENT_TOOL_ID,
  'clarify',
  'request_secret',
  'send_message',
  'send_media',
  'create_share',
  'automation',
  'chat_schedule',
  'follow_up',
  'inbox',
  'xopc_settings',
  'xopc_agent',
  'mcp_setup',
  'skill_manage',
  EXTERNAL_TOOL_NAMES.requireConnection,
  EXTERNAL_TOOL_NAMES.updateConnectionObjective,
  'wait_async',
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
  resumeId: Type.Optional(Type.String({ format: 'uuid', description: 'Resume an idle browser subagent session.' })),
  context: Type.Optional(Type.String()),
  mode: Type.Optional(Type.Unsafe<DelegationMode>(Type.String({ enum: ['general', 'readonly', 'browser', 'coding'] }))),
  browserTarget: Type.Optional(Type.Unsafe<'auto' | 'builtin' | 'chrome'>(Type.String({ enum: ['auto', 'builtin', 'chrome'] }))),
  capabilities: Type.Optional(Type.Array(Type.Unsafe<(typeof DELEGATION_CAPABILITIES)[number]>(Type.String({ enum: [...DELEGATION_CAPABILITIES] })))),
  toolset: Type.Optional(Type.Array(Type.String())),
  maxIterations: Type.Optional(Type.Integer({ minimum: 1, maximum: 80 })),
  budgetTier: Type.Optional(Type.Unsafe<DelegationBudgetTier>(Type.String({ enum: Object.keys(DELEGATION_BUDGETS) }))),
  background: Type.Optional(Type.Boolean({ description: 'Run async and return handleId (wait via wait_async).' })),
});

export function delegateToolNames(mode: DelegationMode, requested?: string[]): string[] {
  return resolveDelegationTools(Object.keys(DELEGATION_TOOL_CAPABILITIES), mode, requested).granted;
}

export function createDelegateTool(deps: DelegateToolDeps): AgentTool {
  return {
    name: DELEGATE_SUBAGENT_TOOL_ID, label: 'Delegate to a sub-agent', parameters: DelegateTaskSchema,
    description: 'Spawn an ephemeral isolated sub-agent (pass context explicitly). Profiles: general (default: local/web/knowledge/external read), readonly (local/knowledge read-only), browser (isolated live browser), coding (isolated Git worktree via worktree_delivery). Parallel-safe; background:true returns handleId; resume browser sessions via resumeId.',
    supportsParallel: true, mutatesWorkspace: false, mutationScope: 'none', idempotent: false, timeoutMs: DELEGATION_BUDGETS.deep.timeoutMs + 30_000,
    async execute(_id: string, input: Static<typeof DelegateTaskSchema>, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const mode = (input.mode ?? 'general') as DelegationMode;
      if (input.resumeId && mode !== 'browser') {
        throw new Error('resumeId is only supported for browser');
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
      if (mode === 'coding') {
        if (!parentConversationId) throw new Error('Coding delegation requires a project session');
        const parent = new SessionEnvironmentService().get(parentConversationId);
        if (!parent?.projectId) throw new Error('Attach this session to a project before coding delegation');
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
      const authorizeToolCall = scope?.authorizeToolCall ?? deps.createParentPolicy?.().beforeToolCall;
      if (!tools.length) return { content: [{ type: 'text', text: JSON.stringify({ error: 'No permitted tools in the requested delegation', ...access }) }],
        details: { status: 'failed', stopReason: 'parent_policy', mode, grantedTools: tools, rejectedTools: access.rejected } };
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
        childSignal.throwIfAborted();
        let child: ReturnType<typeof createDelegateChildHandle> | undefined;
        let result: Awaited<ReturnType<ReturnType<typeof createDelegateChildHandle>['run']>>;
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
            workspace, goal: input.goal,
            context: [input.context, browserResumeHint].filter(Boolean).join('\n\n') || undefined,
            requesterConversationId: parentConversationId, allowedToolNames: tools,
            budgetTier: effectiveBudgetTier,
            maxIterations: effectiveMaxIterations, model, bus: deps.bus,
            getConfig: deps.getConfig, toolExecutorConfig: deps.toolExecutorConfig,
            authorizeToolCall,
            buildChildTools: opts => {
              const local = mode === 'coding' ? new Map(deps.buildChildTools(opts).map(tool => [tool.name, tool])) : undefined;
              const rebound = new Set(['read_file', 'grep', 'find', 'list_dir', 'write_file', 'apply_patch', 'exec_command']);
              return parentTools.flatMap(tool => {
                const candidate = local && rebound.has(tool.name) ? local.get(tool.name) : tool;
                if (!candidate) return [];
                if (candidate.name === 'browser' && parentConversationId && browserParentRunId) {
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
            verifyChanges: mode === 'coding',
          });

          childSignal.addEventListener('abort', abort, { once: true });
          if (childSignal.aborted) abort();
          result = await child.run();
        } catch (error) {
          const stopReason = childSignal.aborted ? resolveAgentAbortReason(childSignal.reason) : 'runtime_error';
          const status = stopReason === 'deadline_exceeded' ? 'partial' : childSignal.aborted ? 'cancelled' : 'failed';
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
            ...(environmentId ? { environmentId, workspace } : {}),
            ...(hasUnanswered && executionSnapshot ? { unansweredSnapshot: { stopReason, ...executionSnapshot } } : {}),
          } };
        } finally { childSignal.removeEventListener('abort', abort); }
        const patch = mode === 'coding' ? await runGit(workspace, ['diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD']).catch(() => '') : undefined;
        const hostFacts = mode === 'browser' && parentConversationId
          ? deps.getBrowserHostFacts?.(parentConversationId, browserTarget)
          : undefined;
        const browserDetails = mode === 'browser' ? result.messages.flatMap(message => {
          if (message.role !== 'toolResult' || message.toolName !== 'browser') return [];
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
          browserArtifacts.length
            ? `Saved browser screenshots: ${browserArtifacts.map(file => `${JSON.stringify(file.title)} (${file.uri ?? file.artifactId})`).join(', ')}`
            : '',
          result.browserAssistance
            ? `Browser takeover requested (${result.browserAssistance.waitId}): ${result.browserAssistance.reason}. Inform the user to complete this step in the live browser tab and pause instead of retrying. Once the user confirms completion, resume with mode="browser" and resumeId="${browserChildId}".`
            : '',
          mode === 'browser' && browserChildId && !result.browserAssistance
            ? `Browser subagent session ${browserChildId} is idle and resumable. Pass resumeId="${browserChildId}" with mode="browser" to continue in the same open browser tab for follow-up actions.`
            : '',
          `Budget (${result.budget.tier}): ${JSON.stringify({ stopReason: result.stopReason, usage: result.budget.usage, limits: result.budget.limits, handoffRequested: result.handoff.requested })}`,
          access.rejected.length ? `Rejected tools: ${JSON.stringify(access.rejected)}` : '',
          environmentId
            ? `Changes retained in ${workspace} (environment ${environmentId}).${dirtyBase ? ` Note: worktree branched from HEAD (${baseSha?.slice(0, 12) ?? 'HEAD'}); uncommitted edits in the parent checkout were not copied.` : ''} Use worktree_delivery(action="inspect"|"apply"|"discard", environmentId="${environmentId}") to review, integrate, or clean up, then verify the parent workspace.`
            : '',
          patch ? `Patch preview:\n${patch.slice(0, 30_000)}` : '',
        ].filter(Boolean).join('\n\n') }], details: {
          status: result.status, mode, summary: result.summary,
          grantedTools: tools, rejectedTools: access.rejected,
          iterations: result.budget.usage.toolCalls ?? 0,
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
