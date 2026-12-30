import type { ToolActivity } from '@xopcai/gateway-contract';
import type { RealtimeDelivery } from './broker.js';
import type { ChatStreamEvent } from '../gateway/chat-stream/protocol.js';
import { conciseProgress } from '../session/compact-history.js';
import { projectToolWaitDetails } from '../session/client-history.js';

function compactToolActivity(activity: ToolActivity | undefined): Partial<ToolActivity> | undefined {
  if (!activity) return undefined;
  return {
    category: activity.category,
    action: activity.action,
    status: activity.status,
    ...(activity.label ? { label: activity.label } : {}),
    ...(activity.ambientLabel ? { ambientLabel: activity.ambientLabel } : {}),
    ...(activity.target ? { target: activity.target } : {}),
    ...(activity.detail ? { detail: activity.detail } : {}),
    ...(activity.durationMs !== undefined ? { durationMs: activity.durationMs } : {}),
    ...(activity.internal ? { internal: true } : {}),
  };
}

/** Keep the original sequence watermark, including across omitted diagnostic events. */
export function compactRunEvent(message: RealtimeDelivery): RealtimeDelivery | null {
  if (message.kind !== 'realtime.event' || !message.payload.topic.startsWith('run:')) return message;
  const event = message.payload.data as ChatStreamEvent;
  let payload: unknown = event.payload;
  switch (event.type) {
    case 'tool_start':
      if (!event.payload.toolCallId) return null;
      payload = { toolCallId: event.payload.toolCallId, messageId: event.payload.messageId,
        toolName: event.payload.toolName, activity: compactToolActivity(event.payload.activity),
        ...(event.payload.liveStatus ? { liveStatus: event.payload.liveStatus } : {}) };
      break;
    case 'tool_end': {
      const details = event.payload.result?.details as { id?: unknown } | undefined;
      const waiting = projectToolWaitDetails(details);
      const id = details?.id;
      const generatedMediaId = event.payload.status === 'success' && typeof id === 'string' && (
        (event.payload.toolName === 'music_generation' && /^[a-f0-9]{64}$/.test(id))
        || (event.payload.toolName === 'video_draft' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
      ) ? id : undefined;
      payload = { toolCallId: event.payload.toolCallId, messageId: event.payload.messageId,
        toolName: event.payload.toolName, status: event.payload.status, activity: compactToolActivity(event.payload.activity),
        ...(event.payload.liveStatus ? { liveStatus: event.payload.liveStatus } : {}),
        ...(waiting ? { result: { details: waiting } } : {}),
        ...(generatedMediaId ? { generatedMediaId } : {}),
        ...(event.payload.status === 'success' && event.payload.deliveries?.length
          ? { deliveries: event.payload.deliveries } : {}) };
      break;
    }
    case 'progress':
      if (event.payload.stage === 'model_retry' || event.payload.stage === 'model_fallback') {
        payload = { stage: event.payload.stage, message: '', completed: event.payload.completed, total: event.payload.total,
          ...(event.payload.liveStatus ? { liveStatus: event.payload.liveStatus } : {}) };
        break;
      }
      if (!event.payload.publicSummary && !event.payload.liveStatus && !event.payload.activity) return null;
      payload = {
        ...(event.payload.stage ? { stage: event.payload.stage } : {}),
        ...(event.payload.toolCallId ? { toolCallId: event.payload.toolCallId } : {}),
        ...(event.payload.activity ? { activity: compactToolActivity(event.payload.activity) } : {}),
        ...(event.payload.publicSummary ? { message: conciseProgress(event.payload.publicSummary) } : {}),
        ...(event.payload.liveStatus ? { liveStatus: event.payload.liveStatus } : {}),
      };
      break;
    case 'turn_outcome':
      payload = { ...event.payload, evidence: [], changeSet: undefined };
      break;
    case 'user_message': payload = {}; break;
    case 'run_start': case 'run_end': case 'assistant_delta': case 'assistant_message_end':
    case 'error': case 'clarify_request': case 'secret_request': case 'browser_input_form': case 'browser_takeover': case 'session_config_updated': case 'tts_audio': case 'review': break;
    default: return null;
  }
  return { ...message, payload: { ...message.payload, data: { ...event, payload } } };
}
