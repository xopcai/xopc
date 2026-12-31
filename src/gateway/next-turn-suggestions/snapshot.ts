import {
  parseTurnOutcome,
  PROACTIVE_MESSAGE_TYPE,
  TASK_RESULT_DELIVERY_TYPE,
} from '@xopcai/gateway-contract';

import { getSessionMetadata, getCurrentTranscriptId } from '../../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { getSessionInputState } from '../../storage/sqlite/session-input-repository.js';
import { getActiveConnectionWait } from '../../storage/sqlite/connection-wait-repository.js';
import { getActiveClarification } from '../../storage/sqlite/clarification-wait-repository.js';
import { buildSessionContextForLlm, buildSessionDisplayMessages, isTranscriptCustomMessageEntry, type TranscriptStoredRow } from '../../session/session-context-for-llm.js';

export type SuggestionTurnOutcome = {
  status: 'succeeded' | 'partial' | 'failed';
  changedFileCount?: number;
  passedCheckCount?: number;
  failedChecks?: string[];
};

export type SuggestionSnapshot = {
  conversationId: string;
  transcriptId: string;
  sourceRunId: string;
  inputRevision: number;
  transcriptCursor: number;
  agentId: string;
  messages: Array<{ role: 'user' | 'assistant'; text: string }>;
  latestTurnOutcome?: SuggestionTurnOutcome;
};

