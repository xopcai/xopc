import { createHash } from 'node:crypto';

import { inferMemorySensitivity } from '../agent/memory/sensitivity.js';
import { CalendarService } from '../calendar/index.js';
import type { Config } from '../config/schema.js';
import { listKnowledgeItems } from '../knowledge-memory/index.js';
import type { AttentionThread } from './proactivity/repository.js';
import { userText } from './proactivity/repository.js';
import { getAssistant } from '../assistant/repository.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import { listSessionMetadata } from '../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { TaskRepository } from '../tasks/task-repository.js';
import { TaskRunRepository } from '../tasks/task-run-repository.js';
import { resolveUserContextSessionAccess } from '../user-context/access-policy.js';
import { summarizeFocusRulesForPrompt } from './focus-rules.js';
import type { ScoutReadOnlyContext } from './triage-service.js';
import type { CoalescedSignal } from './types.js';

export interface AttentionLiveContextItem {
  ref: string;
  kind: 'task_state' | 'project_state' | 'proactive_signal' | 'knowledge_memory' | 'calendar_event' | 'recent_note' | 'cross_session';
  excerpt: string;
  updatedAt: number;
}

const MAX_SIGNAL_CONTEXT_ITEMS = 8;
const MAX_ATTENTION_CONTEXT_ITEMS = 8;

function isSafeExcerpt(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const sensitivity = inferMemorySensitivity(trimmed);
  return sensitivity !== 'secret' && sensitivity !== 'regulated';
}

