import type { AgentMessage } from '@earendil-works/pi-agent-core';

import type { Config } from '../../config/schema.js';
import type { KnowledgeReadPolicy } from '../../knowledge-memory/index.js';
import {
  DEFAULT_SIDECAR_FIRST_REQUEST_WAIT_MS,
  getMemoryFileStore,
  MemorySidecarCache,
  type Tier1RecallItem,
} from '../../memory-store/index.js';
import { deepenExecutionContext, type RecallQueryPlanner } from './deep-recall.js';
import type { SessionStore } from '../../session/store.js';
import { assembleTaskContext } from '../../tasks/task-context-assembler.js';
import { extractProfileAgentId } from '../../config/agent-profile.js';
import { recordExecutionContext } from './audit.js';
import { forgottenHistoryEntries, projectUnadmittedForgottenFields } from '../../memory-learning/forgotten-history.js';
import { stripUserMessageForDisplay } from '@xopcai/gateway-contract';
import { extractAgentUserPlainText } from '../memory/user-message-text.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import {
  buildExecutionContext,
  fitExecutionContextToChars,
  type ExecutionContext,
} from './execution-context.js';

export interface ExecutionContextPlan {
  traceId: string;
  stableSystemContext?: string;
  dynamicSystemContext?: string;
  executionContext?: ExecutionContext;
  markdownRecallItems?: Tier1RecallItem[];
  estimatedTokens: number;
  contextChars: number;
  contextItemCount: number;
}

export interface ExecutionContextCoordinatorOptions {
  getConfig: () => Config | undefined;
  getSessionStore?: () => SessionStore;
  planRecallQueries?: (conversationId: string) => RecallQueryPlanner;
  getAccessForSession: (conversationId: string) => {
    userModel: boolean;
    knowledge: boolean;
    knowledgePolicy: KnowledgeReadPolicy;
  };
  getWorkspaceIdForSession: (conversationId: string) => string;
  getProjectIdForSession: (conversationId: string) => string | undefined;
  /** Max time to wait for deep-recall before continuing Turn N and caching the result for Turn N+1. */
  sidecarFirstRequestWaitMs?: number;
}

export class ExecutionContextCoordinator {
  private readonly queriesBySession = new Map<string, string[]>();
  private readonly currentBySession = new Map<string, ExecutionContext>();
  private readonly sidecar = new MemorySidecarCache<ExecutionContext>();

  constructor(private readonly options: ExecutionContextCoordinatorOptions) {}

  forgetSession(conversationId: string): void {
    this.currentBySession.delete(conversationId);
    this.queriesBySession.delete(conversationId);
    this.sidecar.invalidateConversation(conversationId);
  }

  clear(): void {
    this.currentBySession.clear();
    this.queriesBySession.clear();
    this.sidecar.clear();
  }

  getCurrent(conversationId: string): ExecutionContext | undefined {
    return this.currentBySession.get(conversationId);
  }

