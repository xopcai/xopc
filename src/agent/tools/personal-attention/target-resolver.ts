import { isActionableOneShotWait } from '../../../personal-agent/proactivity/one-shot-follow-up.js';
import {
  getMatter,
  listMatters,
  type FollowUpMatter,
} from '../../../proactive-hub/matters.js';
import { getSessionInputById, getSessionInputState } from '../../../storage/sqlite/session-input-repository.js';
import { readCurrentTranscriptId } from '../../../storage/sqlite/session-instance-repository.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';

export interface UserTurnSource {
  entryId: string;
  payloadJson: string;
  sessionInputId?: string;
  contextTaskIds: string[];
}

export function resolveCurrentUserTurnSource(conversationId: string): UserTurnSource | undefined {
  const db = getSqliteDatabase();
  const transcriptId = readCurrentTranscriptId(db, conversationId);
  if (!transcriptId) return undefined;

  const activeInputId = getSessionInputState(conversationId).activeInputId ?? undefined;
  const activeInput = activeInputId ? getSessionInputById(conversationId, activeInputId) : null;
  let row: { entry_id: string; payload_json: string } | undefined;

  if (activeInput) {
    row = db.prepare(`
      SELECT entry_id, payload_json
      FROM transcript_entries
      WHERE transcript_id = ? AND role = 'user'
        AND COALESCE(json_extract(payload_json, '$.metadata.hiddenFromClient'), 0) = 0
        AND (
          json_extract(payload_json, '$.metadata.clientMessageId') = ?
          OR (? IS NOT NULL AND json_extract(payload_json, '$.turnId') = ?)
        )
      ORDER BY seq DESC
      LIMIT 1
    `).get(
      transcriptId,
      activeInput.clientMessageId,
      activeInput.runId ?? null,
      activeInput.runId ?? null,
    ) as { entry_id: string; payload_json: string } | undefined;
  }

  if (!row) {
    row = db.prepare(`
      SELECT entry_id, payload_json
      FROM transcript_entries
      WHERE transcript_id = ? AND role = 'user'
        AND COALESCE(json_extract(payload_json, '$.metadata.hiddenFromClient'), 0) = 0
      ORDER BY seq DESC
      LIMIT 1
    `).get(transcriptId) as { entry_id: string; payload_json: string } | undefined;
  }
  if (!row) return undefined;

  const parsedPayload = JSON.parse(row.payload_json) as {
    metadata?: { sourceContexts?: Array<{ kind?: unknown; sourceId?: unknown }> };
  };
  const inputTaskIds = (activeInput?.contextRefs ?? [])
    .filter(ref => ref.kind === 'task' && typeof ref.sourceId === 'string' && ref.sourceId.trim())
    .map(ref => ref.sourceId.trim());
  const metadataTaskIds = (parsedPayload.metadata?.sourceContexts ?? [])
    .filter(ref => ref?.kind === 'task' && typeof ref.sourceId === 'string' && ref.sourceId.trim())
    .map(ref => String(ref.sourceId).trim());
  const contextTaskIds = [...new Set([...inputTaskIds, ...metadataTaskIds])];

  return {
    entryId: row.entry_id,
    payloadJson: row.payload_json,
    ...(activeInput?.id ? { sessionInputId: activeInput.id } : {}),
    contextTaskIds,
  };
}

export function linkedConversationWaitingTaskIds(conversationId: string): string[] {
  const db = getSqliteDatabase();
  const originRows = db.prepare(`
    SELECT DISTINCT l.task_id
    FROM task_origin_links l
    JOIN tasks t ON t.task_id = l.task_id
    WHERE l.conversation_id = ? AND t.phase != 'closed'
    ORDER BY t.updated_at DESC
    LIMIT 10
  `).all(conversationId) as Array<{ task_id: string }>;
  const deliveryRows = db.prepare(`
    SELECT DISTINCT r.task_id
    FROM task_result_deliveries d
    JOIN task_runs r ON r.run_id = d.task_run_id
    JOIN tasks t ON t.task_id = r.task_id
    WHERE d.conversation_id = ? AND t.phase != 'closed'
    ORDER BY d.created_at DESC
    LIMIT 10
  `).all(conversationId) as Array<{ task_id: string }>;

  const runs = new TaskRunRepository();
  const allIds = [...new Set([...originRows.map(r => r.task_id), ...deliveryRows.map(r => r.task_id)])];
  return allIds.filter(taskId => runs.listActiveWaits(taskId).some(isActionableOneShotWait));
}

export function matchByUtterance<T>(items: T[], text: string, labelOf: (item: T) => string): T[] {
  const normalizedText = text.toLocaleLowerCase();
  const hits = items.filter(item => {
    const label = labelOf(item).trim().toLocaleLowerCase();
    if (!label) return false;
    if (normalizedText.includes(label)) return true;
    const tokens = label.split(/[\s·,，。：:()（）/\-_]+/u).filter(tok => tok.length >= 2);
    return tokens.some(tok => normalizedText.includes(tok));
  });
  return hits.length > 0 ? hits : items;
}

export function resolveTargetMatter(
  ownerId: string,
  id: string | undefined,
  utterance: string,
): { matter?: FollowUpMatter; ambiguous?: FollowUpMatter[] } {
  const active = listMatters(ownerId, { includeClosed: false });
  if (id) {
    return { matter: getMatter(ownerId, id) };
  }
  if (active.length === 0) return {};
  if (active.length === 1) return { matter: active[0] };
  const narrowed = matchByUtterance(active, utterance, m => `${m.title} ${m.goal}`);
  if (narrowed.length === 1) return { matter: narrowed[0] };
  return { ambiguous: narrowed };
}
