import { registerMemoryLearningRoutes } from './memory-learning.js';
import { userInfo } from 'node:os';

import type { Hono } from 'hono';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../../../storage/sqlite/transaction.js';
import { getExecutionContextAudit, recordExecutionContextFeedback } from '../../../agent/context/audit.js';
import { listUnderstandingSourceGrants } from '../../../user-context/sources/repository.js';
import { getActiveUnderstandingConsent } from '../../../user-context/sources/consent-repository.js';
import {
  createCollaborationRule,
  getCollaborationRule,
  listCollaborationRules,
  setCollaborationRuleStatus,
  type CollaborationRule,
} from '../../../storage/sqlite/collaboration-rule-repository.js';
import {
  applyUserProfilePatch,
  createPriorityWindow,
  createUserGoal,
  getUserProfileSnapshot,
  listPriorityWindows,
  listUserGoals,
  listUserModelObservations,
  setUserGoalStatus,
  updatePriorityWindow,
  updateUserGoal,
  type UserGoalStatus,
  type UserModelScope,
} from '../../../user-model/index.js';
import type { AuthenticatedRouteDeps } from './deps.js';

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

async function body(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown> | undefined> {
  try {
    return object(await c.req.json());
  } catch {
    return undefined;
  }
}

function scope(value: unknown): UserModelScope | undefined {
  const input = object(value);
  if (!input || !['global', 'agent', 'workspace', 'project', 'session'].includes(String(input.type))) return undefined;
  if (input.type === 'global') return { type: 'global' };
  return typeof input.id === 'string' && input.id.trim()
    ? { type: input.type as Exclude<UserModelScope['type'], 'global'>, id: input.id.trim() }
    : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function machineCallName(): string {
  try {
    const username = userInfo().username.trim();
    return ['root', 'admin', 'administrator', 'user'].includes(username.toLocaleLowerCase())
      ? ''
      : username.slice(0, 100);
  } catch {
    return '';
  }
}

const GOAL_STATUSES = new Set<UserGoalStatus>(['proposed', 'active', 'paused', 'achieved', 'abandoned']);
const RULE_CATEGORIES = new Set<CollaborationRule['category']>([
  'communication', 'execution', 'boundary', 'routine', 'initiative',
]);
const RULE_STATUSES = new Set<CollaborationRule['status']>(['active', 'disabled', 'archived']);

export function registerUserModelRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  registerMemoryLearningRoutes(authenticated, deps);
  const write = deps.strictRateLimitMiddleware;
  const userContextConfig = () => deps.service.currentConfig.userContext;
  const memorySettings = () => {
    const userContext = userContextConfig();
    return {
      memoryEnabled: userContext.enabled
        && userContext.userModel.enabled
        && userContext.knowledgeMemory.enabled,
      showMemoryReferences: userContext.userModel.showMemoryReferences,
      sensitiveWritePolicy: userContext.userModel.sensitiveWritePolicy,
    };
  };
  const snapshot = (aboutOnly = false) => {
    const goals = listUserGoals();
    const priorities = listPriorityWindows();
    const profile = getUserProfileSnapshot();
    const sources = listUnderstandingSourceGrants().map((source) => ({
      id: source.id,
      kind: source.adapterId === 'local-work-folders'
        ? 'work_folder' as const
        : source.adapterId.startsWith('connector:')
          ? 'connector' as const
          : 'local_source' as const,
      adapterId: source.adapterId,
      category: source.category,
      displayName: source.displayName,
      ...(source.lastCollectedAt ? { lastCollectedAt: source.lastCollectedAt } : {}),
      consent: getActiveUnderstandingConsent(source.id),
    }));
    const about = {
      goals,
      priorities,
      rules: listCollaborationRules(),
      profile,
      sources,
      suggestedCallName: profile.callName || machineCallName(),
      settings: memorySettings(),
    };
    if (aboutOnly) return about;

    return {
      ...about,
      observations: listUserModelObservations({ limit: 500 }),
      counts: {
        activeGoals: goals.filter((item) => item.status === 'active').length,
        activePriorities: priorities.filter((item) => item.status === 'active').length,
      },
    };
  };

  authenticated.get('/api/user-model', (c) => c.json(snapshot(c.req.query('view') === 'about')));

  authenticated.patch('/api/user-model/settings', write, async (c) => {
    const input = await body(c);
    const memoryEnabled = input?.memoryEnabled;
    const showMemoryReferences = input?.showMemoryReferences;
    const sensitiveWritePolicy = input?.sensitiveWritePolicy;
    if (!input
      || (memoryEnabled !== undefined && typeof memoryEnabled !== 'boolean')
      || (showMemoryReferences !== undefined && typeof showMemoryReferences !== 'boolean')
      || (sensitiveWritePolicy !== undefined && !['deny', 'confirm', 'allow'].includes(String(sensitiveWritePolicy)))
      || (memoryEnabled === undefined && showMemoryReferences === undefined && sensitiveWritePolicy === undefined)) {
      return c.json({ error: 'At least one valid memory setting is required' }, 400);
    }
    const nextConfig = structuredClone(deps.service.currentConfig);
    if (typeof memoryEnabled === 'boolean') {
      if (memoryEnabled) {
        nextConfig.userContext.enabled = true;
      }
      nextConfig.userContext.userModel.enabled = memoryEnabled;
      nextConfig.userContext.knowledgeMemory.enabled = memoryEnabled;
    }
    if (typeof showMemoryReferences === 'boolean') {
      nextConfig.userContext.userModel.showMemoryReferences = showMemoryReferences;
    }
    if (sensitiveWritePolicy === 'deny' || sensitiveWritePolicy === 'confirm' || sensitiveWritePolicy === 'allow') {
      nextConfig.userContext.userModel.sensitiveWritePolicy = sensitiveWritePolicy;
    }
    const result = await deps.service.saveConfig(nextConfig);
    return result.saved
      ? c.json({ settings: memorySettings() })
      : c.json({ error: result.error ?? 'Failed to save memory settings' }, 500);
  });

  authenticated.patch('/api/user-model/profile', write, async (c) => {
    const input = await body(c);
    if (!input) return c.json({ error: 'A profile patch is required' }, 400);
    const profileFields = ['callName', 'role', 'pronouns', 'timezone', 'locale'] as const;
    const entries = profileFields.filter((key) => Object.hasOwn(input, key));
    if (!entries.length || entries.some((key) => typeof input[key] !== 'string')) {
      return c.json({ error: 'Profile fields must be strings' }, 400);
    }
    try {
      return c.json({ profile: applyUserProfilePatch(Object.fromEntries(
        entries.map((key) => [key, input[key] as string]),
      )) });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  authenticated.get('/api/user-model/goals', (c) => c.json({ goals: listUserGoals() }));
  authenticated.post('/api/user-model/goals', write, async (c) => {
    const input = await body(c);
    const goalScope = scope(input?.scope);
    if (!input || !goalScope || typeof input.title !== 'string' || typeof input.desiredOutcome !== 'string') {
      return c.json({ error: 'title, desiredOutcome, and a valid scope are required' }, 400);
    }
    try {
      return c.json({ goal: createUserGoal({
        title: input.title,
        desiredOutcome: input.desiredOutcome,
        scope: goalScope,
        ...(typeof input.declaredImportance === 'number' ? { declaredImportance: input.declaredImportance } : {}),
        ...(typeof input.targetAt === 'number' ? { targetAt: input.targetAt } : {}),
      }) }, 201);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });
  authenticated.patch('/api/user-model/goals/:id/status', write, async (c) => {
    const input = await body(c);
    const status = input?.status as UserGoalStatus;
    if (!GOAL_STATUSES.has(status)) return c.json({ error: 'Invalid goal status' }, 400);
    const goal = setUserGoalStatus(c.req.param('id'), status);
    return goal ? c.json({ goal }) : c.json({ error: 'Goal not found' }, 404);
  });
  authenticated.patch('/api/user-model/goals/:id', write, async (c) => {
    const input = await body(c);
    const current = listUserGoals().find((goal) => goal.id === c.req.param('id'));
    if (!current) return c.json({ error: 'Goal not found' }, 404);
    if (!input) return c.json({ error: 'A goal patch is required' }, 400);
    const title = Object.hasOwn(input, 'title') ? input.title : current.title;
    const desiredOutcome = Object.hasOwn(input, 'desiredOutcome') ? input.desiredOutcome : current.desiredOutcome;
    const rawTargetAt = Object.hasOwn(input, 'targetAt') ? input.targetAt : current.targetAt;
    const status = Object.hasOwn(input, 'status') ? input.status : current.status;
    if (typeof title !== 'string' || typeof desiredOutcome !== 'string'
      || (rawTargetAt !== undefined && rawTargetAt !== null && typeof rawTargetAt !== 'number')
      || typeof status !== 'string' || !GOAL_STATUSES.has(status as UserGoalStatus)) {
      return c.json({ error: 'Goal patch fields have invalid types' }, 400);
    }
    const targetAt: number | null | undefined = typeof rawTargetAt === 'number'
      ? rawTargetAt : rawTargetAt === null ? null : undefined;
    try {
      const goal = runSqliteWriteTransaction(() => {
        const updated = updateUserGoal(current.id, {
          title,
          desiredOutcome,
          ...(targetAt === undefined ? {} : { targetAt }),
        });
        return status === current.status ? updated : setUserGoalStatus(current.id, status as UserGoalStatus);
      });
      return c.json({ goal });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  authenticated.get('/api/user-model/rules', (c) => c.json({ rules: listCollaborationRules() }));
  authenticated.post('/api/user-model/rules', write, async (c) => {
    const input = await body(c);
    const ruleScope = scope(input?.scope);
    const category = input?.category as CollaborationRule['category'];
    if (!input || !ruleScope || !RULE_CATEGORIES.has(category)
      || typeof input.statement !== 'string' || typeof input.priority !== 'number') {
      return c.json({ error: 'category, statement, priority, and a valid scope are required' }, 400);
    }
    try {
      return c.json({ rule: createCollaborationRule({
        category,
        statement: input.statement,
        priority: input.priority,
        scope: ruleScope,
        conditions: object(input.conditions) ?? {},
      }) }, 201);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });
  authenticated.patch('/api/user-model/rules/:id/status', write, async (c) => {
    const input = await body(c);
    const status = input?.status as CollaborationRule['status'];
    if (!RULE_STATUSES.has(status)) return c.json({ error: 'Invalid collaboration rule status' }, 400);
    const rule = setCollaborationRuleStatus(c.req.param('id'), status);
    return rule ? c.json({ rule }) : c.json({ error: 'Collaboration rule not found' }, 404);
  });

  authenticated.get('/api/user-model/priorities', (c) => c.json({ priorities: listPriorityWindows() }));
  authenticated.post('/api/user-model/priorities', write, async (c) => {
    const input = await body(c);
    const priorityScope = scope(input?.scope);
    if (!input || !priorityScope || typeof input.targetId !== 'string'
      || typeof input.validFrom !== 'number' || typeof input.validTo !== 'number'
      || typeof input.urgency !== 'number') {
      return c.json({ error: 'targetId, urgency, validFrom, validTo, and a valid scope are required' }, 400);
    }
    try {
      return c.json({ priority: createPriorityWindow({
        targetType: input.targetType as Parameters<typeof createPriorityWindow>[0]['targetType'],
        targetId: input.targetId,
        rank: input.rank as Parameters<typeof createPriorityWindow>[0]['rank'],
        urgency: input.urgency,
        scope: priorityScope,
        validFrom: input.validFrom,
        validTo: input.validTo,
        ...(typeof input.reviewAt === 'number' ? { reviewAt: input.reviewAt } : {}),
        ...(typeof input.declaredImportance === 'number' ? { declaredImportance: input.declaredImportance } : {}),
      }) }, 201);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });
  authenticated.patch('/api/user-model/priorities/:id', write, async (c) => {
    const input = await body(c);
    const priority = listPriorityWindows().find((item) => item.id === c.req.param('id'));
    if (!priority) return c.json({ error: 'Priority not found' }, 404);
    if (!input) return c.json({ error: 'A priority patch is required' }, 400);
    const editableFields = ['title', 'desiredOutcome', 'validTo', 'status'] as const;
    if (!editableFields.some((field) => Object.hasOwn(input, field))) {
      return c.json({ error: 'At least one editable priority field is required' }, 400);
    }
    if ((Object.hasOwn(input, 'title') && typeof input.title !== 'string')
      || (Object.hasOwn(input, 'desiredOutcome') && typeof input.desiredOutcome !== 'string')
      || (Object.hasOwn(input, 'validTo') && typeof input.validTo !== 'number')
      || (Object.hasOwn(input, 'status') && typeof input.status !== 'string')) {
      return c.json({ error: 'Priority patch fields have invalid types' }, 400);
    }
    const title = typeof input.title === 'string' ? input.title.trim() : undefined;
    const desiredOutcome = typeof input.desiredOutcome === 'string' ? input.desiredOutcome.trim() : undefined;
    const validTo = typeof input.validTo === 'number' ? input.validTo : undefined;
    const status = typeof input.status === 'string' ? input.status as typeof priority.status : undefined;
    if (status && !['active', 'paused', 'completed', 'expired'].includes(status)) {
      return c.json({ error: 'Invalid priority status' }, 400);
    }
    if (validTo !== undefined && validTo < priority.validFrom) {
      return c.json({ error: 'Priority validTo must be after validFrom' }, 400);
    }
    if (title !== undefined && !title) return c.json({ error: 'Priority title is required' }, 400);
    if (desiredOutcome !== undefined && !desiredOutcome) {
      return c.json({ error: 'Priority outcome is required' }, 400);
    }
    try {
      const result = runSqliteWriteTransaction(() => {
        let goal;
        if (priority.targetType === 'goal' && (title !== undefined || desiredOutcome !== undefined)) {
          const currentGoal = listUserGoals().find((item) => item.id === priority.targetId);
          if (!currentGoal) throw new Error('Priority goal not found');
          goal = updateUserGoal(currentGoal.id, {
            title: title ?? currentGoal.title,
            desiredOutcome: desiredOutcome ?? currentGoal.desiredOutcome,
            ...(currentGoal.targetAt === undefined ? {} : { targetAt: currentGoal.targetAt }),
          });
        }
        const updated = updatePriorityWindow(priority.id, {
          ...(priority.targetType === 'goal' || title === undefined ? {} : { targetId: title }),
          ...(validTo === undefined ? {} : { validTo }),
          ...(status === undefined ? {} : { status }),
        });
        return { priority: updated, ...(goal ? { goal } : {}) };
      });
      return c.json(result);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  authenticated.get('/api/turns/:turnId/execution-context', (c) => {
    const audit = getExecutionContextAudit(c.req.param('turnId'));
    if (!audit) return c.json({ error: 'Execution context not found' }, 404);
    if (!userContextConfig().userModel.showMemoryReferences) {
      return c.json({ audit, resolvedItems: [] });
    }
    const goals = new Map(listUserGoals().map((item) => [item.id, item]));
    const priorities = new Map(listPriorityWindows().map((item) => [item.id, item]));
    const db = getSqliteDatabase();
    const resolvedItems: Array<{
      objectType: 'rule' | 'assertion' | 'goal' | 'priority' | 'knowledge';
      objectId: string;
      score?: number;
      reasons: string[];
      included: boolean;
      content: string;
      origin: 'told_by_user' | 'observed' | 'inferred' | 'connected_source';
      sourceLabel: string;
      docId?: string;
      docTitle?: string;
      relPath?: string;
      sectionTitle?: string;
      entryKey?: string;
      entryDate?: string;
      sourceRef?: string;
    }> = [];
    for (const item of audit.items) {
      if (item.objectId.startsWith('md:')) {
        const parts = item.objectId.split(':');
        const docId = parts[1] ?? '';
        const entryKey = parts.slice(2).join(':');
        const row = db.prepare(`
          SELECT e.entry_key, e.doc_id, e.section_title, e.entry_date, e.origin, e.source_ref, e.clean_text,
                 d.title AS doc_title, d.rel_path, d.scope_type, d.scope_id
          FROM memory_entries e
          JOIN memory_docs d ON d.doc_id = e.doc_id
          WHERE e.entry_key = ? AND e.doc_id = ?
        `).get(entryKey, docId) as Record<string, unknown> | undefined;
        if (!row) continue;
        const rawOrigin = String(row.origin ?? 'explicit');
        const origin = rawOrigin === 'explicit' || rawOrigin === 'manual' ? 'told_by_user' : 'observed';
        resolvedItems.push({
          ...item,
          content: String(row.clean_text ?? ''),
          origin,
          sourceLabel: `${String(row.doc_title ?? docId)} · ${String(row.section_title ?? '')}`,
          docId: String(row.doc_id),
          docTitle: String(row.doc_title ?? docId),
          relPath: String(row.rel_path ?? ''),
          sectionTitle: String(row.section_title ?? ''),
          entryKey: String(row.entry_key),
          entryDate: row.entry_date ? String(row.entry_date) : undefined,
          sourceRef: row.source_ref ? String(row.source_ref) : undefined,
        });
        continue;
      }
      const value = item.objectType === 'rule' ? getCollaborationRule(item.objectId)
        : item.objectType === 'goal' ? goals.get(item.objectId)
          : item.objectType === 'priority' ? priorities.get(item.objectId)
            : undefined;
      if (!value) continue;
      const content = 'statement' in value ? value.statement
        : 'desiredOutcome' in value ? `${value.title}: ${value.desiredOutcome}`
          : `${value.targetType}: ${value.targetId}`;
      resolvedItems.push({ ...item, content, origin: 'observed', sourceLabel: item.objectType });
    }
    return c.json({ audit, resolvedItems });
  });
  authenticated.post('/api/turns/:turnId/execution-context/feedback', write, async (c) => {
    const input = await body(c);
    const rating = input?.rating;
    if (rating !== 'helpful' && rating !== 'irrelevant') return c.json({ error: 'Invalid feedback rating' }, 400);
    const saved = recordExecutionContextFeedback({
      turnId: c.req.param('turnId'), rating,
      ...(typeof input?.reason === 'string' ? { reason: input.reason } : {}),
    });
    return saved ? c.json({ ok: true }) : c.json({ error: 'Execution context not found' }, 404);
  });
}
