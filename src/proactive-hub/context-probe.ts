import { createHash } from 'node:crypto';

import { inferMemorySensitivity } from '../agent/memory/sensitivity.js';
import { getAssistant } from '../assistant/repository.js';
import type { Config } from '../config/schema.js';
import { getMemoryFileStore } from '../memory-store/index.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { TaskRepository } from '../tasks/task-repository.js';
import { TaskRunRepository } from '../tasks/task-run-repository.js';
import { resolveUserContextSessionAccess } from '../user-context/access-policy.js';
import { summarizeFocusRulesForPrompt } from './focus-rules.js';
import type { AttentionThread } from './proactivity/repository.js';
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
  if (task.dueAt) parts.push(`dueAt=${new Date(task.dueAt).toISOString()}`);
  if (waits.length > 0) {
    const waitSummaries = waits.slice(0, 3).map(wait => {
      const q = typeof wait.condition.question === 'string' && wait.condition.question.trim()
        ? wait.condition.question.trim()
        : wait.reason;
      return `[${wait.kind}] ${q.slice(0, 160)}`;
    });
    parts.push(`activeWaits: ${waitSummaries.join('; ')}`);
  }
  if (receipt?.summary) parts.push(`latestReceipt(${receipt.status}): ${receipt.summary.slice(0, 320)}`);
  const excerpt = parts.join(' | ').slice(0, 700);
  return isSafeExcerpt(excerpt) ? { excerpt, updatedAt: task.updatedAt } : null;
}

export function readProjectSnapshot(projectId: string): { excerpt: string; updatedAt: number } | null {
  const db = getSqliteDatabase();
  const project = db.prepare(`
    SELECT project_id, name, status, health, outcome, target_at, updated_at
    FROM projects WHERE project_id = ? LIMIT 1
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
    SELECT task_id, title, phase, priority, updated_at
    FROM tasks WHERE project_id = ? AND phase != 'closed'
    ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END ASC, updated_at DESC
    LIMIT 5
  `).all(projectId) as Array<{ task_id: string; title: string; phase: string; priority: string; updated_at: number }>;

  const parts = [`Project "${project.name}" (status=${project.status}, health=${project.health})`];
  if (project.outcome) parts.push(`outcome: ${project.outcome.slice(0, 180)}`);
  if (project.target_at) parts.push(`targetAt=${new Date(project.target_at).toISOString()}`);
  if (openTasks.length > 0) {
    parts.push(`openTasks(${openTasks.length}): ${openTasks.map(t => `${t.title.slice(0, 80)} [${t.phase}/${t.priority}]`).join('; ')}`);
  }
  const latestUpdate = Math.max(project.updated_at, ...openTasks.map(t => t.updated_at));
  const excerpt = parts.join(' | ').slice(0, 750);
  return isSafeExcerpt(excerpt) ? { excerpt, updatedAt: latestUpdate } : null;
}