  async prepare(
    userMessage: AgentMessage,
    conversationId: string,
    turnId: string,
    options?: { disableDeepRecall?: boolean },
  ): Promise<ExecutionContextPlan> {
    const empty = (): ExecutionContextPlan => ({
      traceId: '',
      estimatedTokens: 0,
      contextChars: 0,
      contextItemCount: 0,
    });
    const config = this.options.getConfig();
    const access = this.options.getAccessForSession(conversationId);
    if (!config || !config.userContext.contextPlanning.enabled
      || (!access.userModel && !access.knowledge)) { this.forgetSession(conversationId); return empty(); }

    const hiddenFromClient = Boolean(
      (userMessage as { metadata?: { hiddenFromClient?: unknown } }).metadata?.hiddenFromClient === true,
    );
    const disableDeepRecall = Boolean(options?.disableDeepRecall) || hiddenFromClient;
    const query = stripUserMessageForDisplay(extractAgentUserPlainText(userMessage));
    const agentId = extractProfileAgentId(conversationId);
    const workspaceId = this.options.getWorkspaceIdForSession(conversationId);
    const projectId = this.options.getProjectIdForSession(conversationId);
    const scope = { agentId, workspaceId, projectId, conversationId };
    const recent = forgottenHistoryEntries(scope, query).has(`${conversationId}:*`) ? []
      : projectUnadmittedForgottenFields(this.queriesBySession.get(conversationId) ?? [], scope, query);
    const task = assembleTaskContext(conversationId, query.length < 60 ? [...recent, query].join('\n') : query);
    if (!disableDeepRecall) {
      this.queriesBySession.set(conversationId, [...recent, query.slice(0, 1000)].slice(-2));
    }
    const maxKnowledge = Math.min(config.userContext.contextPlanning.maxKnowledge, task.allocation.maxResults);
    const maxChars = Math.min(config.userContext.contextPlanning.maxChars, task.allocation.maxChars);

    // Memory 2.0 Markdown-first Tier 0 (stable KV-cache prefix) + Tier 1 (dynamic FTS5 + project/journal recall).
    // Run this BEFORE legacy SQLite context so routine turns avoid wasted legacy assertion/knowledge queries.
    let stableSystemContext: string | undefined;
    let markdownRecallItems: Tier1RecallItem[] = [];
    let markdownDynamic = '';
    let markdownSucceeded = false;
    try {
      const memoryStore = getMemoryFileStore();
      if (access.userModel) {
        const tier0 = memoryStore.buildTier0PromptContext();
        stableSystemContext = tier0.rendered;
      }
      if (access.knowledge) {
        const tier1 = memoryStore.buildTier1RecallContext({
          query: task.retrievalQuery,
          agentId,
          projectId,
          maxChars: Math.max(2_400, Math.floor(maxChars * 0.65)),
        });
        markdownRecallItems = tier1.items;
        markdownDynamic = tier1.rendered;
      }
      markdownSucceeded = true;
    } catch {
      // Fall back cleanly if memory dir is unavailable in isolated unit tests
    }

    let context = buildExecutionContext({
      query: task.retrievalQuery,
      agentId,
      workspaceId,
      projectId,
      conversationId,
      maxAssertions: Math.min(config.userContext.contextPlanning.maxAssertions, task.allocation.maxResults),
      maxKnowledge,
      includeUserModel: access.userModel && !stableSystemContext,
      includeKnowledge: access.knowledge && !markdownSucceeded,
      knowledgePolicy: access.knowledgePolicy,
    });
    if (!disableDeepRecall && this.options.getSessionStore && this.options.planRecallQueries) {
      const priorSidecar = this.sidecar.consumeVerifiedBundle(conversationId);
      const firstRequestWaitMs = this.options.sidecarFirstRequestWaitMs ?? DEFAULT_SIDECAR_FIRST_REQUEST_WAIT_MS;
      const recallRequest = {
        query, agentId, workspaceId, projectId, conversationId,
        maxAssertions: Math.min(config.userContext.contextPlanning.maxAssertions, task.allocation.maxResults),
        maxKnowledge, knowledgePolicy: access.knowledgePolicy,
      };
      const baseSnapshot: ExecutionContext = {
        ...context,
        assertions: [...context.assertions],
        knowledge: [...context.knowledge],
      };
      const raced = await this.sidecar.raceOrBackground({
        conversationId,
        query,
        firstRequestWaitMs,
        work: () => deepenExecutionContext({
          config,
          context: baseSnapshot,
          request: recallRequest,
          recent,
          store: this.options.getSessionStore!(),
          planQueries: (q, history, signal) => this.options.planRecallQueries!(conversationId)(q, history, signal),
        }),
        shouldCache: (result) => Boolean(result.recall && result.recall.evidence.length > 0),
      });
      if (raced.settled) {
        context = raced.value;
      }
      if (!context.recall?.evidence.length && priorSidecar?.context.recall?.evidence.length) {
        const liveAccess = resolveUserContextSessionAccess(config, conversationId);
        if (liveAccess.crossSessionHistory) {
          const blocked = forgottenHistoryEntries(recallRequest, query);
          const safeEvidence = priorSidecar.context.recall.evidence.filter(
            (ev) => !blocked.has(`${ev.conversationId}:*`) && !blocked.has(`${ev.conversationId}:${ev.entryId}`),
          );
          if (safeEvidence.length > 0) {
            context = {
              ...context,
              recall: {
                ...priorSidecar.context.recall,
                evidence: safeEvidence,
              },
            };
          }
        }
      }
    }
    this.currentBySession.set(conversationId, context);

    // Retain tool_gate rules and deep recall evidence from legacy execution context when present
    const legacyFiltered: ExecutionContext = {
      ...context,
      assertions: stableSystemContext ? [] : context.assertions,
      goals: stableSystemContext ? [] : context.goals,
      priorities: stableSystemContext ? [] : context.priorities,
      knowledge: markdownRecallItems.length > 0 || (markdownSucceeded && access.knowledge) ? [] : context.knowledge,
      rules: markdownSucceeded ? context.rules.filter((r) => r.enforcementLevel === 'tool_gate') : context.rules,
    };
    const fitted = fitExecutionContextToChars(legacyFiltered, maxChars);
    const rendered = [markdownDynamic, fitted.rendered].filter(Boolean).join('\n\n');
    const contextItemCount = markdownRecallItems.length
      + fitted.context.rules.length + fitted.context.assertions.length
      + fitted.context.goals.length + fitted.context.priorities.length + fitted.context.knowledge.length
      + (fitted.context.recall?.evidence.length ?? 0);
    recordExecutionContext(context, {
      turnId,
      conversationId: conversationId,
      budget: {
        maxAssertions: config.userContext.contextPlanning.maxAssertions,
        maxKnowledge,
        maxChars,
      },
      renderedChars: rendered.length + (stableSystemContext?.length ?? 0),
      includedContext: fitted.context,
      markdownItems: markdownRecallItems,
    });
    const totalChars = rendered.length + (stableSystemContext?.length ?? 0);
    return {
      traceId: context.traceId,
      ...(stableSystemContext ? { stableSystemContext } : {}),
      dynamicSystemContext: rendered,
      executionContext: context,
      markdownRecallItems,
      estimatedTokens: Math.ceil(totalChars / 4),
      contextChars: totalChars,
      contextItemCount,
    };
  }
}
