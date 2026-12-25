import { XopcChatBlock, XopcChatRow, XopcLiveActivityTool, XopcLiveExecutionStatus, XopcLiveStepRow, XopcStreamPayload } from '../model/chat';
import { chatAnswerStarted } from './chatRichContent';

const MILESTONE_LIVE_STATUS_SOURCES: string[] = ['thinking', 'plan', 'narrator', 'retry'];

function stripZhOngoingPrefix(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('正在')) {
    const stripped = trimmed.slice(2).trim();
    if (stripped) return stripped;
  }
  return trimmed;
}

export function chatRunningTool(row: XopcChatRow): XopcLiveActivityTool | undefined {
  const entries = row.activityTools || [];
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === 'tool' && entries[i].status === 'running') return entries[i];
  }
  return undefined;
}

export function chatHasRunningTool(row: XopcChatRow): boolean {
  return !!chatRunningTool(row);
}

function formatStepDurationMs(durationMs?: number): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 100) return '';
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  return `${(durationMs / 1000).toFixed(1)}s`;
}

/** Ordered human-readable marquee lines projected from server liveStatus. */
export function chatLiveDisplayLines(row: XopcChatRow, isAssistant: boolean, placeholderText: string): string[] {
  const candidates: string[] = [];
  const status: XopcLiveExecutionStatus | undefined = row.liveStatus;
  if (status) {
    const primary = (isAssistant ? (status.ambientText?.trim() || status.text) : status.text).trim();
    if (primary) candidates.push(primary);
    const hints = isAssistant ? (status.ambientHints || []) : (status.carouselHints || []);
    for (const hint of hints) {
      const cleaned = hint.trim();
      if (cleaned) candidates.push(cleaned);
    }
  }
  if (!candidates.length) {
    const placeholder = placeholderText.trim().replace(/[….]+$/, '').trim();
    if (placeholder) candidates.push(placeholder);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of candidates) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

interface MutableStepGroup {
  id: string;
  kind: string;
  rawTitle: string;
  target?: string;
  count: number;
  hasRunning: boolean;
  lastStatus: string;
  lastDetail?: string;
  totalDurationMs: number;
  hasDuration: boolean;
}

/** Builds a unified chronological timeline combining thinking/plan/narrator milestones and tool steps. */
export function chatExecutionDrawerRows(row: XopcChatRow, isAssistant: boolean, maxRows: number = 8): XopcLiveStepRow[] {
  const entries = row.activityTools || [];
  const groups: MutableStepGroup[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.internal) continue;
    const rawTitle = isAssistant
      ? ((entry.ambientLabel && entry.ambientLabel.trim()) ? entry.ambientLabel : entry.label)
      : entry.label;
    const trimmedTitle = (rawTitle || '').trim();
    if (!trimmedTitle) continue;
    const target = (isAssistant || entry.kind !== 'tool')
      ? undefined
      : (entry.target && entry.target.trim() ? entry.target.trim() : undefined);
    const normalizedTitle = entry.kind === 'milestone' ? stripZhOngoingPrefix(trimmedTitle) : trimmedTitle;
    const prev = groups.length > 0 ? groups[groups.length - 1] : undefined;
    const prevNormalized = prev
      ? (prev.kind === 'milestone' ? stripZhOngoingPrefix(prev.rawTitle) : prev.rawTitle)
      : '';
    if (prev && prev.kind === entry.kind && prevNormalized === normalizedTitle && prev.target === target) {
      if (entry.kind === 'tool') prev.count += 1;
      if (entry.status === 'running') prev.hasRunning = true;
      prev.lastStatus = entry.status;
      if (entry.detail) prev.lastDetail = entry.detail;
      if (entry.durationMs !== undefined) {
        prev.totalDurationMs += entry.durationMs;
        prev.hasDuration = true;
      }
    } else {
      groups.push({
        id: entry.id,
        kind: entry.kind,
        rawTitle: trimmedTitle,
        target,
        count: 1,
        hasRunning: entry.status === 'running',
        lastStatus: entry.status,
        lastDetail: entry.detail,
        totalDurationMs: entry.durationMs ?? 0,
        hasDuration: entry.durationMs !== undefined,
      });
    }
  }
  const tail = groups.length > maxRows ? groups.slice(groups.length - maxRows) : groups;
  return tail.map((group: MutableStepGroup): XopcLiveStepRow => {
    const failed = group.lastStatus === 'failed' || group.lastStatus === 'error';
    const status = group.hasRunning ? 'running' : (failed ? 'failed' : 'completed');
    const title = group.kind === 'milestone' && status !== 'running'
      ? stripZhOngoingPrefix(group.rawTitle)
      : group.rawTitle;
    let meta: string | undefined = undefined;
    if (!isAssistant && group.kind === 'tool' && status !== 'running') {
      const parts: string[] = [];
      if (status === 'failed' && group.lastDetail && group.lastDetail.trim()) {
        parts.push(group.lastDetail.trim());
      }
      if (group.hasDuration) {
        const dur = formatStepDurationMs(group.totalDurationMs);
        if (dur) parts.push(dur);
      }
      if (parts.length > 0) meta = parts.join(' · ');
    }
    return {
      id: group.id,
      kind: group.kind,
      title,
      target: group.target,
      count: group.count,
      meta,
      status,
    };
  });
}

