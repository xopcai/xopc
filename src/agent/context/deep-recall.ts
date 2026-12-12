import type { Api, Model } from '@earendil-works/pi-ai/compat';
import { stripUserMessageForDisplay } from '@xopcai/gateway-contract';

import { canonicalWorkspacePath } from '../../projects/workspace-project.js';
import { escapeSqlLike, sessionSearchTerms } from '../../storage/sqlite/fts.js';
import { OWNER_LEARNING_SESSION_SQL } from '../../memory-learning/transcript-source.js';
import type { Config } from '../../config/schema.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { forgottenHistoryEntries, projectUnadmittedForgottenFields } from '../../memory-learning/forgotten-history.js';
import { retrievalLexicalSimilarity } from '../../retrieval/textFeatures.js';
import { canRecallConversation, canRecallHistoryEntry } from '../../session/history-recall-policy.js';
import type { UserModelScope } from '../../user-model/domain.js';
import type { SessionStore } from '../../session/store.js';
import { buildExecutionContext } from './execution-context.js';
import type { ExecutionContext, ExecutionContextRequest } from './execution-context.types.js';

export interface RecallEvidence {
  id: string;
  conversationId: string;
  entryId: string;
  seq: number;
  observedAt: number;
  quote: string;
}

export interface DeepRecallResult {
  status: 'completed' | 'empty' | 'failed';
  reason: 'historical_question' | 'weak_match';
  modelCalls: number;
  evidence: RecallEvidence[];
  queries: string[];
  truncated: boolean;
  searchedSessions: number;
}

export type RecallQueryPlanner = (query: string, recent: string[], signal: AbortSignal) => Promise<string[]>;

/** A cheap gate keeps ordinary turns and explicit mutations off the model-assisted path. */
export function deepRecallReason(query: string, context: ExecutionContext): DeepRecallResult['reason'] | undefined {
  const effectiveQuery = query.replace(/^\s*\/skill:[^\s]+\s*/u, '').trim();
  if (!effectiveQuery) return;
  if (/(?:请|帮我|麻烦).{0,25}(?:记住|记下)|^(?:请|帮我|麻烦)?\s*(?:长期)?(?:记住|记下|忘记|忘掉|纠正|更正|修改|把.+(?:范围|偏好).*(?:改|修改))|\b(?:remember|forget|correct|save this)\b/iu.test(effectiveQuery)) return;
  if (/之前|上次|那次|当时|后来|最初|此前|原来|回忆|记得|曾经|截至|为什么.{0,30}(?:改|换)|\b(?:previous|last time|originally|back then|used to|history|historical)\b/iu.test(effectiveQuery)) return 'historical_question';
  const asksMemory = /(?:什么|哪些|怎么|如何|吗|？|\?|\b(?:what|which|how)\b)/iu.test(effectiveQuery)
    && /约定|约束|限制|偏好|规则|发布|流程|决定|方案|入口|检查|习惯|项目|交付|代码线|批准|拍板|我们|我的|\b(?:my|our|preference|agreed|decision)\b/iu.test(effectiveQuery);
  if (!asksMemory) return;
  const best = Math.max(0, ...context.knowledge.map(item => retrievalLexicalSimilarity(effectiveQuery, item.content)),
    ...context.assertions.map(item => retrievalLexicalSimilarity(effectiveQuery, item.assertion.statement)));
  return best < 0.35 ? 'weak_match' : undefined;
}

const RECALL_QUESTION_NOISE_RE = /(?:之前|上次|那次|当时|后来|最初|此前|原来|回忆|记得|曾经|截至|请问|帮我|麻烦|告诉|查一下|只按|请根据|根据|什么|哪些|怎么|如何|为什么|是|的|了|吗|呢|[?？!！。，,；;：:])|\b(?:what|which|how|why|when|where|was|were|did|do|does|is|are|the|a|an|previous|last\s+time|originally|back\s+then|used\s+to|history|historical)\b/giu;