/** Bounded read-only context probe for ProactiveHub triage. */
export function collectSignalReadOnlyContext(params: {
  ownerId: string;
  signal: CoalescedSignal;
  config: Config;
  now?: number;
}): ScoutReadOnlyContext[] {
  const { ownerId, signal, config } = params;
  if (!config.userContext.enabled || config.userContext.userModel.processingPolicy === 'local_only') return [];
  const personal = getAssistant(ownerId);
  if (personal && !resolveUserContextSessionAccess(config, personal.conversationId).userModel) return [];

  const results: ScoutReadOnlyContext[] = [];
  const seen = new Set<string>();
  const push = (item: ScoutReadOnlyContext) => {
    if (results.length >= MAX_SIGNAL_CONTEXT_ITEMS || seen.has(item.ref) || !isSafeExcerpt(item.excerpt)) return;
    seen.add(item.ref);
    results.push({ ...item, excerpt: item.excerpt.slice(0, 700) });
  };

  const payload = signal.payload ?? {};
  const taskId = typeof payload.taskId === 'string'
    ? payload.taskId.trim()
    : (signal.subjectKind === 'task' ? (signal.subjectId ?? '').trim() : '');
  if (taskId) {
    const snap = readTaskSnapshot(taskId);
    if (snap) push({ ref: `task:${taskId}`, kind: 'authorized_excerpt', excerpt: snap.excerpt });
  }
  const projectId = (
    (typeof payload.projectId === 'string' ? payload.projectId : '')
    || (signal.subjectKind === 'project' ? (signal.subjectId ?? '') : '')
  ).trim();
  if (projectId) {
    const snap = readProjectSnapshot(projectId);
    if (snap) push({ ref: `project:${projectId}`, kind: 'authorized_excerpt', excerpt: snap.excerpt });
  }

  if (personal) {
    const threads = getSqliteDatabase().prepare(`
      SELECT id, subject, summary, status, updated_at
      FROM proactive_attention_threads
      WHERE conversation_id = ? AND status = 'active'
      ORDER BY updated_at DESC LIMIT 8
    `).all(personal.conversationId) as Array<{ id: string; subject: string; summary: string; status: string; updated_at: number }>;
    for (const thread of threads) {
      push({
        ref: `attention:${thread.id}`,
        kind: 'attention_thread',
        excerpt: `Active follow-up "${thread.subject}": ${thread.summary.slice(0, 260)}`,
      });
    }
  }

  const focusSummary = summarizeFocusRulesForPrompt(ownerId, projectId || undefined);
  if (focusSummary.length > 0) {
    push({
      ref: `focus_rules:${ownerId}`,
      kind: 'knowledge_memory',
      excerpt: `Active user Focus Rules: ${focusSummary.slice(0, 5).join('; ')}`,
    });
  }

  const priors = getSqliteDatabase().prepare(`
    SELECT id, state, title, summary, updated_at
    FROM proactive_items
    WHERE owner_id = ? AND json_extract(provenance_json, '$.coalesceKey') = ?
    ORDER BY updated_at DESC LIMIT 3
  `).all(ownerId, signal.coalesceKey) as Array<{ id: string; state: string; title: string; summary: string; updated_at: number }>;
  for (const prior of priors) {
    push({
      ref: `prior_alert:${prior.id}`,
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

export function collectFollowUpReadOnlyEvidence(params: SharedFollowUpEvidenceParams): AttentionLiveContextItem[] {
  const { ownerId, conversationId, config } = params;
  const now = params.now ?? Date.now();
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
    if (snap) push({ ref: `task:${taskId}`, kind: 'task_state', excerpt: snap.excerpt, updatedAt: snap.updatedAt });
  }
  const projectIds = [...new Set(params.projectIds ?? [])];
  for (const projectId of projectIds) {
    const snap = readProjectSnapshot(projectId);
    if (snap) push({ ref: `project:${projectId}`, kind: 'project_state', excerpt: snap.excerpt, updatedAt: snap.updatedAt });
  }

  const maxSignals = params.maxSignals ?? 3;
  if (maxSignals > 0) {
    const recentSignals = getSqliteDatabase().prepare(`
      SELECT id, category, title, summary, provenance_json, state, updated_at
      FROM proactive_items
      WHERE owner_id = ? AND updated_at >= ?
      ORDER BY updated_at DESC LIMIT 20
    `).all(ownerId, now - 7 * 86_400_000) as Array<{
      id: string;
      category: string;
      title: string;
      summary: string;
      provenance_json: string | null;
      state: string;
      updated_at: number;
    }>;
    let added = 0;
    for (const sig of recentSignals) {
      if (added >= maxSignals) break;
      if (params.subscriptionIds?.size) {
        let subId: string | undefined;
        try {
          const prov = sig.provenance_json ? JSON.parse(sig.provenance_json) as { subscriptionId?: string } : undefined;
          subId = prov?.subscriptionId;
        } catch { /* ignore */ }
        if (!subId || !params.subscriptionIds.has(subId)) continue;
      }
      push({
        ref: `signal:${sig.id}`,
        kind: 'proactive_signal',
        excerpt: `[${sig.category}/${sig.state}] ${sig.title}: ${sig.summary.slice(0, 260)}`,
        updatedAt: sig.updated_at,
      });
      added += 1;
    }
  }

  const maxMemories = params.maxMemories ?? 3;
  if (maxMemories > 0 && access.knowledge && params.queryText.trim()) {
    try {
      const hits = getMemoryFileStore().search(params.queryText.trim(), {
        projectId: projectIds[0],
        limit: maxMemories,
      });
      for (const hit of hits) {
        push({
          ref: `memory:${hit.docId}:${hit.entryKey}`,
          kind: 'knowledge_memory',
          excerpt: `[${hit.docTitle}] ${hit.cleanText.slice(0, 320)}`,
          updatedAt: now,
        });
      }
    } catch {
      // Memory 2.0 store may be uninitialized in isolated unit tests.
    }
  }

  return items;
}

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

export function collectAttentionLiveContext(params: {
  ownerId: string;
  thread: AttentionThread;
  config: Config;
  now?: number;
}): AttentionLiveContextItem[] {
  const { ownerId, thread, config } = params;
  const now = params.now ?? Date.now();
  if (!config.userContext.enabled || config.userContext.userModel.processingPolicy === 'local_only') return [];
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
