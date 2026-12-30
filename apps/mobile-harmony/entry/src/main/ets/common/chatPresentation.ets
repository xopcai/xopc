import { XopcChatRow, XopcChatBlock } from '../model/chat';
import { mergeAssistantRows, chatAnswerText, chatIsAnswerBlock, refreshChatRow } from './chatRichContent';
import { chatStageStatus } from './chatLiveActivity';

export function browserActivityMessageId(rows: XopcChatRow[], runId?: string): string | undefined {
  if (!runId) return undefined;
  let userId: string | undefined;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.turnId !== runId && row.outcome?.runId !== runId) continue;
    if (row.role === 'assistant') return row.id;
    if (row.role === 'user' && !userId) userId = row.id;
  }
  return userId;
}

/** Progress and rich results need a readable container even before answer text exists. */
export function chatNeedsWideBubble(row: XopcChatRow): boolean {
  return !!row.executionActivity || !!row.voiceCallSummary || (row.blocks || []).some((block: XopcChatBlock): boolean =>
    block.kind !== 'text' || block.presentation === 'narration')
    || (row.deliveries?.length || 0) > 0 || (row.a2uiUpdates?.length || 0) > 0 || (row.media?.length || 0) > 0
    || (row.refs?.length || 0) > 0 || (row.toolCalls?.length || 0) > 0 || !!row.outcome;
}

function copyPresentationRow(row: XopcChatRow): XopcChatRow {
  return { id: row.id, role: row.role, text: row.text, thinking: row.thinking, tools: row.tools,
    timestampMs: row.timestampMs, transcriptEntryId: row.transcriptEntryId, agentReaction: row.agentReaction,
    replyTo: row.replyTo, sendState: row.sendState, a2uiUpdates: row.a2uiUpdates,
    media: row.media?.slice(), refs: row.refs, deliveries: row.deliveries?.slice(), toolCalls: row.toolCalls, memoryReceipts: row.memoryReceipts?.slice(), blocks: row.blocks?.slice(),
    generatedMediaIds: row.generatedMediaIds?.slice(), outcome: row.outcome, turnId: row.turnId, live: row.live, progress: row.progress, sourceIds: row.sourceIds?.slice(),
    activityUpdatedAtMs: row.activityUpdatedAtMs, activityTools: row.activityTools?.slice(),
    liveStatus: row.liveStatus,
    executionActivity: row.executionActivity, runStatus: row.runStatus,
    voiceCallSummary: row.voiceCallSummary,
    toolResultId: row.toolResultId, toolResultError: row.toolResultError, toolResultDetails: row.toolResultDetails };
}

/** Keep the running state inside its response, without mutating retained history. */
export function chatPresentationRows(history: XopcChatRow[], live: XopcChatRow | undefined, runId: string): XopcChatRow[] {
  const rows = history.slice();
  const tail = rows[rows.length - 1];
  const sameTurn = !!tail?.turnId && tail.turnId === live?.turnId;
  const distinctTurn = !!tail?.turnId && !!live?.turnId && tail.turnId !== live.turnId;
  const hasGeneratedMedia = (tail?.generatedMediaIds?.length ?? 0) > 0;
  const unfinishedTail = tail?.role === 'assistant' && !tail.outcome && !tail.voiceCallSummary && !hasGeneratedMedia && !chatAnswerText(tail);
  if (live) {
    if (tail?.role === 'assistant' && !distinctTurn && (sameTurn || unfinishedTail)) {
      const saved = copyPresentationRow(tail);
      const savedAnswer = chatAnswerText(saved);
      const liveAnswer = chatAnswerText(live);
      if (sameTurn && savedAnswer && liveAnswer.startsWith(savedAnswer) && saved.blocks) {
        saved.blocks = saved.blocks.filter((block: XopcChatBlock): boolean => !chatIsAnswerBlock(block));
        refreshChatRow(saved);
      }
      const merged = mergeAssistantRows([saved, copyPresentationRow(live)])[0];
      merged.live = live.live; merged.progress = live.progress;
      merged.activityUpdatedAtMs = live.activityUpdatedAtMs;
      merged.activityTools = live.activityTools;
      merged.liveStatus = live.liveStatus;
      merged.runStatus = live.runStatus;
      rows[rows.length - 1] = merged;
    } else rows.push(live);
  } else if (runId) {
    // Snapshot mode already contains the current answer, including partial final text.
    if (tail?.role === 'assistant' && (!tail.outcome || tail.outcome.runId === runId)
      && (!hasGeneratedMedia || tail.turnId === runId || tail.outcome?.runId === runId)) {
      const active = copyPresentationRow(tail); active.live = true;
      rows[rows.length - 1] = active;
    }
    else rows.push({ id: 'live:' + runId, role: 'assistant', text: '', turnId: runId, live: true, executionActivity: true });
  }
  return rows.filter((row: XopcChatRow): boolean => row.role !== 'assistant' || !!row.live || !!row.voiceCallSummary
    || !!chatAnswerText(row) || (row.media || []).length > 0 || (row.deliveries || []).length > 0 || (row.a2uiUpdates?.length || 0) > 0
    || (row.generatedMediaIds?.length ?? 0) > 0
    || (row.outcome?.deliverables || []).length > 0 || !!chatStageStatus(row)
    || (row.blocks || []).some((block: XopcChatBlock): boolean => block.kind === 'review'));
}