const RECALL_SYNONYM_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/线上|生产环境|\bprod(?:uction)?\b/iu, '生产 变更 评审 灰度'],
  [/代码线|交付|发版|\b(?:deploy|release\s+branch)\b/iu, '发布 分支'],
  [/拍板|审批人|批准人|\bapprov(?:er|al)\b/iu, '上线 批准'],
];

export function buildDeterministicRecallQueries(query: string, recent: readonly string[] = []): string[] {
  const cleaned = query.replace(RECALL_QUESTION_NOISE_RE, ' ').replace(/\s+/gu, ' ').trim();
  const primaryTerms = sessionSearchTerms(cleaned || query).slice(0, 6);
  const queries: string[] = [];
  if (primaryTerms.length > 0) {
    queries.push(primaryTerms.join(' ').slice(0, 100));
  } else if (cleaned) {
    queries.push(cleaned.slice(0, 100));
  }

  const synonymTerms = RECALL_SYNONYM_RULES
    .filter(([pattern]) => pattern.test(query))
    .flatMap(([, expansion]) => expansion.split(/\s+/u))
    .filter(term => !primaryTerms.includes(term));
  if (synonymTerms.length > 0) {
    queries.push([...primaryTerms.slice(0, 2), ...synonymTerms].slice(0, 6).join(' ').slice(0, 100));
  }

  const needsPronounContext = primaryTerms.length <= 2
    || /(?:它|这个|那个|那条|那件|刚才|上面|\b(?:it|this|that|those|these)\b)/iu.test(query);
  if (needsPronounContext && recent.length > 0) {
    const recentTerms = recent
      .slice(-2)
      .flatMap(text => sessionSearchTerms(text.replace(RECALL_QUESTION_NOISE_RE, ' ')))
      .filter(term => !primaryTerms.includes(term))
      .slice(0, 4);
    if (recentTerms.length > 0) {
      queries.push([...primaryTerms.slice(0, 3), ...recentTerms].join(' ').slice(0, 100));
    }
  }
  return [...new Set(queries.map(item => item.trim()).filter(Boolean))].slice(0, 3);
}

/**
 * Zero-LLM deterministic query planner so pre-turn context preparation never blocks TTFT on an extra model call.
 * Deeper multi-hop historical lookup remains available on-demand via session_recall / session_search tools.
 */
export function createRecallQueryPlanner(_model?: Model<Api>, _config?: Config): RecallQueryPlanner {
  const planner: RecallQueryPlanner & { deterministic?: boolean } = async (query, recent, signal) => {
    signal.throwIfAborted();
    return buildDeterministicRecallQueries(query, recent);
  };
  planner.deterministic = true;
  return planner;
}