function cloneLiveActivityTools(tools?: XopcLiveActivityTool[]): XopcLiveActivityTool[] | undefined {
  if (!tools) return undefined;
  return tools.map((item: XopcLiveActivityTool): XopcLiveActivityTool => ({
    id: item.id,
    kind: item.kind,
    status: item.status,
    label: item.label,
    ambientLabel: item.ambientLabel,
    target: item.target,
    detail: item.detail,
    durationMs: item.durationMs,
    internal: item.internal,
  }));
}

function closeRunningMilestones(entries: XopcLiveActivityTool[]): void {
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].kind === 'milestone' && entries[i].status === 'running') {
      entries[i].status = 'completed';
    }
  }
}

/** Keep only bounded, server-projected activity metadata from the realtime stream. */
export function reduceChatLiveActivity(row: XopcChatRow, event: string, payload: XopcStreamPayload): void {
  const incomingStatus = payload.liveStatus;
  let acceptedStatus = false;
  if (incomingStatus && incomingStatus.text?.trim()) {
    if (!row.liveStatus || incomingStatus.seq >= row.liveStatus.seq) {
      acceptedStatus = true;
      row.liveStatus = {
        seq: incomingStatus.seq,
        phase: incomingStatus.phase,
        source: incomingStatus.source,
        text: incomingStatus.text,
        ambientText: incomingStatus.ambientText,
        carouselHints: incomingStatus.carouselHints?.slice(),
        ambientHints: incomingStatus.ambientHints?.slice(),
        locale: incomingStatus.locale,
      };
    }
  }
  if (acceptedStatus && incomingStatus?.source && MILESTONE_LIVE_STATUS_SOURCES.includes(incomingStatus.source)) {
    const label = incomingStatus.text.trim();
    const ambientLabel = incomingStatus.ambientText?.trim() || undefined;
    if (label) {
      const entries = row.activityTools || [];
      closeRunningMilestones(entries);
      const last = entries.length > 0 ? entries[entries.length - 1] : undefined;
      if (last && last.kind === 'milestone' && last.label === label && last.ambientLabel === ambientLabel) {
        last.status = 'running';
      } else {
        entries.push({
          id: 'ms:' + incomingStatus.seq,
          kind: 'milestone',
          status: 'running',
          label,
          ambientLabel,
        });
        row.activityTools = entries.slice(-120);
      }
    }
  }
  if (event === 'run_start') {
    row.activityUpdatedAtMs = Date.now();
    return;
  }
  if (event === 'tool_start' && payload.toolCallId) {
    const entries = row.activityTools || [];
    closeRunningMilestones(entries);
    const existing = entries.find((item: XopcLiveActivityTool): boolean => item.kind === 'tool' && item.id === payload.toolCallId);
    const act = payload.activity;
    if (existing) {
      if (act?.label) existing.label = act.label;
      if (act?.ambientLabel) existing.ambientLabel = act.ambientLabel;
      if (act?.target) existing.target = act.target;
      if (act?.internal) existing.internal = true;
      existing.status = 'running';
    } else {
      entries.push({
        id: payload.toolCallId,
        kind: 'tool',
        status: 'running',
        label: act?.label,
        ambientLabel: act?.ambientLabel,
        target: act?.target,
        internal: act?.internal ? true : undefined,
      });
      row.activityTools = entries.slice(-120);
    }
  } else if (event === 'progress' && payload.stage === 'tool_update' && payload.toolCallId && payload.activity) {
    const entries = row.activityTools || [];
    const match = entries.find((item: XopcLiveActivityTool): boolean => item.kind === 'tool' && item.id === payload.toolCallId);
    if (match) {
      if (payload.activity.label) match.label = payload.activity.label;
      if (payload.activity.ambientLabel) match.ambientLabel = payload.activity.ambientLabel;
      if (payload.activity.target) match.target = payload.activity.target;
      if (payload.activity.internal) match.internal = true;
    }
  } else if (event === 'tool_end' && payload.toolCallId) {
    const mediaId = payload.generatedMediaId;
    if ((payload.toolName === 'music_generation' || payload.toolName === 'video_draft')
      && payload.status === 'success' && mediaId
      && !row.generatedMediaIds?.includes(mediaId)) {
      row.generatedMediaIds = (row.generatedMediaIds ?? []).concat(mediaId);
    }
    const entries = row.activityTools || [];
    const match = entries.find((item: XopcLiveActivityTool): boolean => item.kind === 'tool' && item.id === payload.toolCallId);
    if (match) {
      const act = payload.activity;
      if (act?.label) match.label = act.label;
      if (act?.ambientLabel) match.ambientLabel = act.ambientLabel;
      if (act?.target) match.target = act.target;
      if (act?.detail) match.detail = act.detail;
      if (act?.durationMs !== undefined) match.durationMs = act.durationMs;
      if (act?.internal) match.internal = true;
      match.status = payload.status === 'error' ? 'failed' : 'completed';
    }
  } else if (event === 'run_end' || event === 'error') {
    const entries = row.activityTools || [];
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].status === 'running') {
        entries[i].status = event === 'error' ? 'failed' : 'completed';
      }
    }
  } else if (event !== 'thinking_delta' && event !== 'assistant_delta' && event !== 'progress') {
    return;
  }
  row.activityUpdatedAtMs = Date.now();
}