function readLatestTurnOutcome(
  transcriptId: string,
  afterSeq: number,
  sourceRunId: string,
): SuggestionTurnOutcome | undefined {
  const db = getSqliteDatabase();
  const rows = db.prepare(`SELECT payload_json FROM transcript_entries
    WHERE transcript_id = ? AND seq > ? AND (role IS NULL OR role = 'custom')
      AND json_extract(payload_json, '$.customType') = 'turn_outcome'
    ORDER BY seq DESC LIMIT 4`).all(transcriptId, afterSeq) as Array<{ payload_json: string }>;
  if (!rows.length) return undefined;

  let matched: ReturnType<typeof parseTurnOutcome> = null;
  for (const row of rows) {
    try {
      const parsedRow = JSON.parse(row.payload_json) as { data?: unknown };
      const outcome = parseTurnOutcome(parsedRow.data);
      if (!outcome) continue;
      if (outcome.runId === sourceRunId) {
        matched = outcome;
        break;
      }

    } catch {
      continue;
    }
  }
  if (!matched) return undefined;

  const changedFileCount = matched.changeSet?.files.length ?? 0;
  const passedCheckCount = matched.evidence.filter(e => e.status === 'passed').length;
  const failedChecks = matched.evidence
    .filter(e => e.status === 'failed')
    .map(e => e.label.replace(/[\r\n]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 3);

  if (matched.status === 'succeeded' && changedFileCount === 0 && passedCheckCount === 0 && failedChecks.length === 0) {
    return undefined;
  }

  return {
    status: matched.status,
    ...(changedFileCount > 0 ? { changedFileCount } : {}),
    ...(passedCheckCount > 0 ? { passedCheckCount } : {}),
    ...(failedChecks.length > 0 ? { failedChecks } : {}),
  };
}

export type MessageExcerptBudget = {
  headChars: number;
  tailChars: number;
  maxHeadings: number;
  maxOutlineChars: number;
};

// Recency-decayed budgets: latest turn gets the lion's share (weighted toward the tail for
// conclusions and next-step offers); earlier turns shrink progressively into compact context.
export const MESSAGE_EXCERPT_BUDGETS: ReadonlyArray<{
  user: MessageExcerptBudget;
  assistant: MessageExcerptBudget;
}> = [
  {
    user: { headChars: 600, tailChars: 600, maxHeadings: 0, maxOutlineChars: 0 },
    assistant: { headChars: 650, tailChars: 1550, maxHeadings: 8, maxOutlineChars: 260 },
  },
  {
    user: { headChars: 350, tailChars: 250, maxHeadings: 0, maxOutlineChars: 0 },
    assistant: { headChars: 350, tailChars: 500, maxHeadings: 4, maxOutlineChars: 140 },
  },
  {
    user: { headChars: 200, tailChars: 150, maxHeadings: 0, maxOutlineChars: 0 },
    assistant: { headChars: 200, tailChars: 250, maxHeadings: 0, maxOutlineChars: 0 },
  },
];

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isSentenceEnd(text: string, index: number): boolean {
  const ch = text[index];
  if (ch === '。' || ch === '！' || ch === '？') return true;
  if (ch === '.' || ch === '!' || ch === '?') {
    const next = text[index + 1];
    return !next || /[\s"'”’」』）)\]]/u.test(next);
  }
  return false;
}

function skipClosingPunctuation(text: string, start: number, limit: number): number {
  let pos = start;
  while (pos < limit && /["'”’」』）)\]*_`]/u.test(text[pos]!)) pos++;
  return pos;
}

function findHeadCut(text: string, target: number): number {
  const minCut = Math.floor(target * 0.55);

  const paraBreak = text.lastIndexOf('\n\n', target);
  if (paraBreak >= minCut) return pullBackDanglingHeadTail(text, paraBreak, Math.floor(target * 0.3));

  const lineBreak = text.lastIndexOf('\n', target);
  if (lineBreak >= minCut) return pullBackDanglingHeadTail(text, lineBreak, Math.floor(target * 0.3));

  for (let i = target - 1; i >= minCut; i--) {
    if (isSentenceEnd(text, i)) {
      return skipClosingPunctuation(text, i + 1, Math.min(text.length, target + 4));
    }
  }

  for (let i = target - 1; i >= minCut; i--) {
    if (/[，、；,;:\s]/u.test(text[i]!)) return i + 1;
  }

  return target > 0 && isHighSurrogate(text.charCodeAt(target - 1)) ? target - 1 : target;
}

/**
 * Avoid leaving an orphaned heading or horizontal rule at the end of `head` with no body below it;
 * moving it into the omitted middle lets `extractMiddleHeadings` surface it in `Covered sections`.
 */
function pullBackDanglingHeadTail(text: string, cut: number, minRemaining: number): number {
  let end = cut;
  while (end > minRemaining) {
    const trimmedEnd = text.slice(0, end).trimEnd().length;
    if (trimmedEnd <= minRemaining) break;
    const lineStart = text.lastIndexOf('\n', trimmedEnd - 1) + 1;
    const lastLine = text.slice(lineStart, trimmedEnd).trim();
    if (!/^(?:#{1,6}\s+\S|[-*_]{3,}$)/u.test(lastLine)) break;
    const candidate = lineStart > 0 ? text.slice(0, lineStart).trimEnd().length : 0;
    if (candidate < minRemaining) break;
    end = candidate;
  }
  return end;
}

function findTailStart(text: string, tailChars: number, minStart: number): number {
  const rawStart = Math.max(minStart, text.length - tailChars);
  const maxStart = Math.min(text.length, rawStart + Math.floor(tailChars * 0.45));

  // If rawStart already begins at a clean paragraph boundary, keep it as-is.
  if (rawStart === 0 || text.slice(Math.max(0, rawStart - 2), rawStart) === '\n\n') {
    let pos = rawStart;
    while (pos < text.length && /\s/u.test(text[pos]!)) pos++;
    return pos;
  }

  const paraBreak = text.indexOf('\n\n', rawStart);
  if (paraBreak !== -1 && paraBreak <= maxStart) {
    let pos = paraBreak + 2;
    while (pos < text.length && /\s/u.test(text[pos]!)) pos++;
    return pos;
  }

  const lineBreak = text.indexOf('\n', rawStart);
  if (lineBreak !== -1 && lineBreak <= maxStart) {
    let pos = lineBreak + 1;
    while (pos < text.length && /\s/u.test(text[pos]!)) pos++;
    return pos;
  }

  for (let i = rawStart; i < maxStart; i++) {
    if (isSentenceEnd(text, i)) {
      let pos = skipClosingPunctuation(text, i + 1, text.length);
      while (pos < text.length && /\s/u.test(text[pos]!)) pos++;
      return pos;
    }
  }

  for (let i = rawStart; i < maxStart; i++) {
    if (/[，、；,;\s]/u.test(text[i]!)) {
      let pos = i + 1;
      while (pos < text.length && /\s/u.test(text[pos]!)) pos++;
      return pos;
    }
  }

  return rawStart < text.length && isLowSurrogate(text.charCodeAt(rawStart)) ? rawStart + 1 : rawStart;
}

function cleanHeadingTitle(raw: string): string {
  const cleaned = raw
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/~~|__/gu, '')
    .replace(/[*`]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (cleaned.length <= 48) return cleaned;
  let end = 47;
  if (isHighSurrogate(cleaned.charCodeAt(end - 1))) end--;
  return cleaned.slice(0, end).trimEnd() + '…';
}

function updateFenceState(line: string, currentFence: '`' | '~' | null): '`' | '~' | null {
  const match = /^\s*(`{3,}|~{3,})/u.exec(line);
  if (!match) return currentFence;
  const ch = match[1]![0] as '`' | '~';
  if (currentFence === null) return ch;
  return currentFence === ch ? null : currentFence;
}

function extractMiddleHeadings(
  fullText: string,
  headEnd: number,
  tailStart: number,
  maxHeadings: number,
  maxOutlineChars: number,
): { shown: string[]; moreCount: number } {
  if (maxHeadings <= 0 || maxOutlineChars <= 0) return { shown: [], moreCount: 0 };

  let fence: '`' | '~' | null = null;
  for (const line of fullText.slice(0, headEnd).split('\n')) {
    fence = updateFenceState(line, fence);
  }

  // If headEnd landed mid-line, skip that partial leading fragment before scanning line-start headings.
  let scanStart = headEnd;
  if (scanStart > 0 && fullText[scanStart - 1] !== '\n') {
    const nextNl = fullText.indexOf('\n', scanStart);
    if (nextNl === -1 || nextNl >= tailStart) return { shown: [], moreCount: 0 };
    scanStart = nextNl + 1;
  }

  // If tailStart landed mid-line, exclude that partial trailing fragment.
  let scanEnd = tailStart;
  if (scanEnd < fullText.length && fullText[scanEnd] !== '\n' && fullText[scanEnd - 1] !== '\n') {
    const prevNl = fullText.lastIndexOf('\n', scanEnd - 1);
    if (prevNl < scanStart) return { shown: [], moreCount: 0 };
    scanEnd = prevNl;
  }

  const all: string[] = [];
  const seen = new Set<string>();
  for (const line of fullText.slice(scanStart, scanEnd).split('\n')) {
    const nextFence = updateFenceState(line, fence);
    if (nextFence !== fence) {
      fence = nextFence;
      continue;
    }
    if (fence !== null) continue;
    const match = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/u.exec(line);
    if (!match) continue;
    const title = cleanHeadingTitle(match[1]!);
    if (!title || seen.has(title)) continue;
    seen.add(title);
    all.push(title);
  }

  const shown: string[] = [];
  let usedChars = 0;
  for (const title of all) {
    const addition = (shown.length > 0 ? 3 : 0) + title.length;
    if (shown.length >= maxHeadings || (shown.length > 0 && usedChars + addition > maxOutlineChars)) break;
    shown.push(title);
    usedChars += addition;
  }
  return { shown, moreCount: Math.max(0, all.length - shown.length) };
}

export function excerptSuggestionMessage(
  text: string,
  role: 'user' | 'assistant',
  turnAge: number,
): string {
  const tier = MESSAGE_EXCERPT_BUDGETS[Math.min(Math.max(turnAge, 0), MESSAGE_EXCERPT_BUDGETS.length - 1)]!;
  const budget = tier[role];
  const maxChars = budget.headChars + budget.tailChars;
  if (text.length <= maxChars) return text;

  const headEnd = findHeadCut(text, budget.headChars);
  const tailStart = findTailStart(text, budget.tailChars, headEnd);
  if (tailStart <= headEnd) return text;

  const head = text.slice(0, headEnd).trimEnd();
  const tail = text.slice(tailStart).trimStart();
  const omittedChars = text.slice(headEnd, tailStart).trim().length;
  if (!head || !tail || omittedChars === 0) return text;

  const { shown, moreCount } = extractMiddleHeadings(
    text,
    headEnd,
    tailStart,
    budget.maxHeadings,
    budget.maxOutlineChars,
  );
  const sectionsNote = shown.length > 0
    ? `. Covered sections: ${shown.join(' / ')}${moreCount > 0 ? ` (+${moreCount} more)` : ''}`
    : '';
  const marker = `[... system preview omitted ${omittedChars} chars from middle; full message was delivered to user${sectionsNote} ...]`;
  if (omittedChars <= marker.length) return text;
  return `${head}\n\n${marker}\n\n${tail}`;
}

export function readSuggestionSnapshot(
  conversationId: string,
): SuggestionSnapshot | null {
  const metadata = getSessionMetadata(conversationId);
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!metadata || !transcriptId || metadata.sessionType !== 'chat') return null;
  const db = getSqliteDatabase();
  if (getActiveConnectionWait(conversationId) || getActiveClarification(conversationId)) return null;
  const state = getSessionInputState(conversationId);
  if (state.activeRunId || state.inputs.some(input => ['queued', 'running', 'injecting'].includes(input.status))
    || (state.preparation && state.preparation.state !== 'ready')) return null;
  if (db.prepare(`SELECT 1 FROM session_inputs WHERE conversation_id = ? AND status IN ('queued','running','injecting') LIMIT 1`).get(conversationId)) return null;
  const last = db.prepare(`SELECT run_id, status, expected_transcript_id, origin_json, updated_at_ms FROM session_inputs
    WHERE conversation_id = ? AND run_id IS NOT NULL ORDER BY updated_at_ms DESC, rowid DESC LIMIT 1`)
    .get(conversationId) as { run_id: string; status: string; expected_transcript_id: string | null; origin_json: string; updated_at_ms: number } | undefined;
  if (!last || last.status !== 'completed' || (last.expected_transcript_id && last.expected_transcript_id !== transcriptId)) return null;
  const origin = JSON.parse(last.origin_json) as { type: string; channel?: string };
  if (origin.type !== 'endpoint' && !(origin.type === 'channel' && origin.channel === 'webchat')) return null;
  // Anchor each pair on a user row. A tool loop can produce arbitrarily many assistant rows.
  const users = db.prepare(`SELECT seq, payload_json FROM transcript_entries
    WHERE transcript_id = ? AND entry_kind = 'message' AND role = 'user' ORDER BY seq DESC LIMIT 3`)
    .all(transcriptId) as Array<{ seq: number; payload_json: string }>;
  if (!users.length) return null;
  const reply = db.prepare(`SELECT seq, payload_json FROM transcript_entries
    WHERE transcript_id = ? AND seq > ? AND seq < ? AND entry_kind = 'message' AND (
      (role = 'assistant' AND coalesce(json_extract(payload_json, '$.stopReason'), '') NOT IN ('toolUse','aborted','error')
        AND ((json_type(payload_json, '$.content') = 'text' AND trim(json_extract(payload_json, '$.content')) <> '')
          OR (json_type(payload_json, '$.content') = 'array' AND EXISTS (
            SELECT 1 FROM json_each(payload_json, '$.content') WHERE type = 'object' AND json_extract(value, '$.type') = 'text'
            AND trim(json_extract(value, '$.text')) <> '')
          AND NOT EXISTS (SELECT 1 FROM json_each(payload_json, '$.content')
            WHERE type = 'object' AND json_extract(value, '$.type') = 'toolCall'))))
      OR (role IS NULL OR role = 'custom') AND json_extract(payload_json, '$.customType') IN (?, ?)
    ) ORDER BY seq DESC LIMIT 1`);
  let transcriptCursor = 0;
  const messages: SuggestionSnapshot['messages'] = [];
  for (const [index, user] of users.entries()) {
    const answer = reply.get(transcriptId, user.seq, users[index - 1]?.seq ?? Number.MAX_SAFE_INTEGER,
      TASK_RESULT_DELIVERY_TYPE, PROACTIVE_MESSAGE_TYPE) as { seq: number; payload_json: string } | undefined;
    if (!answer) {
      if (index === 0) return null;
      continue;
    }
    const rows = [user, answer].flatMap<TranscriptStoredRow>(row => {
      const stored = JSON.parse(row.payload_json) as TranscriptStoredRow;
      return isTranscriptCustomMessageEntry(stored) ? buildSessionDisplayMessages([stored]) : [stored];
    });
    const pair = buildSessionContextForLlm(rows).flatMap<SuggestionSnapshot['messages'][number]>(message => {
      if (message.role !== 'user' && message.role !== 'assistant') return [];
      const text = (typeof message.content === 'string' ? message.content : message.content
        .flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')).trim();
      if (!text) return [];
      return [{ role: message.role, text: excerptSuggestionMessage(text, message.role, index) }];
    });
    if (pair.length !== 2 || pair[0].role !== 'user' || pair[1].role !== 'assistant') {
      if (index === 0) return null;
      continue;
    }
    if (index > 0 && JSON.stringify([...pair, ...messages]).length > 6000) break;
    messages.unshift(...pair);
    if (index === 0) transcriptCursor = answer.seq;
  }

  const latestTurnOutcome = readLatestTurnOutcome(transcriptId, users[0]!.seq, last.run_id);

  return { conversationId, transcriptId, sourceRunId: last.run_id, inputRevision: state.revision,
    transcriptCursor, agentId: metadata.agentId, messages, latestTurnOutcome };
}
