import { XopcChatBlock, XopcChatRow, XopcLiveActivityTool, XopcLiveExecutionStatus, XopcStreamPayload } from '../model/chat';
import { chatAnswerStarted, chatToolDisplayKind } from './chatRichContent';

export interface XopcAssistantAmbientStatus {
  emoji: string;
  key: string;
}

function normalizedToolId(name: string): string {
  const lower = name.trim().toLowerCase().replace(/-/g, '_');
  const afterDouble = lower.split('__').pop() || lower;
  return afterDouble.split('.').pop() || afterDouble;
}

function isInternalDiscoveryTool(id: string): boolean {
  return id === 'tool_search' || id === 'tool_manual' || id === 'skill_view';
}

export function chatRunningTool(row: XopcChatRow): XopcLiveActivityTool | undefined {
  const tools = row.activityTools || [];
  for (let i = tools.length - 1; i >= 0; i--) {
    if (tools[i].status === 'running') return tools[i];
  }
  return undefined;
}

export function chatHasRunningTool(row: XopcChatRow): boolean {
  return !!chatRunningTool(row);
}

/** Muse Layer-1 calm ambient status cue for Assistant chat while a tool is running. */
export function chatAssistantAmbientStatus(row: XopcChatRow): XopcAssistantAmbientStatus | undefined {
  const tool = chatRunningTool(row);
  if (!tool) return undefined;
  const id = normalizedToolId(tool.toolName || '');
  if (isInternalDiscoveryTool(id)) return undefined;
  if (id === 'computer_use') return { emoji: '💻', key: 'assistant_ambient_computer' };
  if (id === 'browser_use') return { emoji: '🌐', key: 'assistant_ambient_browser' };
  if (id === 'image_generate' || id === 'image_generation') return { emoji: '🎨', key: 'assistant_ambient_image' };
  if (id === 'music_generation') return { emoji: '🎵', key: 'assistant_ambient_music' };
  if (id === 'video_draft' || id === 'video_generation') return { emoji: '🎬', key: 'assistant_ambient_video' };
  if (id === 'delegate_task') {
    return { emoji: '📋', key: 'assistant_ambient_task' };
  }
  const category = (tool.category || '').toLowerCase();
  const action = (tool.action || '').toLowerCase();
  if (category === 'memory' || id.includes('memory') || id.includes('recall')) {
    return { emoji: '💭', key: 'assistant_ambient_memory' };
  }
  if ((category === 'web' && action === 'search') || id.includes('web_search') || id === 'search_web' || tool.kind === 'search') {
    return { emoji: '🔍', key: 'assistant_ambient_search' };
  }
  if (category === 'web' || category === 'navigation' || id === 'web_fetch' || id === 'web_extract' || id === 'open_url' || tool.kind === 'fetch') {
    return { emoji: '🌐', key: 'assistant_ambient_webpage' };
  }
  if ((category === 'file' && (action === 'read' || action === 'list')) || category === 'code'
    || id === 'read_file' || id === 'read_media' || id === 'list_dir' || id === 'grep' || id === 'find' || id === 'glob'
    || tool.kind === 'read') {
    return { emoji: '📄', key: 'assistant_ambient_materials' };
  }
  if (category === 'file' || id === 'write_file' || id === 'edit_file' || id === 'apply_patch'
    || tool.kind === 'write' || tool.kind === 'edit') {
    return { emoji: '✏️', key: 'assistant_ambient_content' };
  }
  if (category === 'command' || id === 'exec_command' || id === 'run_command' || id === 'bash' || id === 'shell'
    || tool.kind === 'command') {
    return { emoji: '⚙️', key: 'assistant_ambient_working' };
  }
  return undefined;
}

/** Muse Layer-2 compact live status string key for ordinary (work) agents. */
export function chatAgentLiveStatusKey(row: XopcChatRow): string {
  const tool = chatRunningTool(row);
  if (tool) {
    const id = normalizedToolId(tool.toolName || '');
    if (isInternalDiscoveryTool(id)) return 'agent_live_preparing_tools';
    if (id === 'computer_use') return 'agent_live_computer';
    if (id === 'browser_use') return 'agent_live_browser';
    if (id === 'image_generate' || id === 'image_generation') return 'agent_live_image';
    if (id === 'music_generation') return 'agent_live_music';
    if (id === 'video_draft' || id === 'video_generation') return 'agent_live_video';
    if (id === 'delegate_task') return 'agent_live_delegate';
    const category = (tool.category || '').toLowerCase();
    const action = (tool.action || '').toLowerCase();
    if (category === 'memory' || id.includes('memory') || id.includes('recall')) return 'agent_live_memory';
    if ((category === 'web' && action === 'search') || id.includes('web_search') || id === 'search_web' || tool.kind === 'search') {
      return 'agent_live_search';
    }
    if (category === 'web' || category === 'navigation' || id === 'web_fetch' || id === 'web_extract' || id === 'open_url' || tool.kind === 'fetch') {
      return 'agent_live_webpage';
    }
    if (category === 'code') return 'agent_live_code';
    if ((category === 'file' && (action === 'read' || action === 'list'))
      || id === 'read_file' || id === 'read_media' || id === 'list_dir' || tool.kind === 'read') {
      return 'agent_live_read';
    }
    if (category === 'file' || id === 'write_file' || id === 'edit_file' || id === 'apply_patch'
      || tool.kind === 'write' || tool.kind === 'edit') {
      return 'agent_live_edit';
    }
    if (category === 'command' || id === 'exec_command' || id === 'run_command' || id === 'bash' || id === 'shell'
      || tool.kind === 'command') {
      return 'agent_live_command';
    }
    if (category === 'planning' || id === 'update_plan' || tool.kind === 'plan') return 'agent_live_plan';
    return 'agent_live_tool';
  }
  if (row.activity === 'responding') return 'agent_live_responding';
  if (row.activity === 'retrying') return 'agent_live_retrying';
  return 'agent_live_thinking';
}

