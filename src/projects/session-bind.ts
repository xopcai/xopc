import { projectWorkspacePath } from '../session/session-workspace.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { SESSION_IS_CHANNEL_CHAT_SQL } from '../storage/sqlite/session-identity-sql.js';

function readProjectWorkspace(projectId: string): { exists: boolean; workspacePath: string | null } {
  const row = getSqliteDatabase()
    .prepare(`SELECT workspace_root FROM projects WHERE project_id = ?`)
    .get(projectId) as { workspace_root: string | null } | undefined;
  if (!row) {
    return { exists: false, workspacePath: null };
  }
  return {
    exists: true,
    workspacePath: projectWorkspacePath({ workspaceRoot: row.workspace_root ?? undefined }),
  };
}

function assertProjectExists(projectId: string): string | null {
  const project = readProjectWorkspace(projectId);
  if (!project.exists) {
    throw new Error(`Project not found: ${projectId}`);
  }
  return project.workspacePath;
}

function assertSessionExists(conversationId: string): void {
  const row = getSqliteDatabase().prepare(`SELECT 1 FROM sessions WHERE conversation_id = ?`).get(conversationId);
  if (!row) throw new Error(`Session not found: ${conversationId}`);
}

export function bindSessionToProject(conversationId: string, projectId: string): void {
  const projectWorkspace = assertProjectExists(projectId);
  assertSessionExists(conversationId);
  runSqliteWriteTransaction((db) => {
    const now = Date.now();
    db.prepare(`UPDATE sessions SET project_id = ?, updated_at = ? WHERE conversation_id = ?`).run(projectId, now, conversationId);
    if (projectWorkspace) {
      // Align transcript cwd and clear stale working directory override so project-scoped deep recall stays consistent.
      db.prepare(
        `UPDATE transcripts SET cwd = ?
         WHERE transcript_id = (SELECT active_transcript_id FROM sessions WHERE conversation_id = ?)`,
      ).run(projectWorkspace, conversationId);
      db.prepare(
        `UPDATE session_config SET working_directory_override = NULL, updated_at = ?
         WHERE conversation_id = ? AND working_directory_override IS NOT NULL`,
      ).run(now, conversationId);
    }
    db.prepare(`UPDATE projects SET last_active_at = ?, updated_at = ? WHERE project_id = ?`).run(now, now, projectId);
  });
}

export function unbindSessionFromProject(conversationId: string): void {
  assertSessionExists(conversationId);
  runSqliteWriteTransaction((db) => {
    db.prepare(`UPDATE sessions SET project_id = NULL, updated_at = ? WHERE conversation_id = ?`).run(Date.now(), conversationId);
  });
}

export function listProjectConversationIds(projectId: string, limit = 100, offset = 0, channelOnly = false): string[] {
  assertProjectExists(projectId);
  const rows = getSqliteDatabase()
    .prepare(`SELECT s.conversation_id FROM sessions s WHERE s.project_id = ?
      ${channelOnly ? `AND s.hidden_from_session_list = 0 AND ${SESSION_IS_CHANNEL_CHAT_SQL}` : ''}
      ORDER BY s.updated_at DESC LIMIT ? OFFSET ?`)
    .all(projectId, Math.min(500, Math.max(1, Math.floor(limit))), Math.max(0, Math.floor(offset))) as Array<{ conversation_id: string }>;
  return rows.map((row) => row.conversation_id);
}

export function bindSessionsToProject(conversationIds: string[], projectId: string): void {
  const projectWorkspace = assertProjectExists(projectId);
  runSqliteWriteTransaction((db) => {
    const now = Date.now();
    const stmt = db.prepare(`UPDATE sessions SET project_id = ?, updated_at = ? WHERE conversation_id = ?`);
    const updateCwd = projectWorkspace
      ? db.prepare(
          `UPDATE transcripts SET cwd = ?
           WHERE transcript_id = (SELECT active_transcript_id FROM sessions WHERE conversation_id = ?)`,
        )
      : null;
    const clearOverride = projectWorkspace
      ? db.prepare(
          `UPDATE session_config SET working_directory_override = NULL, updated_at = ?
           WHERE conversation_id = ? AND working_directory_override IS NOT NULL`,
        )
      : null;
    for (const key of conversationIds) {
      stmt.run(projectId, now, key);
      if (projectWorkspace && updateCwd && clearOverride) {
        updateCwd.run(projectWorkspace, key);
        clearOverride.run(now, key);
      }
    }
    db.prepare(`UPDATE projects SET last_active_at = ?, updated_at = ? WHERE project_id = ?`).run(now, now, projectId);
  });
}

export function moveSessionToProject(conversationId: string, targetProjectId: string): void {
  bindSessionToProject(conversationId, targetProjectId);
}