export async function deepenExecutionContext(input: {
  config: Config;
  context: ExecutionContext;
  request: ExecutionContextRequest;
  recent: string[];
  store: SessionStore;
  planQueries: RecallQueryPlanner;
}): Promise<ExecutionContext> {
  const { config, context, store } = input;
  const settings = config.userContext.contextPlanning.deepRecall;
  const access = resolveUserContextSessionAccess(config, input.request.conversationId);
  const request = { ...input.request, knowledgePolicy: {
    scopes: access.knowledgePolicy.scopes.filter(scope => !input.request.knowledgePolicy || input.request.knowledgePolicy.scopes.includes(scope)),
    contentSources: access.knowledgePolicy.contentSources.filter(source => !input.request.knowledgePolicy || input.request.knowledgePolicy.contentSources.includes(source)),
  } };
  const reason = deepRecallReason(request.query, context);
  if (!settings.enabled || !access.crossSessionHistory || !reason) return context;
  const isDeterministicPlanner = Boolean((input.planQueries as { deterministic?: boolean }).deterministic);
  const recall: DeepRecallResult = {
    status: 'empty',
    reason,
    modelCalls: isDeterministicPlanner ? 0 : 1,
    evidence: [],
    queries: [],
    truncated: false,
    searchedSessions: 0,
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
  try {
    // Race as well as abort: extension providers are not guaranteed to honor signals.
    const expired = new Promise<never>((_resolve, reject) => controller.signal.addEventListener('abort', () => reject(new Error('recall_timeout')), { once: true }));
    const protectedHistory = forgottenHistoryEntries(request, request.query);
    const recent = protectedHistory.has(`${request.conversationId}:*`) ? []
      : projectUnadmittedForgottenFields(input.recent, request, request.query);
    recall.queries = [...new Set(await Promise.race([input.planQueries(request.query, recent, controller.signal), expired]))]
      .map(query => query.trim().slice(0, 100)).filter(Boolean).slice(0, 3);
    if (!recall.queries.length) return { ...context, recall };
    // Recheck the policy after awaiting a model, before accessing any local source.
    const currentAccess = resolveUserContextSessionAccess(config, request.conversationId);
    if (!currentAccess.crossSessionHistory) return { ...context, rules: [], assertions: [], goals: [], priorities: [], knowledge: [] };
    const expanded = buildExecutionContext({ ...request, query: recall.queries.join(' '), includeUserModel: access.userModel, includeKnowledge: access.knowledge });
    context.assertions = [...new Map([...context.assertions, ...expanded.assertions].map(item => [item.assertion.id, item])).values()].slice(0, request.maxAssertions ?? 20);
    context.knowledge = [...new Map([...expanded.knowledge, ...context.knowledge].map(item => [item.id, item])).values()].slice(0, request.maxKnowledge ?? 12);
    const requiredScopes: UserModelScope['type'][] = ['agent', 'workspace', 'session'];
    if (request.projectId) requiredScopes.push('project');
    if (!access.knowledge || !request.knowledgePolicy?.contentSources.includes('memory') || request.maxKnowledge === 0
      || !requiredScopes.every(scope => request.knowledgePolicy.scopes.includes(scope))) {
      recall.status = expanded.assertions.length || expanded.knowledge.length ? 'completed' : 'empty';
      return { ...context, recall };
    }
    const blocked = forgottenHistoryEntries(request, request.query);
    const db = getSqliteDatabase();
    const terms = [...new Set(recall.queries.flatMap(sessionSearchTerms))].slice(0, 24);
    const canonicalWorkspace = canonicalWorkspacePath(request.workspaceId);
    const aliases = (db.prepare(`SELECT DISTINCT t.cwd FROM sessions s JOIN transcripts t ON t.transcript_id = s.active_transcript_id
      WHERE s.agent_id = ? AND COALESCE(s.project_id, '') = ?`).all(request.agentId, request.projectId ?? '') as Array<{ cwd: string }>)
      .map(row => row.cwd).filter(cwd => canonicalWorkspacePath(cwd) === canonicalWorkspace);
    if (!aliases.length) return { ...context, recall };
    if (!terms.length) return { ...context, recall };
    const sessions = db.prepare(`SELECT s.conversation_id, t.transcript_id FROM sessions s
      JOIN transcripts t ON t.transcript_id = s.active_transcript_id
      LEFT JOIN session_config cfg ON cfg.conversation_id = s.conversation_id
      WHERE ${OWNER_LEARNING_SESSION_SQL} AND s.agent_id = ? AND COALESCE(s.project_id, '') = ? AND t.cwd IN (${aliases.map(() => '?').join(',')})
      AND COALESCE(cfg.user_context_mode, 'enabled') = 'enabled'
      AND EXISTS (SELECT 1 FROM transcript_fts f WHERE f.transcript_id = t.transcript_id
        AND (${terms.map(() => "f.content LIKE ? ESCAPE '\\'").join(' OR ')}))
      ORDER BY s.updated_at DESC LIMIT ?`).all(request.agentId, request.projectId ?? '', ...aliases, ...terms.map(term => `%${escapeSqlLike(term)}%`), settings.maxSessions + 1) as Array<{ conversation_id: string; transcript_id: string }>;
    if (sessions.length > settings.maxSessions) recall.truncated = true;
    const latest = db.prepare("SELECT MAX(seq) AS seq FROM transcript_entries WHERE transcript_id = (SELECT active_transcript_id FROM sessions WHERE conversation_id = ?) AND role = 'user'").get(request.conversationId) as { seq: number | null };
    const seen = new Set<string>();
    for (const session of sessions.slice(0, settings.maxSessions)) {
      const id = session.conversation_id;
      if (blocked.has(`${id}:*`) || !canRecallConversation(config, request, id)) continue;
      recall.searchedSessions++;
      for (const query of recall.queries) {
        const queryTerms = sessionSearchTerms(query);
        const rawHits = store.recallSession(id, query, { limit: 6, matchMode: 'keyword' });
        // FTS indexes raw envelopes (<source_contexts>, <task_brief>, expanded skills);
        // keep only direct hits whose user-authored text actually matches a query term.
        const hits = rawHits.filter(hit => {
          if (hit.role !== 'user') return false;
          const stripped = stripUserMessageForDisplay(hit.content).normalize('NFKC').toLowerCase();
          return queryTerms.length > 0 && queryTerms.some(term => stripped.includes(term));
        });
        const neighbors = hits.flatMap(hit => db.prepare(`SELECT e.entry_id AS entryId, e.seq, e.role, e.created_at AS createdAt, f.content
          FROM transcript_entries e JOIN transcript_fts f ON f.entry_id = e.entry_id AND f.transcript_id = e.transcript_id
          WHERE e.transcript_id = ? AND e.role = 'user' AND e.seq > ? AND e.seq <= ? ORDER BY e.seq LIMIT 1`)
          .all(session.transcript_id, hit.seq, hit.seq + 3)) as unknown as typeof hits;
        for (const match of [...hits, ...neighbors]) {
          if (match.role !== 'user' || blocked.has(`${id}:${match.entryId}`) || seen.has(match.entryId)
            || !canRecallHistoryEntry(request, id, match.entryId, match.content)) continue;
          const stripped = stripUserMessageForDisplay(match.content);
          // The current user question is a query, never supporting historical evidence.
          if (id === request.conversationId && (match.seq === latest.seq || stripped.trim() === request.query.trim())) continue;
          const text = projectUnadmittedForgottenFields(stripped, request, request.query);
          if (!text.trim()) continue;
          if (/(?:什么|为什么|怎么|哪[条个天日]|由谁|\?|？)/u.test(text)
            && !/(?:记住|记下|纠正|更正|改为|原因(?:是|为)|因为|决定(?:从|使用|采用|由)|\b(?:remember|decided|because|reason|switched|changed|prefer)\b)/iu.test(text)) continue;
          const lowerText = text.toLowerCase();
          const terms = query.split(/\s+/u).filter(Boolean);
          const at = Math.max(0, ...terms.map(term => lowerText.indexOf(term.toLowerCase())).filter(index => index >= 0).slice(0, 1));
          const start = Math.max(0, at - 180);
          const quote = text.slice(start, start + 850);
          seen.add(match.entryId);
          recall.evidence.push({ id: `H${recall.evidence.length + 1}`, conversationId: id, entryId: match.entryId, seq: match.seq, observedAt: match.createdAt, quote });
          if (text.length > quote.length) recall.truncated = true;
        }
      }
    }
    recall.evidence.sort((a, b) => a.observedAt - b.observedAt || a.seq - b.seq);
    if (recall.evidence.length > settings.maxEvidence) {
      recall.truncated = true;
      // Keep both ends of a revision chain instead of only the latest statements.
      const first = Math.ceil(settings.maxEvidence / 2);
      recall.evidence = [...recall.evidence.slice(0, first), ...recall.evidence.slice(-(settings.maxEvidence - first))];
    }
    recall.evidence.forEach((item, index) => { item.id = `H${index + 1}`; });
    recall.status = recall.evidence.length || expanded.knowledge.length || expanded.assertions.length ? 'completed' : 'empty';
    return { ...context, recall };
  } catch {
    // Recall is an optional enhancement; failure must not prevent the main answer.
    return { ...context, recall: { ...recall, status: 'failed' } };
  } finally {
    clearTimeout(timer);
  }
}