function extractKeywords(text: string): string[] {
  const tokens = text
    .toLocaleLowerCase()
    .split(/[\s,，。！？!?：:；;()（）[\]【】/\\\-_·"“”'‘’]+/u)
    .map(tok => tok.trim())
    .filter(tok => tok.length >= 2);
  return [...new Set(tokens)].slice(0, 12);
}

function keywordOverlapScore(keywords: readonly string[], candidate: string): number {
  if (!keywords.length || !candidate) return 0;
  const lower = candidate.toLocaleLowerCase();
  let hits = 0;
  for (const kw of keywords) {
    if (lower.includes(kw)) hits += 1;
  }
  return hits;
}

export function readTaskSnapshot(taskId: string): { excerpt: string; updatedAt: number } | null {
  const task = new TaskRepository().get(taskId);
  if (!task) return null;
  const runs = new TaskRunRepository();
  const waits = runs.listActiveWaits(task.id);
  const db = getSqliteDatabase();
  const latestRun = db
    .prepare('SELECT run_id FROM task_runs WHERE task_id = ? AND parent_run_id IS NULL ORDER BY queued_at DESC, rowid DESC LIMIT 1')
    .get(task.id) as { run_id?: string } | undefined;
  const receipt = latestRun?.run_id ? runs.getReceipt(latestRun.run_id) : undefined;

  const parts = [
    `Task "${task.title}" (phase=${task.phase}, priority=${task.priority}${task.resolution ? `, resolution=${task.resolution}` : ''})`,
  ];
  if (task.dueAt) {
    parts.push(`dueAt=${new Date(task.dueAt).toISOString()}`);
  }
  if (waits.length > 0) {
    const waitSummaries = waits.slice(0, 3).map(wait => {
      const q = typeof wait.condition.question === 'string' && wait.condition.question.trim()
        ? wait.condition.question.trim()
        : wait.reason;
      return `[${wait.kind}] ${q.slice(0, 160)}`;
    });
    parts.push(`activeWaits: ${waitSummaries.join('; ')}`);
  }
  if (receipt?.summary) {
    parts.push(`latestReceipt(${receipt.status}): ${receipt.summary.slice(0, 320)}`);
  }
  const excerpt = parts.join(' | ').slice(0, 700);
  if (!isSafeExcerpt(excerpt)) return null;
  return { excerpt, updatedAt: task.updatedAt };
}

export function readProjectSnapshot(projectId: string): { excerpt: string; updatedAt: number } | null {
  const db = getSqliteDatabase();
  const project = db.prepare(`
    SELECT project_id, name, status, health, outcome, target_at, updated_at
    FROM projects
    WHERE project_id = ?
    LIMIT 1
  `).get(projectId) as {
    project_id: string;
    name: string;
    status: string;
    health: string;
    outcome: string | null;
    target_at: number | null;
    updated_at: number;
  } | undefined;
  if (!project) return null;

  const openTasks = db.prepare(`
    SELECT task_id, title, phase, priority, due_at, updated_at
    FROM tasks
    WHERE project_id = ? AND phase != 'closed'
    ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END ASC, updated_at DESC
    LIMIT 5
  `).all(projectId) as Array<{
    task_id: string;
    title: string;
    phase: string;
    priority: string;
    due_at: number | null;
    updated_at: number;
  }>;

  const parts = [
    `Project "${project.name}" (status=${project.status}, health=${project.health})`,
  ];
  if (project.outcome) parts.push(`outcome: ${project.outcome.slice(0, 180)}`);
  if (project.target_at) parts.push(`targetAt=${new Date(project.target_at).toISOString()}`);
  if (openTasks.length > 0) {
    const taskLines = openTasks.map(t => `${t.title.slice(0, 80)} [${t.phase}/${t.priority}]`);
    parts.push(`openTasks(${openTasks.length}): ${taskLines.join('; ')}`);
  }
  const latestUpdate = Math.max(project.updated_at, ...openTasks.map(t => t.updated_at));
  const excerpt = parts.join(' | ').slice(0, 750);
  if (!isSafeExcerpt(excerpt)) return null;
  return { excerpt, updatedAt: latestUpdate };
}

/**
 * Bounded, strictly read-only context probe for ProactiveHub Gate 3 Scout.
 * Supplies live authorized Task/Project state, matching user attention threads,
 * and recent signal history so Scout can cross-check real progress without write access.
 */
export function collectSignalReadOnlyContext(params: {
  ownerId: string;
  signal: CoalescedSignal;
  config: Config;
  now?: number;
}): ScoutReadOnlyContext[] {
  const { ownerId, signal, config } = params;
  if (!config.userContext.enabled || config.userContext.userModel.processingPolicy === 'local_only') {
    return [];
  }

  const personal = getAssistant(ownerId);
  if (personal && !resolveUserContextSessionAccess(config, personal.conversationId).userModel) {
    return [];
  }

  const db = getSqliteDatabase();
  const results: ScoutReadOnlyContext[] = [];
  const seenRefs = new Set<string>();
  const push = (item: ScoutReadOnlyContext) => {
    if (results.length >= MAX_SIGNAL_CONTEXT_ITEMS || seenRefs.has(item.ref) || !isSafeExcerpt(item.excerpt)) return;
    seenRefs.add(item.ref);
    results.push({ ...item, excerpt: item.excerpt.slice(0, 700) });
  };

  const payload = signal.payload ?? {};
  const projectId = (signal.subjectKind === 'project' ? signal.subjectId : undefined)
    ?? (typeof payload.projectId === 'string' && payload.projectId.trim() ? payload.projectId.trim() : undefined);
  const taskId = (signal.subjectKind === 'task' ? signal.subjectId : undefined)
    ?? (typeof payload.taskId === 'string' && payload.taskId.trim() ? payload.taskId.trim() : undefined);

  if (taskId) {
    const snap = readTaskSnapshot(taskId);
    if (snap) {
      push({ ref: `task:${taskId}`, kind: 'authorized_excerpt', excerpt: snap.excerpt });
    }
  }

  if (projectId) {
    const snap = readProjectSnapshot(projectId);
    if (snap) {
      push({ ref: `project:${projectId}`, kind: 'authorized_excerpt', excerpt: snap.excerpt });
    }
  }

  // Surface active user-explicit attention threads relevant to this signal so Scout respects user priorities.
  const signalText = [
    signal.eventType,
    signal.source,
    typeof payload.title === 'string' ? payload.title : '',
    typeof payload.subject === 'string' ? payload.subject : '',
    typeof payload.summary === 'string' ? payload.summary : '',
    typeof payload.repositoryName === 'string' ? payload.repositoryName : '',
    typeof payload.folderName === 'string' ? payload.folderName : '',
  ].join(' ');
  const keywords = extractKeywords(signalText);

  const activeThreads = db.prepare(`
    SELECT id, subject, summary, authority, follow_up_mode, task_id, project_id
    FROM proactive_attention_threads
    WHERE owner_id = ? AND status = 'active'
    ORDER BY updated_at DESC
    LIMIT 20
  `).all(ownerId) as Array<{
    id: string;
    subject: string;
    summary: string;
    authority: string;
    follow_up_mode: string;
    task_id: string | null;
    project_id: string | null;
  }>;

  const rankedThreads = activeThreads
    .map(thread => {
      let score = 0;
      if (projectId && thread.project_id === projectId) score += 5;
      if (taskId && thread.task_id === taskId) score += 6;
      if (thread.authority === 'user_explicit') score += 1;
      score += keywordOverlapScore(keywords, `${thread.subject} ${thread.summary}`) * 2;
      return { thread, score };
    })
    .filter(entry => entry.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  for (const { thread } of rankedThreads) {
    push({
      ref: `attention:${thread.id}`,
      kind: 'attention_thread',
      excerpt: `Active user follow-up (${thread.authority}/${thread.follow_up_mode}): "${thread.subject}" — ${thread.summary.slice(0, 280)}`,
    });
  }

  // Provide recent history on the same coalesceKey so Scout detects genuine deltas rather than repeating prior alerts.
  const priorItems = db.prepare(`
    SELECT id, title, summary, state, updated_at
    FROM proactive_items
    WHERE owner_id = ? AND coalesce_key = ? AND state IN ('ready', 'delivered', 'acted')
    ORDER BY updated_at DESC
    LIMIT 2
  `).all(ownerId, signal.coalesceKey) as Array<{
    id: string;
    title: string;
    summary: string;
    state: string;
    updated_at: number;
  }>;
  for (const prior of priorItems) {
    push({
      ref: `proactive_prior:${prior.id}`,
      kind: 'authorized_excerpt',
      excerpt: `Previous alert (${prior.state}, ${new Date(prior.updated_at).toISOString()}): ${prior.title} — ${prior.summary.slice(0, 240)}`,
    });
  }

  return results;
}

export interface SharedFollowUpEvidenceParams {
  ownerId: string;
  conversationId: string;
  queryText: string;
  taskIds?: readonly string[];
  projectIds?: readonly string[];
  subscriptionIds?: ReadonlySet<string>;
  config: Config;
  now?: number;
  maxSignals?: number;
  maxMemories?: number;
}

export function collectFollowUpReadOnlyEvidence(
  params: SharedFollowUpEvidenceParams,
): AttentionLiveContextItem[] {
  const now = params.now ?? Date.now();
  const { ownerId, conversationId, config } = params;
  const access = resolveUserContextSessionAccess(config, conversationId);
  const items: AttentionLiveContextItem[] = [];
  const seen = new Set<string>();
  const push = (item: AttentionLiveContextItem) => {
    if (seen.has(item.ref) || !isSafeExcerpt(item.excerpt)) return;
    seen.add(item.ref);
    items.push({ ...item, excerpt: item.excerpt.slice(0, 700) });
  };

  for (const taskId of params.taskIds ?? []) {
    const snap = readTaskSnapshot(taskId);
    if (snap) {
      push({ ref: `task:${taskId}`, kind: 'task_state', excerpt: snap.excerpt, updatedAt: snap.updatedAt });
    }
  }

  const projectSet = new Set(params.projectIds ?? []);
  for (const projectId of projectSet) {
    const snap = readProjectSnapshot(projectId);
    if (snap) {
      push({ ref: `project:${projectId}`, kind: 'project_state', excerpt: snap.excerpt, updatedAt: snap.updatedAt });
    }
  }

  const keywords = extractKeywords(params.queryText);
  const taskSet = new Set(params.taskIds ?? []);
  const db = getSqliteDatabase();
  const recentSignals = db.prepare(`
    SELECT id, category, title, summary, provenance_json, state, updated_at
    FROM proactive_items
    WHERE owner_id = ?
      AND category != 'pulse_digest'
      AND state IN ('ready', 'delivered', 'buffered_digest', 'acted')
      AND updated_at >= ?
    ORDER BY updated_at DESC
    LIMIT 25
  `).all(ownerId, now - 7 * 86_400_000) as Array<{
    id: string;
    category: string;
    title: string;
    summary: string;
    provenance_json: string;
    state: string;
    updated_at: number;
  }>;

  const matchedSignals = recentSignals
    .map(row => {
      let score = 0;
      try {
        const parsed = JSON.parse(row.provenance_json) as {
          subscriptionId?: string;
          matchedProjectId?: string;
          matchedTaskId?: string;
        };
        if (parsed.subscriptionId && params.subscriptionIds?.has(parsed.subscriptionId)) score += 10;
        if (parsed.matchedTaskId && taskSet.has(parsed.matchedTaskId)) score += 10;
        if (parsed.matchedProjectId && projectSet.has(parsed.matchedProjectId)) score += 5;
      } catch {
        // Ignore malformed provenance JSON.
      }
      score += keywordOverlapScore(keywords, `${row.title} ${row.summary}`) * 2;
      return { row, score };
    })
    .filter(entry => entry.score >= 2)
    .sort((a, b) => b.score - a.score || b.row.updated_at - a.row.updated_at)
    .slice(0, params.maxSignals ?? 4);

  for (const { row } of matchedSignals) {
    push({
      ref: `signal:${row.id}`,
      kind: 'proactive_signal',
      excerpt: `[${row.category}/${row.state}] ${row.title} — ${row.summary.slice(0, 320)}`,
      updatedAt: row.updated_at,
    });
  }

  if (config.userContext.enabled && config.userContext.knowledgeMemory.enabled && access.knowledge) {
    const memoryItems = listKnowledgeItems({
      recordClass: 'memory',
      statuses: ['active'],
      limit: 20,
    })
      .filter(item => item.sensitivity === 'normal')
      .map(item => {
        let score = 0;
        if (item.scope.type === 'project') {
          if (item.scope.id && projectSet.has(item.scope.id)) score += 4;
          else return { item, score: 0 };
        }
        score += keywordOverlapScore(keywords, item.content) * 2;
        return { item, score };
      })
      .filter(entry => entry.score >= 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, params.maxMemories ?? 3);

      for (const { item } of memoryItems) {
        push({
          ref: `knowledge:${item.id}`,
          kind: 'knowledge_memory',
          excerpt: item.content.slice(0, 420),
          updatedAt: item.updatedAt,
        });
      }
    }

  // Read-only upcoming calendar probe (next 48h) matching topic keywords.
  if (keywords.length > 0) {
    try {
      const occurrences = new CalendarService().listOccurrences({
        start: new Date(now).toISOString(),
        end: new Date(now + 48 * 3_600_000).toISOString(),
        includeCancelled: false,
        limit: 12,
      }).occurrences;
      const matchedEvents = occurrences
        .filter((occ) => !occ.allDay && occ.status !== 'cancelled')
        .map((occ) => ({
          occ,
          score: keywordOverlapScore(keywords, `${occ.title} ${occ.notes ?? ''} ${occ.location ?? ''}`),
        }))
        .filter((entry) => entry.score >= 1)
        .sort((a, b) => b.score - a.score || a.occ.startAtMs - b.occ.startAtMs)
        .slice(0, 2);
      for (const { occ } of matchedEvents) {
        push({
          ref: `calendar:${occ.eventId}:${occ.startAtMs}`,
          kind: 'calendar_event',
          excerpt: `Upcoming event "${occ.title}" at ${occ.startAt}${occ.location ? ` (${occ.location})` : ''}${occ.notes ? ` — ${occ.notes.slice(0, 220)}` : ''}`,
          updatedAt: occ.startAtMs,
        });
      }
    } catch {
      // Calendar table may be uninitialized in isolated unit tests.
    }

    // Read-only recent active notes probe (last 7 days).
    try {
      const noteRows = db.prepare(`
        SELECT note_id, title, snippet, updated_at
        FROM notes
        WHERE status IN ('inbox', 'processed') AND updated_at >= ?
        ORDER BY updated_at DESC
        LIMIT 20
      `).all(now - 7 * 86_400_000) as Array<{ note_id: string; title: string | null; snippet: string | null; updated_at: number }>;
      const matchedNotes = noteRows
        .map((row) => ({
          row,
          score: keywordOverlapScore(keywords, `${row.title ?? ''} ${row.snippet ?? ''}`),
        }))
        .filter((entry) => entry.score >= 1)
        .sort((a, b) => b.score - a.score || b.row.updated_at - a.row.updated_at)
        .slice(0, 2);
      for (const { row } of matchedNotes) {
        push({
          ref: `note:${row.note_id}`,
          kind: 'recent_note',
          excerpt: `Recent note "${(row.title ?? '').trim() || 'Untitled'}": ${(row.snippet ?? '').replace(/\s+/gu, ' ').trim().slice(0, 320)}`,
          updatedAt: row.updated_at,
        });
      }
    } catch {
      // Notes table may be uninitialized in isolated unit tests.
    }

    // Read-only cross-conversation probe (strictly gated by crossSessionHistory access policy).
    if (access.crossSessionHistory) {
      try {
        const recentSessions = listSessionMetadata({ limit: 15, excludeArchived: true }).items
          .filter((session) => session.key !== conversationId && session.messageCount > 0);
        let addedSessions = 0;
        for (const session of recentSessions) {
          if (addedSessions >= 2) break;
          if (!resolveUserContextSessionAccess(config, session.key).crossSessionHistory) continue;
          const tid = readCurrentTranscriptId(db, session.key);
          if (!tid) continue;
          const rows = db.prepare(`
            SELECT payload_json, created_at
            FROM transcript_entries
            WHERE transcript_id = ? AND role IN ('user', 'assistant')
            ORDER BY seq DESC
            LIMIT 2
          `).all(tid) as Array<{ payload_json: string; created_at: number }>;
          const latestCreatedAt = rows[0]?.created_at;
          const snippet = [...rows]
            .reverse()
            .map((r) => userText(JSON.parse(r.payload_json) as { content?: unknown }).replace(/\s+/gu, ' ').trim().slice(0, 160))
            .filter(Boolean)
            .join(' / ');
          const title = session.name?.trim() || 'Conversation';
          if (keywordOverlapScore(keywords, `${title} ${snippet}`) < 1) continue;
          const updatedAt = latestCreatedAt ?? (Date.parse(session.updatedAt) || now);
          push({
            ref: `session:${session.key}`,
            kind: 'cross_session',
            excerpt: `Related conversation "${title}": ${snippet.slice(0, 320)}`,
            updatedAt,
          });
          addedSessions += 1;
        }
      } catch {
        // Ignore cross-session probe failures in isolated environments.
      }
    }
  }

  return items;
}

/**
 * Extended read-only investigation context for Ada's preparation step, combining live workspace,
 * calendar, recent notes, cross-session highlights, and active user Focus Rules.
 */
export function collectReadOnlyInvestigationContext(params: {
  ownerId: string;
  thread: AttentionThread;
  config: Config;
  existing?: readonly AttentionLiveContextItem[];
  now?: number;
}): AttentionLiveContextItem[] {
  const base = params.existing && params.existing.length > 0
    ? [...params.existing]
    : collectAttentionLiveContext(params);
  const focusSummary = summarizeFocusRulesForPrompt(params.ownerId, params.thread.project_id ?? undefined);
  if (focusSummary.length === 0) return base;
  return [
    ...base,
    {
      ref: `focus_rules:${params.ownerId}`,
      kind: 'knowledge_memory',
      excerpt: `Active user Focus Rules: ${focusSummary.slice(0, 5).join('; ')}`.slice(0, 700),
      updatedAt: params.now ?? Date.now(),
    },
  ];
}

/**
 * Bounded, strictly read-only live context probe for ProactivityService recurring follow-ups.
 * Bridges the gap between passive transcript-only evaluation and real workspace/task/signal state.
 */
export function collectAttentionLiveContext(params: {
  ownerId: string;
  thread: AttentionThread;
  config: Config;
  now?: number;
}): AttentionLiveContextItem[] {
  const { ownerId, thread, config } = params;
  const now = params.now ?? Date.now();
  if (!config.userContext.enabled || config.userContext.userModel.processingPolicy === 'local_only') {
    return [];
  }

  const access = resolveUserContextSessionAccess(config, thread.conversation_id);
  if (!access.userModel) return [];

  return collectFollowUpReadOnlyEvidence({
    ownerId,
    conversationId: thread.conversation_id,
    queryText: `${thread.subject} ${thread.summary}`,
    taskIds: thread.task_id ? [thread.task_id] : [],
    projectIds: thread.project_id ? [thread.project_id] : [],
    config,
    now,
    maxSignals: 3,
    maxMemories: 3,
  }).slice(0, MAX_ATTENTION_CONTEXT_ITEMS);
}

export function liveContextFingerprint(items: readonly AttentionLiveContextItem[]): string {
  if (!items.length) return '';
  return createHash('sha256')
    .update(JSON.stringify(items.map(item => ({ ref: item.ref, excerpt: item.excerpt }))))
    .digest('hex');
}