/** Ordered human-readable marquee lines projected from server liveStatus (with fallback). */
export function chatLiveDisplayLines(row: XopcChatRow, isAssistant: boolean, fallbackText: string): string[] {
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
    const fallback = fallbackText.trim().replace(/[….]+$/, '').trim();
    if (fallback) candidates.push(fallback);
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

/** Keep only bounded, user-readable activity metadata from the realtime stream. */
export function reduceChatLiveActivity(row: XopcChatRow, event: string, payload: XopcStreamPayload): void {
  const incomingStatus = payload.liveStatus;
  if (incomingStatus && incomingStatus.text?.trim()) {
    if (!row.liveStatus || incomingStatus.seq >= row.liveStatus.seq) {
      row.liveStatus = {
        seq: incomingStatus.seq,
        phase: incomingStatus.phase,
        text: incomingStatus.text,
        ambientText: incomingStatus.ambientText,
        carouselHints: incomingStatus.carouselHints?.slice(),
        ambientHints: incomingStatus.ambientHints?.slice(),
        locale: incomingStatus.locale,
      };
    }
  }
  if (event === 'run_start') {
    if (!row.activity) row.activity = 'thinking';
    row.activityUpdatedAtMs = Date.now();
    return;
  }
  if (event === 'tool_start' && payload.toolCallId) {
    const tools = row.activityTools || [];
    const existing = tools.find((item: XopcLiveActivityTool): boolean => item.id === payload.toolCallId);
    if (!existing) {
      tools.push({
        id: payload.toolCallId,
        kind: chatToolDisplayKind(payload.toolName || ''),
        status: 'running',
        toolName: payload.toolName,
        category: payload.activity?.category,
        action: payload.activity?.action,
      });
      row.activityTools = tools.slice(-100);
    }
    if (!existing || existing.status === 'running') row.activity = tools.find((item: XopcLiveActivityTool): boolean =>
      item.id === payload.toolCallId)?.kind || 'working';
  } else if (event === 'tool_end' && payload.toolCallId) {
    const mediaId = payload.generatedMediaId;
    if ((payload.toolName === 'music_generation' || payload.toolName === 'video_draft')
      && payload.status === 'success' && mediaId
      && !row.generatedMediaIds?.includes(mediaId)) {
      row.generatedMediaIds = (row.generatedMediaIds ?? []).concat(mediaId);
    }
    const tools = row.activityTools || [];
    const match = tools.find((item: XopcLiveActivityTool): boolean => item.id === payload.toolCallId);
    if (match) match.status = payload.status === 'error' ? 'failed' : 'completed';
    const running = tools.find((item: XopcLiveActivityTool): boolean => item.status === 'running');
    row.activity = running?.kind || 'thinking';
  } else if (event === 'thinking_delta') {
    if (!(row.activityTools || []).some((item: XopcLiveActivityTool): boolean => item.status === 'running')) row.activity = 'thinking';
  } else if (event === 'assistant_delta' && payload.delta) {
    if (!(row.activityTools || []).some((item: XopcLiveActivityTool): boolean => item.status === 'running')) row.activity = 'responding';
  } else if (event === 'progress') {
    const stage = (payload.stage || '').toLowerCase();
    row.activity = stage === 'model_retry' || stage === 'model_fallback'
      ? 'retrying'
      : ['thinking', 'search', 'read', 'command', 'write', 'edit', 'fetch', 'responding'].includes(stage)
        ? stage : 'working';
  } else if (event === 'run_end') {
    row.activity = '';
  } else return;
  row.activityUpdatedAtMs = Date.now();
}

/** Snapshot recovery keeps activity only; answer text remains authoritative in history. */
export function reduceChatSnapshotActivity(previous: XopcChatRow | undefined, event: string,
  payload: XopcStreamPayload, runId: string): XopcChatRow {
  const row: XopcChatRow = { id: 'live:' + runId, role: 'assistant', turnId: runId, text: '', live: true,
    executionActivity: true,
    generatedMediaIds: previous?.generatedMediaIds,
    activity: previous?.activity, activityUpdatedAtMs: previous?.activityUpdatedAtMs,
    liveStatus: previous?.liveStatus,
    activityTools: previous?.activityTools?.map((item: XopcLiveActivityTool): XopcLiveActivityTool => ({
      id: item.id, kind: item.kind, status: item.status,
      toolName: item.toolName, category: item.category, action: item.action })) };
  reduceChatLiveActivity(row, event, payload);
  return row;
}

export function chatLiveCompletedCount(row: XopcChatRow): number {
  return (row.activityTools || []).filter((item: XopcLiveActivityTool): boolean => item.status === 'completed').length;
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
