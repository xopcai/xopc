import { XopcChatRow, XopcChatBlock, XopcStreamPayload, XopcTurnOutcome, XopcProductDelivery, XopcLiveActivityTool } from '../model/chat';
import { chatOutcome, chatReview, refreshChatRow, extractMemoryReceiptFromPayload, mergeMemoryReceipts } from './chatRichContent';
import { reduceChatLiveActivity } from './chatLiveActivity';
import { chatA2uiUpdate, mergeChatA2uiUpdates } from './chatA2ui';

/** Compact events reuse the existing run topic, replay cursor and lifecycle. */
export function reduceChatStream(previous: XopcChatRow | undefined, event: string, payload: XopcStreamPayload, runId: string): XopcChatRow {
  const row: XopcChatRow = previous ? { id: previous.id, role: previous.role, text: previous.text,
    transcriptEntryId: previous.transcriptEntryId,
    a2uiUpdates: previous.a2uiUpdates,
    timestampMs: previous.timestampMs,
    refs: previous.refs, outcome: previous.outcome, turnId: previous.turnId, live: previous.live,
    progress: previous.progress, sourceIds: previous.sourceIds, deliveries: previous.deliveries, memoryReceipts: previous.memoryReceipts?.slice(), generatedMediaIds: previous.generatedMediaIds, runStatus: previous.runStatus,
    activityUpdatedAtMs: previous.activityUpdatedAtMs,
    liveStatus: previous.liveStatus,
    executionActivity: previous.executionActivity,
    textSurface: payload.textSurface || previous.textSurface,
    activityTools: (event === 'tool_start' || event === 'tool_end' || event === 'progress' || event === 'run_end' || event === 'error' || event === 'assistant_message_end' || !!payload.liveStatus)
      ? previous.activityTools?.map((item: XopcLiveActivityTool): XopcLiveActivityTool => ({
        id: item.id, kind: item.kind, status: item.status, label: item.label, ambientLabel: item.ambientLabel,
        target: item.target, detail: item.detail, durationMs: item.durationMs, internal: item.internal })) : previous.activityTools,
    media: event === 'tts_audio' ? previous.media?.slice() : previous.media,
    blocks: previous.blocks?.map((block: XopcChatBlock): XopcChatBlock =>
      event === 'assistant_delta' && block.segmentId !== (payload.messageId || runId) ? block : ({
      id: block.id, kind: block.kind, text: block.text, segmentId: block.segmentId, presentation: block.presentation,
      conversationSurface: block.conversationSurface,
      review: block.review })) }
    : { id: 'live:' + runId, role: 'assistant', turnId: runId, text: '', blocks: [], live: true, executionActivity: true,
      textSurface: payload.textSurface, timestampMs: Date.now() };
  row.executionActivity = true;
  let blocks = row.blocks || [];
  reduceChatLiveActivity(row, event, payload);
  if (event === 'assistant_delta') {
    const segment = payload.messageId || runId;
    const isConversation = payload.textSurface === 'conversation' || row.textSurface === 'conversation';
    if (isConversation) {
      blocks = blocks.filter((block: XopcChatBlock): boolean =>
        !(block.kind === 'text' && block.conversationSurface && block.presentation !== 'answer' && block.segmentId !== segment));
    }
    let target = blocks.find((block: XopcChatBlock): boolean => block.kind === 'text' && block.segmentId === segment);
    if (payload.offset !== undefined && payload.offset !== (target?.text.length || 0)) return row;
    if (!target) {
      target = { id: segment + ':text', kind: 'text', text: '', segmentId: segment, presentation: 'pending',
        conversationSurface: isConversation || undefined };
      blocks.push(target);
    } else if (isConversation) {
      target.conversationSurface = true;
    }
    target.text += payload.delta || '';
  } else if (event === 'assistant_message_end') {
    const entryId = typeof payload.transcriptEntryId === 'string' ? payload.transcriptEntryId.trim() : '';
    if (entryId) row.transcriptEntryId = entryId;
    if (payload.presentation === 'answer' || payload.presentation === 'narration') {
      blocks.forEach((block: XopcChatBlock): void => {
        if (block.kind === 'text' && (!payload.messageId || block.segmentId === payload.messageId)) {
          block.presentation = payload.presentation === 'narration' ? 'narration' : 'answer';
          if (block.presentation === 'narration' && !block.conversationSurface) {
            block.text = block.text.replace(/\s+/g, ' ').trim().slice(0, 160);
            if (block.text) {
              const entryId = 'narration:' + (block.segmentId || block.id);
              const entries = row.activityTools || [];
              if (!entries.some((item: XopcLiveActivityTool): boolean => item.id === entryId)) {
                for (let i = 0; i < entries.length; i++) {
                  if (entries[i].kind === 'milestone' && entries[i].status === 'running') {
                    entries[i].status = 'completed';
                  }
                }
                entries.push({ id: entryId, kind: 'milestone', status: 'completed', label: block.text });
                row.activityTools = entries.slice(-120);
              }
            }
          }
        }
      });
    }
  } else if (event === 'ui_surface') {
    const update = chatA2uiUpdate(payload);
    if (update) row.a2uiUpdates = mergeChatA2uiUpdates(row.a2uiUpdates, [update]);
  } else if (event === 'tool_end') {
    if (payload.deliveries?.length) {
      const deliveries = new Map<string, XopcProductDelivery>();
      for (const delivery of (row.deliveries || []).concat(payload.deliveries)) deliveries.set(JSON.stringify(delivery), delivery);
      row.deliveries = Array.from(deliveries.values());
    }
    const memReceipt = extractMemoryReceiptFromPayload(payload.toolName, payload.details, payload.result);
    if (memReceipt) {
      row.memoryReceipts = mergeMemoryReceipts(row.memoryReceipts, [memReceipt]);
    }
  } else if (event === 'tts_audio' && payload.uri) {
    const media = row.media || [];
    if (!media.some((file): boolean => file.uri === payload.uri)) media.push({ id: row.id + ':audio:' + media.length,
      name: payload.name || 'voice.mp3', type: 'audio', mimeType: payload.mimeType || 'audio/mpeg', size: 0, uri: payload.uri });
    row.media = media;
  } else if (event === 'review' && payload.review?.type === 'review') {
    const id = (payload.messageId || runId) + ':review';
    const index = blocks.findIndex((block: XopcChatBlock): boolean => block.id === id);
    const review: XopcChatBlock = { id, kind: 'review', text: '', review: chatReview(payload.review) };
    if (index < 0) blocks.push(review); else blocks[index] = review;
  } else if (event === 'turn_outcome') row.outcome = chatOutcome(payload as Object as XopcTurnOutcome);
  else if (event === 'progress') row.progress = '';
  else if (event === 'error') { row.live = false; row.progress = ''; row.runStatus = 'error'; }
  else if (event === 'run_end') {
    row.live = false; row.progress = '';
    row.runStatus = payload.status || row.runStatus;
  }
  row.blocks = blocks;
  // Appending text cannot change tool results or thinking. Avoid serializing them on each flush.
  if (event === 'assistant_delta' && previous) {
    row.text = blocks.length === 1 && blocks[0].kind === 'text' ? blocks[0].text.trim()
      : blocks.filter((block: XopcChatBlock): boolean => block.kind === 'text')
        .map((block: XopcChatBlock): string => block.text).join('\n').trim();
    row.thinking = previous.thinking;
    row.toolCalls = previous.toolCalls;
    row.tools = previous.tools;
    return row;
  }
  return refreshChatRow(row);
}