/** Snapshot recovery keeps activity only; answer text remains authoritative in history. */
export function reduceChatSnapshotActivity(previous: XopcChatRow | undefined, event: string,
  payload: XopcStreamPayload, runId: string): XopcChatRow {
  const row: XopcChatRow = {
    id: 'live:' + runId,
    role: 'assistant',
    turnId: runId,
    text: '',
    live: true,
    executionActivity: true,
    generatedMediaIds: previous?.generatedMediaIds,
    activityUpdatedAtMs: previous?.activityUpdatedAtMs,
    liveStatus: previous?.liveStatus,
    activityTools: cloneLiveActivityTools(previous?.activityTools),
  };
  reduceChatLiveActivity(row, event, payload);
  return row;
}

export function chatLiveCompletedCount(row: XopcChatRow): number {
  return (row.activityTools || []).filter((item: XopcLiveActivityTool): boolean =>
    item.kind === 'tool' && item.status !== 'running').length;
}

/** Completed public stages remain visible while the next message is being classified. */
export function chatLiveStages(row: XopcChatRow): XopcChatBlock[] {
  if ((!row.live && !chatStageStatus(row)) || (chatAnswerStarted(row) && !chatStageStatus(row))) return [];
  const seen = new Set<string>();
  return (row.blocks || []).filter((block: XopcChatBlock): boolean => {
    if (block.kind !== 'text' || block.presentation !== 'narration') return false;
    // Compact history and realtime segments can have different IDs for the same public message.
    const text = block.text.replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!text || seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}

/** Terminal states must remain readable even when no final answer was produced. */
export function chatStageStatus(row: XopcChatRow): string {
  if (row.runStatus === 'error' || row.outcome?.status === 'failed') return 'failed';
  if (row.runStatus === 'cancelled' || row.outcome?.status === 'partial') return 'interrupted';
  if (row.runStatus === 'suspended' || row.outcome?.status === 'suspended') return 'waiting';
  return '';
}
