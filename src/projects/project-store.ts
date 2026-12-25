import { randomUUID } from 'node:crypto';

import { buildGlobalSearchFtsQuery, buildTrigramSearchQuery } from '../storage/sqlite/fts.js';
import { SESSION_IS_AUTOMATION_OR_SCHEDULED_SQL } from '../storage/sqlite/session-identity-sql.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import type {
  CreateProjectInput,
  Project,
  ProjectHealth,
  ProjectListQuery,
  ProjectListResult,
  ProjectMilestone,
  ProjectStatus,
  ProjectUpdate,
  SidebarProjectListQuery,
  ProjectWithDetails,
  UpdateProjectInput,
} from './types.js';

export type ProjectRow = {
  project_id: string;
  name: string;
  slug: string;
  description: string | null;
  status: string;
  default_agent_id: string | null;
  workspace_root: string | null;
  execution_mode: Project['executionMode'];
  brief: string | null;
  instructions: string | null;
  outcome: string | null;
  success_criteria_json: string;
  scope_json: string;
  non_goals_json: string;
  health: string;
  owner_id: string | null;
  target_at: number | null;
  version: number;
  created_at: number;
  updated_at: number;
  last_active_at: number | null;
  pinned_at: number | null;
};

function trimOptional(value: string | null | undefined): string | undefined {
  if (value == null) return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function nullableText(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function projectFromRow(row: ProjectRow): Project {
  return {
    id: row.project_id,
    name: row.name,
    slug: row.slug,
    description: row.description ?? undefined,
    status: row.status as ProjectStatus,
    defaultAgentId: row.default_agent_id ?? undefined,
    workspaceRoot: row.workspace_root ?? undefined,
    executionMode: row.execution_mode,
    brief: row.brief ?? undefined,
    instructions: row.instructions ?? undefined,
    outcome: row.outcome ?? undefined,
    successCriteria: JSON.parse(row.success_criteria_json) as string[],
    scope: JSON.parse(row.scope_json) as Record<string, unknown>,
    nonGoals: JSON.parse(row.non_goals_json) as string[],
    health: row.health as Project['health'],
    ownerId: row.owner_id ?? undefined,
    targetAt: row.target_at ?? undefined,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastActiveAt: row.last_active_at ?? undefined,
    pinnedAt: row.pinned_at ?? undefined,
  };
}

function clampLimit(limit: number | undefined, fallback = 50): number {
  return Math.min(500, Math.max(1, Math.floor(limit ?? fallback)));
}

function normalizeName(name: string | undefined): string {
  const trimmed = name?.trim() ?? '';
  if (!trimmed) throw new Error('Project name is required');
  return trimmed;
}

export function slugifyProjectName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || `project-${Date.now()}`;
}

function projectSortColumn(sortBy: ProjectListQuery['sortBy']): string {
  switch (sortBy) {
    case 'createdAt':
      return 'created_at';
    case 'name':
      return 'LOWER(name)';
    case 'updatedAt':
    default:
      return 'updated_at';
  }
}

function projectSortExpression(sortBy: ProjectListQuery['sortBy']): string {
  const column = projectSortColumn(sortBy);
  return column === 'LOWER(name)' ? 'LOWER(p.name)' : `p.${column}`;
}

function projectFtsContent(project: Project): string {
  return [
    project.name,
    project.slug,
    project.description,
    project.workspaceRoot,
    project.brief,
    project.instructions,
    project.outcome,
    ...project.successCriteria,
    ...project.nonGoals,
    project.defaultAgentId,
  ]
    .filter((value): value is string => Boolean(value?.trim()))
    .join('\n');
}

function syncProjectFts(
  db: ReturnType<typeof getSqliteDatabase>,
  project: Project,
): void {
  db.prepare(`DELETE FROM projects_fts WHERE project_id = ?`).run(project.id);
  db.prepare(`INSERT INTO projects_fts (content, project_id) VALUES (?, ?)`).run(
    projectFtsContent(project),
    project.id,
  );
}

export class ProjectStore {
  listMilestones(projectId: string): ProjectMilestone[] {
    const rows = getSqliteDatabase().prepare(
      `SELECT * FROM project_milestones WHERE project_id = ? ORDER BY sort_order, created_at`,
    ).all(projectId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.milestone_id),
      projectId: String(row.project_id),
      title: String(row.title),
      description: row.description == null ? undefined : String(row.description),
      status: row.status as ProjectMilestone['status'],
      targetAt: row.target_at == null ? undefined : Number(row.target_at),
      sortOrder: Number(row.sort_order),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    }));
  }

  createMilestone(projectId: string, input: {
    title: string;
    description?: string;
    status?: ProjectMilestone['status'];
    targetAt?: number;
    sortOrder?: number;
  }): ProjectMilestone {
    if (!this.get(projectId)) throw new Error(`Project not found: ${projectId}`);
    const title = normalizeName(input.title);
    const now = Date.now();
    const id = randomUUID();
    getSqliteDatabase().prepare(
      `INSERT INTO project_milestones
        (milestone_id, project_id, title, description, status, target_at, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, projectId, title, trimOptional(input.description) ?? null, input.status ?? 'planned',
      input.targetAt ?? null, Math.floor(input.sortOrder ?? 0), now, now);
    return this.listMilestones(projectId).find((item) => item.id === id)!;
  }

  updateMilestone(projectId: string, milestoneId: string, input: Partial<{
    title: string;
    description: string | null;
    status: ProjectMilestone['status'];
    targetAt: number | null;
    sortOrder: number;
  }>): ProjectMilestone {
    const current = this.listMilestones(projectId).find((item) => item.id === milestoneId);
    if (!current) throw new Error(`Milestone not found: ${milestoneId}`);
    const next = {
      ...current,
      ...(input.title !== undefined ? { title: normalizeName(input.title) } : {}),
      ...(input.description !== undefined ? { description: nullableText(input.description) ?? undefined } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.targetAt !== undefined ? { targetAt: input.targetAt ?? undefined } : {}),
      ...(input.sortOrder !== undefined ? { sortOrder: Math.floor(input.sortOrder) } : {}),
      updatedAt: Math.max(Date.now(), current.updatedAt + 1),
    };
    getSqliteDatabase().prepare(
      `UPDATE project_milestones SET title = ?, description = ?, status = ?, target_at = ?,
        sort_order = ?, updated_at = ? WHERE milestone_id = ? AND project_id = ?`,
    ).run(next.title, next.description ?? null, next.status, next.targetAt ?? null,
      next.sortOrder, next.updatedAt, milestoneId, projectId);
    return next;
  }

  deleteMilestone(projectId: string, milestoneId: string): boolean {
    return getSqliteDatabase().prepare(
      `DELETE FROM project_milestones WHERE milestone_id = ? AND project_id = ?`,
    ).run(milestoneId, projectId).changes > 0;
  }

  listUpdates(projectId: string, limit = 20): ProjectUpdate[] {
    const rows = getSqliteDatabase().prepare(
      `SELECT * FROM project_updates WHERE project_id = ? ORDER BY created_at DESC LIMIT ?`,
    ).all(projectId, clampLimit(limit, 20)) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.update_id),
      projectId: String(row.project_id),
      health: row.health as ProjectHealth,
      summary: String(row.summary),
      progress: JSON.parse(String(row.progress_json)) as string[],
      risks: JSON.parse(String(row.risks_json)) as string[],
      nextSteps: JSON.parse(String(row.next_steps_json)) as string[],
      actor: JSON.parse(String(row.actor_json)) as Record<string, unknown>,
      createdAt: Number(row.created_at),
    }));
  }

  createUpdate(projectId: string, input: {
    health: ProjectHealth;
    summary: string;
    progress?: string[];
    risks?: string[];
    nextSteps?: string[];
    actor: Record<string, unknown>;
  }): ProjectUpdate {
    if (!this.get(projectId)) throw new Error(`Project not found: ${projectId}`);
    const id = randomUUID();
    const createdAt = Date.now();
    const summary = normalizeName(input.summary);
    runSqliteWriteTransaction((db) => {
      db.prepare(
        `INSERT INTO project_updates
          (update_id, project_id, health, summary, progress_json, risks_json, next_steps_json, actor_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, projectId, input.health, summary, JSON.stringify(input.progress ?? []),
        JSON.stringify(input.risks ?? []), JSON.stringify(input.nextSteps ?? []), JSON.stringify(input.actor), createdAt);
      db.prepare(`UPDATE projects SET health = ?, updated_at = ?, version = version + 1 WHERE project_id = ?`)
        .run(input.health, createdAt, projectId);
    });
    return { id, projectId, health: input.health, summary, progress: input.progress ?? [], risks: input.risks ?? [],
      nextSteps: input.nextSteps ?? [], actor: input.actor, createdAt };
  }

  create(input: CreateProjectInput): Project {
    const now = Date.now();
    const name = normalizeName(input.name);
    const slug = input.slug?.trim() || slugifyProjectName(name);
    const project: Project = {
      id: randomUUID(),
      name,
      slug,
      description: trimOptional(input.description),
      status: 'active',
      defaultAgentId: trimOptional(input.defaultAgentId),
      workspaceRoot: trimOptional(input.workspaceRoot),
      executionMode: input.executionMode ?? 'local_checkout',
      brief: trimOptional(input.brief),
      instructions: trimOptional(input.instructions),
      outcome: trimOptional(input.outcome),
      successCriteria: input.successCriteria?.map((item) => item.trim()).filter(Boolean) ?? [],
      scope: input.scope ?? {},
      nonGoals: input.nonGoals?.map((item) => item.trim()).filter(Boolean) ?? [],
      health: input.health ?? 'unknown',
      ownerId: trimOptional(input.ownerId),
      targetAt: input.targetAt,
      version: 1,
      createdAt: now,
      updatedAt: now,
      lastActiveAt: now,
      pinnedAt: undefined,
    };

    runSqliteWriteTransaction((db) => {
      db.prepare(
        `INSERT INTO projects (
          project_id, name, slug, description, status, default_agent_id, workspace_root, execution_mode,
          brief, instructions, outcome, success_criteria_json, scope_json, non_goals_json,
          health, owner_id, target_at, version,
          created_at, updated_at, last_active_at, pinned_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        project.id,
        project.name,
        project.slug,
        project.description ?? null,
        project.status,
        project.defaultAgentId ?? null,
        project.workspaceRoot ?? null,
        project.executionMode,
        project.brief ?? null,
        project.instructions ?? null,
        project.outcome ?? null,
        JSON.stringify(project.successCriteria),
        JSON.stringify(project.scope),
        JSON.stringify(project.nonGoals),
        project.health,
        project.ownerId ?? null,
        project.targetAt ?? null,
        project.version,
        project.createdAt,
        project.updatedAt,
        project.lastActiveAt ?? null,
        project.pinnedAt ?? null,
      );
      syncProjectFts(db, project);
    });
    return project;
  }

  get(id: string): Project | null {
    const row = getSqliteDatabase()
      .prepare(`SELECT * FROM projects WHERE project_id = ?`)
      .get(id) as ProjectRow | undefined;
    return row ? projectFromRow(row) : null;
  }

  findBySlug(slug: string): Project | null {
    const row = getSqliteDatabase()
      .prepare(`SELECT * FROM projects WHERE slug = ?`)
      .get(slug.trim()) as ProjectRow | undefined;
    return row ? projectFromRow(row) : null;
  }

  list(query: ProjectListQuery = {}): ProjectListResult {
    const conditions: string[] = [
      `NOT EXISTS (SELECT 1 FROM local_apps la WHERE la.project_id = p.project_id AND la.source_kind = 'store' AND la.customized = 0)`,
    ];
    const params: Array<string | number> = [];
    if (query.resourceRestriction) {
      const scope = query.resourceRestriction.scope;
      if (scope.mode === 'none') conditions.push('0');
      if (scope.mode === 'selected') {
        conditions.push('p.project_id IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify([...scope.ids, ...scope.projectIds]));
      }
    }
    const search = query.search?.trim();
    const ftsQuery = search ? buildGlobalSearchFtsQuery(search, 'and') : '';
    const trigramQuery = search ? buildTrigramSearchQuery(search) : '';
    if (query.status) {
      const statuses = Array.isArray(query.status) ? query.status : [query.status];
      conditions.push(`p.status IN (${statuses.map(() => '?').join(', ')})`);
      params.push(...statuses);
    }
    if (search && query.resourceRestriction) {
      conditions.push("instr(lower(p.name || ' ' || coalesce(p.description, '') || ' ' || coalesce(p.outcome, '')), lower(?)) > 0");
      params.push(search);
    } else if (search) {
      const matchClauses: string[] = [];
      if (ftsQuery) {
        matchClauses.push(
          `p.project_id IN (SELECT d.entity_id FROM global_search_fts JOIN global_search_docs d ON d.doc_id = global_search_fts.rowid WHERE global_search_fts MATCH ? AND d.kind = 'project')`,
        );
        params.push(ftsQuery);
      }
      if (trigramQuery) {
        matchClauses.push(
          `p.project_id IN (SELECT d.entity_id FROM global_search_trigram JOIN global_search_docs d ON d.doc_id = global_search_trigram.rowid WHERE global_search_trigram MATCH ? AND d.kind = 'project')`,
        );
        params.push(trigramQuery);
      }
      if (matchClauses.length > 0) {
        conditions.push(`(${matchClauses.join(' OR ')})`);
      } else {
        conditions.push("instr(lower(p.name || ' ' || coalesce(p.description, '') || ' ' || coalesce(p.brief, '') || ' ' || coalesce(p.outcome, '')), lower(?)) > 0");
        params.push(search);
      }
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = clampLimit(query.limit, 50);
    const offset = Math.max(0, Math.floor(query.offset ?? 0));
    const sortOrder = query.sortOrder === 'asc' ? 'ASC' : 'DESC';
    const sortColumn = projectSortExpression(query.sortBy);
    const db = getSqliteDatabase();
    const total = (db.prepare(`SELECT COUNT(*) AS total FROM projects p ${where}`).get(...params) as { total: number }).total;
    const rows = db
      .prepare(`SELECT p.* FROM projects p ${where} ORDER BY ${sortColumn} ${sortOrder} LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as ProjectRow[];
    return { items: rows.map(projectFromRow), total, limit, offset, hasMore: offset + limit < total };
  }

  listWithSidebarSessions(query: SidebarProjectListQuery = {}): ProjectListResult {
    const projectConditions: string[] = [
      `NOT EXISTS (SELECT 1 FROM local_apps la WHERE la.project_id = p.project_id AND la.source_kind = 'store' AND la.customized = 0)`,
    ];
    const sessionConditions: string[] = [];
    const params: Array<string | number> = [];

    if (query.status) {
      const statuses = Array.isArray(query.status) ? query.status : [query.status];
      projectConditions.push(`p.status IN (${statuses.map(() => '?').join(', ')})`);
      params.push(...statuses);
    }

    if (query.updatedAfter !== undefined) {
      const clauses = [`s.updated_at >= ?`];
      params.push(query.updatedAfter);
      if (query.includePinned) {
        clauses.push(`s.status = 'pinned'`);
      }
      const includeConversationId = query.includeConversationId?.trim();
      if (includeConversationId) {
        clauses.push(`s.conversation_id = ?`);
        params.push(includeConversationId);
      }
      sessionConditions.push(`(${clauses.join(' OR ')})`);
    }

    // A new project must be visible before its first conversation is created,
    // except when filtering specifically for automation/scheduled sessions.
    const systemInternalExclusion = `NOT (s.source_channel = 'automation' AND (COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.systemInternal') END, 0) = 1 OR COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.automationId') END, '') LIKE 'system-memory-%'))`;
    const whereParts = [
      ...projectConditions,
      ...(query.sidebarFilter === 'automation'
        ? [`(s.conversation_id IS NOT NULL AND s.status NOT IN ('archived', 'pinned') AND ${systemInternalExclusion} AND ${SESSION_IS_AUTOMATION_OR_SCHEDULED_SQL}${sessionConditions.length ? ` AND ${sessionConditions.join(' AND ')}` : ''})`]
        : sessionConditions.length ? [`(s.conversation_id IS NULL OR (${sessionConditions.join(' AND ')}))`] : []),
    ];
    const joinSessionType = query.sidebarFilter === 'automation'
      ? `s.session_type IN ('chat', 'cron')`
      : `s.session_type = 'chat'`;
    const where = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';
    const limit = clampLimit(query.limit, 50);
    const offset = Math.max(0, Math.floor(query.offset ?? 0));
    const db = getSqliteDatabase();
    const total = (db
      .prepare(
        `SELECT COUNT(DISTINCT p.project_id) AS total
         FROM projects p
         LEFT JOIN sessions s ON s.project_id = p.project_id
           AND s.hidden_from_session_list = 0 AND ${joinSessionType}
         ${where}`,
      )
      .get(...params) as { total: number }).total;
    const rows = db
      .prepare(
        `SELECT p.*
         FROM projects p
         LEFT JOIN sessions s ON s.project_id = p.project_id
           AND s.hidden_from_session_list = 0 AND ${joinSessionType}
         ${where}
         GROUP BY p.project_id
         ORDER BY
           CASE WHEN p.pinned_at IS NULL THEN 1 ELSE 0 END ASC,
           p.pinned_at DESC,
           p.created_at DESC,
           p.project_id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as ProjectRow[];
    return { items: rows.map(projectFromRow), total, limit, offset, hasMore: offset + limit < total };
  }

  update(id: string, input: UpdateProjectInput): Project {
    const before = this.get(id);
    if (!before) throw new Error(`Project not found: ${id}`);
    const next = {
      ...before,
      ...(input.name !== undefined ? { name: normalizeName(input.name) } : {}),
      ...(input.description !== undefined ? { description: nullableText(input.description) ?? undefined } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.defaultAgentId !== undefined ? { defaultAgentId: nullableText(input.defaultAgentId) ?? undefined } : {}),
      ...(input.workspaceRoot !== undefined ? { workspaceRoot: nullableText(input.workspaceRoot) ?? undefined } : {}),
      ...(input.executionMode !== undefined ? { executionMode: input.executionMode } : {}),
      ...(input.brief !== undefined ? { brief: nullableText(input.brief) ?? undefined } : {}),
      ...(input.instructions !== undefined ? { instructions: nullableText(input.instructions) ?? undefined } : {}),
      ...(input.outcome !== undefined ? { outcome: nullableText(input.outcome) ?? undefined } : {}),
      ...(input.successCriteria !== undefined ? { successCriteria: input.successCriteria.map((item) => item.trim()).filter(Boolean) } : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.nonGoals !== undefined ? { nonGoals: input.nonGoals.map((item) => item.trim()).filter(Boolean) } : {}),
      ...(input.health !== undefined ? { health: input.health } : {}),
      ...(input.ownerId !== undefined ? { ownerId: nullableText(input.ownerId) ?? undefined } : {}),
      ...(input.targetAt !== undefined ? { targetAt: input.targetAt ?? undefined } : {}),
      ...(input.pinnedAt !== undefined ? { pinnedAt: input.pinnedAt ?? undefined } : {}),
      updatedAt: Date.now(),
      version: before.version + 1,
    } satisfies Project;

    runSqliteWriteTransaction((db) => {
      const updated = db.prepare(
        `UPDATE projects SET
          name = ?, description = ?, status = ?, default_agent_id = ?, workspace_root = ?, execution_mode = ?, brief = ?, instructions = ?,
          outcome = ?, success_criteria_json = ?, scope_json = ?, non_goals_json = ?, health = ?, owner_id = ?, target_at = ?,
          pinned_at = ?, updated_at = ?, version = ?
         WHERE project_id = ? AND version = ?`,
      ).run(
        next.name,
        next.description ?? null,
        next.status,
        next.defaultAgentId ?? null,
        next.workspaceRoot ?? null,
        next.executionMode,
        next.brief ?? null,
        next.instructions ?? null,
        next.outcome ?? null,
        JSON.stringify(next.successCriteria),
        JSON.stringify(next.scope),
        JSON.stringify(next.nonGoals),
        next.health,
        next.ownerId ?? null,
        next.targetAt ?? null,
        next.pinnedAt ?? null,
        next.updatedAt,
        next.version,
        id,
        before.version,
      );
      if (updated.changes !== 1) throw new Error(`Project update conflict: ${id}`);
      syncProjectFts(db, next);
    });
    return this.get(id)!;
  }

  delete(id: string): void {
    runSqliteWriteTransaction((db) => {
      db.prepare(`UPDATE sessions SET project_id = NULL WHERE project_id = ?`).run(id);
      db.prepare(`UPDATE tasks SET project_id = NULL WHERE project_id = ?`).run(id);
      db.prepare(`UPDATE automations SET project_id = NULL WHERE project_id = ?`).run(id);
      db.prepare(`UPDATE knowledge_items SET status = 'archived', updated_at = ?
        WHERE scope_type = 'project' AND scope_id = ?`).run(Date.now(), id);
      db.prepare(`DELETE FROM projects_fts WHERE project_id = ?`).run(id);
      db.prepare(`DELETE FROM projects WHERE project_id = ?`).run(id);
    });
  }

  getSessionCount(id: string): number {
    return (getSqliteDatabase()
      .prepare(`SELECT COUNT(*) AS total FROM sessions WHERE project_id = ? AND hidden_from_session_list = 0`)
      .get(id) as { total: number }).total;
  }

  getTaskCount(id: string): number {
    return (getSqliteDatabase().prepare(`SELECT COUNT(*) AS total FROM tasks WHERE project_id = ?`).get(id) as { total: number }).total;
  }

  getActiveTaskCount(id: string): number {
    return (getSqliteDatabase()
      .prepare(`SELECT COUNT(*) AS total FROM tasks
        WHERE project_id = ? AND phase <> 'closed'`)
      .get(id) as { total: number }).total;
  }

  getRecentSessions(id: string, limit = 5): ProjectWithDetails['recentSessions'] {
    const rows = getSqliteDatabase()
      .prepare(
        `SELECT conversation_id, name, updated_at, agent_id FROM sessions
         WHERE project_id = ? AND hidden_from_session_list = 0 ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(id, clampLimit(limit, 5)) as Array<{ conversation_id: string; name: string | null; updated_at: number; agent_id: string }>;
    return rows.map((row) => ({
      key: row.conversation_id,
      name: row.name ?? undefined,
      updatedAt: new Date(row.updated_at).toISOString(),
      agentId: row.agent_id,
    }));
  }

  getWithDetails(id: string): ProjectWithDetails | null {
    const project = this.get(id);
    if (!project) return null;
    return {
      ...project,
      sessionCount: this.getSessionCount(id),
      taskCount: this.getTaskCount(id),
      activeTaskCount: this.getActiveTaskCount(id),
      recentSessions: this.getRecentSessions(id),
      milestones: this.listMilestones(id),
      recentUpdates: this.listUpdates(id),
    };
  }

  generateSlug(name: string): string {
    const base = slugifyProjectName(name);
    let candidate = base;
    let counter = 2;
    while (this.findBySlug(candidate)) {
      candidate = `${base}-${counter}`;
      counter += 1;
    }
    return candidate;
  }
}
