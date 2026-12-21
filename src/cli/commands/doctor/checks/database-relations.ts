import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { requireNodeSqlite } from '../../../../infra/node-sqlite.js';
import { XOPC_DB_FILENAME } from '../../../../storage/sqlite/paths.js';

import { getSqliteDatabase, requireXopcDatabase } from '../../../../storage/sqlite/index.js';
import type { CheckResult, DoctorContext } from '../types.js';

const IMPLICIT_RELATION_CHECKS = [
  ['session active transcript', `SELECT COUNT(*) AS count FROM sessions s
    LEFT JOIN transcripts t ON t.transcript_id = s.active_transcript_id
    WHERE t.transcript_id IS NULL`],
  ['session project', `SELECT COUNT(*) AS count FROM sessions s
    LEFT JOIN projects p ON p.project_id = s.project_id
    WHERE s.project_id IS NOT NULL AND p.project_id IS NULL`],
  ['queued session input', `SELECT COUNT(*) AS count FROM session_inputs i
    LEFT JOIN sessions s ON s.conversation_id = i.conversation_id
    WHERE s.conversation_id IS NULL`],
  ['note recording', `SELECT COUNT(*) AS count FROM note_recordings r
    LEFT JOIN notes n ON n.note_id = r.note_id
    WHERE n.note_id IS NULL`],
  ['local app active release', `SELECT COUNT(*) AS count FROM local_apps a
    LEFT JOIN local_app_releases r ON r.release_id = a.active_release_id
    WHERE a.active_release_id IS NOT NULL AND r.release_id IS NULL`],
  ['automation run owner', `SELECT COUNT(*) AS count FROM automation_runs r
    LEFT JOIN automations a ON a.automation_id = r.automation_id
    WHERE a.automation_id IS NULL`],
  ['automation run event', `SELECT COUNT(*) AS count FROM automation_run_events e
    LEFT JOIN automation_runs r ON r.run_id = e.run_id
    WHERE r.run_id IS NULL`],
  ['automation event delivery owner', `SELECT COUNT(*) AS count FROM automation_event_deliveries d
    LEFT JOIN automations a ON a.automation_id = d.automation_id
    WHERE a.automation_id IS NULL`],
] as const;

// Older builds dropped non-store specialists during the v327 upgrade.
function checkSpecialistBackup(stateDir: string, issues: string[]): void {
  try {
    const latest = readdirSync(stateDir, { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.startsWith(XOPC_DB_FILENAME + '.pre-upgrade-v'))
      .filter(entry => {
        const version = Number(/pre-upgrade-v(\d+)-[a-f0-9-]+\.bak$/.exec(entry.name)?.[1]);
        return version >= 205 && version < 327;
      })
      .map(entry => join(stateDir, entry.name))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    if (!latest) return;
    const { DatabaseSync } = requireNodeSqlite();
    const backup = new DatabaseSync(latest, { readOnly: true });
    try {
      const current = getSqliteDatabase().prepare('SELECT 1 FROM agents WHERE id = ?');
      const missing = backup.prepare(`SELECT id FROM agents WHERE deleted_at IS NULL
        AND id IN ('conductor', 'researcher', 'writer', 'data-analyst', 'creative')`)
        .all().filter(row => !current.get(row.id)).map(row => row.id);
      if (missing.length) issues.push(
        `Possible v327 agent loss (${missing.join(', ')}). Compare a copy of ${latest} with the current catalog. Recreate missing profiles and review routing without overwriting the current database.`,
      );
    } finally {
      backup.close();
    }
  } catch {
    issues.push('Could not compare the pre-v327 agent backup. Check backup access and integrity.');
  }
}

export async function checkDatabaseRelations(ctx: DoctorContext): Promise<CheckResult> {
  if (!ctx.options.deep) {
    return {
      id: 'database-relations', label: 'Database relations', status: 'skip',
      message: 'Deep mode off; relation scan skipped.', hints: ['Run: xopc doctor --deep'],
    };
  }
  if (!existsSync(ctx.configPath)) {
    return {
      id: 'database-relations', label: 'Database relations', status: 'skip',
      message: 'No config file; skipped.', hints: [],
    };
  }

  requireXopcDatabase();
  const db = getSqliteDatabase();
  const issues: string[] = [];
  checkSpecialistBackup(ctx.stateDir, issues);

  const tables = new Set((db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>)
    .map((row) => row.name));
  for (const table of tables) {
    const escaped = table.replaceAll('"', '""');
    const foreignKeys = db.prepare(`PRAGMA foreign_key_list("${escaped}")`).all() as Array<{ table: string }>;
    for (const foreignKey of foreignKeys) {
      if (!tables.has(foreignKey.table)) issues.push(`missing foreign-key target ${table} -> ${foreignKey.table}`);
    }
  }

  const violations = db.prepare('PRAGMA foreign_key_check').all() as Array<{
    table: string;
    rowid: number | null;
    parent: string;
  }>;
  for (const violation of violations.slice(0, 20)) {
    issues.push(`foreign-key violation ${violation.table} row ${violation.rowid ?? '?'} -> ${violation.parent}`);
  }

  for (const [label, sql] of IMPLICIT_RELATION_CHECKS) {
    const row = db.prepare(sql).get() as { count: number };
    if (row.count > 0) issues.push(`${row.count} orphan ${label} record(s)`);
  }

  return issues.length === 0
    ? {
        id: 'database-relations', label: 'Database relations', status: 'pass',
        message: 'Foreign-key and core implicit relations OK.', hints: [],
      }
    : {
        id: 'database-relations', label: 'Database relations', status: 'warn',
        message: `${issues.length} database relation issue(s).`, hints: issues.slice(0, 20),
      };
}
