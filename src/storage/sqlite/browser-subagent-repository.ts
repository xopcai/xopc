import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { foldOlderBrowserObservations } from '../../browser/observation/fold-history.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

const MAX_TRANSCRIPT_JSON_CHARS = 120_000;
const MAX_SUMMARY_CHARS = 4_000;

export interface StoredBrowserSubagentSession {
  resumeId: string;
  parentConversationId?: string;
  browserTarget?: 'builtin' | 'chrome';
  workspace: string;
  browserSessionId?: string;
  lastUrl?: string;
  summary?: string;
  messages: AgentMessage[];
  updatedAt: number;
  expiresAt: number;
}

type Row = {
  resume_id: string;
  parent_conversation_id: string | null;
  browser_target: 'builtin' | 'chrome' | null;
  workspace: string;
  browser_session_id: string | null;
  last_url: string | null;
  summary: string | null;
  transcript_json: string;
  updated_at_ms: number;
  expires_at_ms: number;
};

function stripScreenshotsFromMessage(message: AgentMessage): AgentMessage {
  if (!('content' in message) || !Array.isArray(message.content)) return message;
  let changed = false;
  const nextContent = message.content.map((part) => {
    if (part && typeof part === 'object' && 'type' in part && part.type === 'image') {
      changed = true;
      return { type: 'text' as const, text: '[Screenshot omitted in persisted checkpoint]' };
    }
    return part;
  });
  return changed ? ({ ...message, content: nextContent } as AgentMessage) : message;
}

/**
 * Fold older browser observations, strip base64 images, and cap serialized transcript size
 * so durable subagent checkpoints stay small in SQLite.
 */
export function compactBrowserSubagentMessages(messages: readonly AgentMessage[]): AgentMessage[] {
  if (messages.length === 0) return [];
  const folded = foldOlderBrowserObservations([...messages], 1, 2).map(stripScreenshotsFromMessage);
  let serialized = JSON.stringify(folded);
  if (serialized.length <= MAX_TRANSCRIPT_JSON_CHARS) return folded;

  const trimmed = [...folded];
  while (trimmed.length > 2 && serialized.length > MAX_TRANSCRIPT_JSON_CHARS) {
    trimmed.shift();
    serialized = JSON.stringify(trimmed);
  }
  if (serialized.length <= MAX_TRANSCRIPT_JSON_CHARS) return trimmed;
  return trimmed.slice(-1);
}

function decodeRow(row: Row): StoredBrowserSubagentSession {
  let messages: AgentMessage[] = [];
  try {
    const parsed = JSON.parse(row.transcript_json);
    if (Array.isArray(parsed)) messages = parsed as AgentMessage[];
  } catch {
    messages = [];
  }
  return {
    resumeId: row.resume_id,
    parentConversationId: row.parent_conversation_id ?? undefined,
    browserTarget: row.browser_target ?? undefined,
    workspace: row.workspace,
    browserSessionId: row.browser_session_id ?? undefined,
    lastUrl: row.last_url ?? undefined,
    summary: row.summary ?? undefined,
    messages,
    updatedAt: row.updated_at_ms,
    expiresAt: row.expires_at_ms,
  };
}

export function saveBrowserSubagentSession(params: {
  resumeId: string;
  parentConversationId?: string;
  browserTarget?: 'builtin' | 'chrome';
  workspace: string;
  browserSessionId?: string;
  lastUrl?: string;
  summary?: string;
  messages?: readonly AgentMessage[];
  updatedAt: number;
  expiresAt: number;
}): void {
  const compacted = compactBrowserSubagentMessages(params.messages ?? []);
  const transcriptJson = JSON.stringify(compacted);
  const summary = params.summary ? params.summary.slice(0, MAX_SUMMARY_CHARS) : null;
  runSqliteWriteTransaction((db) => {
    db.prepare(`
      INSERT INTO browser_subagent_sessions (
        resume_id, parent_conversation_id, browser_target, workspace,
        browser_session_id, last_url, summary, transcript_json,
        updated_at_ms, expires_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(resume_id) DO UPDATE SET
        parent_conversation_id = excluded.parent_conversation_id,
        browser_target = excluded.browser_target,
        workspace = excluded.workspace,
        browser_session_id = excluded.browser_session_id,
        last_url = excluded.last_url,
        summary = excluded.summary,
        transcript_json = excluded.transcript_json,
        updated_at_ms = excluded.updated_at_ms,
        expires_at_ms = excluded.expires_at_ms
    `).run(
      params.resumeId,
      params.parentConversationId ?? null,
      params.browserTarget ?? null,
      params.workspace,
      params.browserSessionId ?? null,
      params.lastUrl ?? null,
      summary,
      transcriptJson,
      params.updatedAt,
      params.expiresAt,
    );
  });
}

export function getBrowserSubagentSession(
  resumeId: string,
  parentConversationId?: string,
  now = Date.now(),
): StoredBrowserSubagentSession | undefined {
  const row = getSqliteDatabase()
    .prepare('SELECT * FROM browser_subagent_sessions WHERE resume_id = ?')
    .get(resumeId) as Row | undefined;
  if (!row) return undefined;
  if (row.expires_at_ms <= now) {
    deleteBrowserSubagentSession(resumeId);
    return undefined;
  }
  if (row.parent_conversation_id && row.parent_conversation_id !== parentConversationId) {
    return undefined;
  }
  return decodeRow(row);
}

export function touchBrowserSubagentSession(resumeId: string, updatedAt: number, expiresAt: number): void {
  runSqliteWriteTransaction((db) => {
    db.prepare('UPDATE browser_subagent_sessions SET updated_at_ms = ?, expires_at_ms = ? WHERE resume_id = ?')
      .run(updatedAt, expiresAt, resumeId);
  });
}

export function deleteBrowserSubagentSession(resumeId: string): boolean {
  return runSqliteWriteTransaction((db) => {
    const res = db.prepare('DELETE FROM browser_subagent_sessions WHERE resume_id = ?').run(resumeId);
    return Number(res.changes) > 0;
  });
}

export function pruneExpiredBrowserSubagentSessions(now = Date.now()): number {
  return runSqliteWriteTransaction((db) => {
    const res = db.prepare('DELETE FROM browser_subagent_sessions WHERE expires_at_ms <= ?').run(now);
    return Number(res.changes);
  });
}
