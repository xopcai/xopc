import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { searchSessionTranscript } from '../storage/sqlite/transcript-repository.js';
import { buildReviewDiffBundle, resolveGitRoot } from '../review/review-git.js';

export { getTuiJob, listTuiJobs, resizeTuiJob, stopTuiJob, writeTuiJob, type TuiJob } from '../agent/commands/tui-jobs.js';

export async function getTuiWorkspaceDiff(workspace: string): Promise<string> {
  const bundle = await buildReviewDiffBundle(await resolveGitRoot(workspace), { kind: 'uncommitted' });
  if (!bundle.diff) return 'Working tree is clean.';
  return bundle.diff.length > 1_000_000 ? `${bundle.diff.slice(0, 1_000_000)}\n[Diff preview truncated; inspect the full working tree with Git.]` : bundle.diff;
}

export interface TuiHistoryMatch { rowNumber: number; role: string; preview: string }

export function searchTuiHistory(conversationId: string, query: string): TuiHistoryMatch[] {
  if (!query.trim() || query.length > 1000) throw new Error('Search needs 1–1000 characters.');
  const matches = searchSessionTranscript(conversationId, query, { limit: 20, matchMode: 'phrase' });
  if (!matches.length) return [];
  const rows = getSqliteDatabase().prepare(`WITH ordered AS (
    SELECT e.entry_id, ROW_NUMBER() OVER (ORDER BY t.created_at, t.rowid, e.seq) AS rowNumber
    FROM transcript_entries e JOIN transcripts t ON t.transcript_id = e.transcript_id
    WHERE t.conversation_id = ? AND (t.status = 'active' OR t.archive_reason IN ('reset', 'stale'))
  ) SELECT entry_id, rowNumber FROM ordered WHERE entry_id IN (${matches.map(() => '?').join(',')})`)
    .all(conversationId, ...matches.map(match => match.entryId)) as Array<{ entry_id: string; rowNumber: number }>;
  const positions = new Map(rows.map(row => [row.entry_id, row.rowNumber]));
  return matches.filter(match => positions.has(match.entryId)).map(match => ({ rowNumber: positions.get(match.entryId)!, role: match.role ?? 'context', preview: match.content.slice(0, 400) }));
}
