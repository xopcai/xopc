import {
  XopcChatScheduleApiEnvelope,
  XopcChatScheduleCreateInput,
  XopcChatScheduleDeletePayload,
  XopcChatScheduleMutationPayload,
  XopcChatScheduleState,
  XopcChatScheduleTriggerResult,
  XopcChatScheduleUpdateInput,
} from '../model/chatSchedule';
import { gatewaySession } from '../service/gatewaySession';
import { localSessionStore } from '../service/localSessionStore';
import { XopcHttpError } from '../service/transport';

function emptyScheduleState(conversationId: string): XopcChatScheduleState {
  return {
    conversationId,
    schedule: null,
    draft: null,
    runs: [],
  };
}

function parseEnvelopeError(rawBody: string, fallback: string): string {
  if (!rawBody.trim()) return fallback;
  try {
    const parsed = JSON.parse(rawBody) as XopcChatScheduleApiEnvelope<Object>;
    const msg = parsed.error?.message?.trim() ?? '';
    if (msg.length > 0) return msg;
    const code = parsed.error?.code?.trim() ?? '';
    if (code.length > 0) return code;
  } catch (_) {
    // Ignore non-JSON bodies
  }
  return fallback;
}

export class XopcChatScheduleRepository {
  private basePath(conversationId: string): string {
    return '/api/sessions/' + encodeURIComponent(conversationId) + '/schedules';
  }

  async getState(conversationId: string, limit: number = 25): Promise<XopcChatScheduleState> {
    if (!conversationId.trim()) return emptyScheduleState(conversationId);
    if (await localSessionStore.read(conversationId)) {
      return emptyScheduleState(conversationId);
    }
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    try {
      const raw = await gatewaySession.request(this.basePath(conversationId) + '?limit=' + safeLimit.toString());
      const envelope = JSON.parse(raw) as XopcChatScheduleApiEnvelope<XopcChatScheduleState>;
      if (!envelope.ok || !envelope.payload) {
        throw new Error(envelope.error?.message || 'INVALID_CHAT_SCHEDULE_STATE');
      }
      return {
        conversationId: envelope.payload.conversationId || conversationId,
        schedule: envelope.payload.schedule ?? null,
        draft: envelope.payload.draft ?? null,
        runs: Array.isArray(envelope.payload.runs) ? envelope.payload.runs : [],
      };
    } catch (error) {
      if (error instanceof XopcHttpError && error.status === 404) {
        return emptyScheduleState(conversationId);
      }
      if (error instanceof XopcHttpError) {
        throw new Error(parseEnvelopeError(error.body, error.message));
      }
      throw error as Error;
    }
  }

  async create(conversationId: string, input: XopcChatScheduleCreateInput): Promise<XopcChatScheduleMutationPayload> {
    if (await localSessionStore.read(conversationId)) {
      throw new Error('SESSION_NOT_MATERIALIZED');
    }
    try {
      const raw = await gatewaySession.request(this.basePath(conversationId), 'POST', JSON.stringify(input));
      const envelope = JSON.parse(raw) as XopcChatScheduleApiEnvelope<XopcChatScheduleMutationPayload>;
      if (!envelope.ok || !envelope.payload?.schedule || !envelope.payload?.state) {
        throw new Error(envelope.error?.message || 'CREATE_SCHEDULE_FAILED');
      }
      return envelope.payload;
    } catch (error) {
      if (error instanceof XopcHttpError) {
        throw new Error(parseEnvelopeError(error.body, error.message));
      }
      throw error as Error;
    }
  }

  async update(
    conversationId: string,
    scheduleId: string,
    patch: XopcChatScheduleUpdateInput,
  ): Promise<XopcChatScheduleMutationPayload> {
    try {
      const raw = await gatewaySession.request(
        this.basePath(conversationId) + '/' + encodeURIComponent(scheduleId),
        'PATCH',
        JSON.stringify(patch),
      );
      const envelope = JSON.parse(raw) as XopcChatScheduleApiEnvelope<XopcChatScheduleMutationPayload>;
      if (!envelope.ok || !envelope.payload?.schedule || !envelope.payload?.state) {
        throw new Error(envelope.error?.message || 'UPDATE_SCHEDULE_FAILED');
      }
      return envelope.payload;
    } catch (error) {
      if (error instanceof XopcHttpError) {
        throw new Error(parseEnvelopeError(error.body, error.message));
      }
      throw error as Error;
    }
  }

  async remove(conversationId: string, scheduleId: string): Promise<XopcChatScheduleDeletePayload> {
    try {
      const raw = await gatewaySession.request(
        this.basePath(conversationId) + '/' + encodeURIComponent(scheduleId),
        'DELETE',
      );
      const envelope = JSON.parse(raw) as XopcChatScheduleApiEnvelope<XopcChatScheduleDeletePayload>;
      if (!envelope.ok || !envelope.payload?.state) {
        throw new Error(envelope.error?.message || 'DELETE_SCHEDULE_FAILED');
      }
      return envelope.payload;
    } catch (error) {
      if (error instanceof XopcHttpError) {
        throw new Error(parseEnvelopeError(error.body, error.message));
      }
      throw error as Error;
    }
  }

  async activateDraft(conversationId: string, scheduleId: string): Promise<XopcChatScheduleMutationPayload> {
    try {
      const raw = await gatewaySession.request(
        this.basePath(conversationId) + '/' + encodeURIComponent(scheduleId) + '/activate',
        'POST',
      );
      const envelope = JSON.parse(raw) as XopcChatScheduleApiEnvelope<XopcChatScheduleMutationPayload>;
      if (!envelope.ok || !envelope.payload?.schedule || !envelope.payload?.state) {
        throw new Error(envelope.error?.message || 'ACTIVATE_SCHEDULE_FAILED');
      }
      return envelope.payload;
    } catch (error) {
      if (error instanceof XopcHttpError) {
        throw new Error(parseEnvelopeError(error.body, error.message));
      }
      throw error as Error;
    }
  }

  async cancelDraft(conversationId: string, scheduleId: string): Promise<XopcChatScheduleMutationPayload> {
    try {
      const raw = await gatewaySession.request(
        this.basePath(conversationId) + '/' + encodeURIComponent(scheduleId) + '/cancel-draft',
        'POST',
      );
      const envelope = JSON.parse(raw) as XopcChatScheduleApiEnvelope<XopcChatScheduleMutationPayload>;
      if (!envelope.ok || !envelope.payload?.schedule || !envelope.payload?.state) {
        throw new Error(envelope.error?.message || 'CANCEL_DRAFT_FAILED');
      }
      return envelope.payload;
    } catch (error) {
      if (error instanceof XopcHttpError) {
        throw new Error(parseEnvelopeError(error.body, error.message));
      }
      throw error as Error;
    }
  }

  async triggerNow(conversationId: string, scheduleId: string): Promise<XopcChatScheduleTriggerResult> {
    try {
      const raw = await gatewaySession.request(
        this.basePath(conversationId) + '/' + encodeURIComponent(scheduleId) + '/trigger',
        'POST',
      );
      const envelope = JSON.parse(raw) as XopcChatScheduleApiEnvelope<XopcChatScheduleTriggerResult>;
      if (!envelope.payload) {
        throw new Error(envelope.error?.message || 'TRIGGER_SCHEDULE_FAILED');
      }
      return envelope.payload;
    } catch (error) {
      if (error instanceof XopcHttpError && error.status === 409) {
        try {
          const parsed = JSON.parse(error.body) as XopcChatScheduleApiEnvelope<XopcChatScheduleTriggerResult>;
          if (parsed.payload) {
            return {
              triggered: false,
              skipReason: parsed.payload.skipReason,
              run: parsed.payload.run,
              state: parsed.payload.state,
            };
          }
        } catch (_) {
          // Fall through to generic busy result
        }
        return { triggered: false, skipReason: 'session_blocked' };
      }
      if (error instanceof XopcHttpError) {
        throw new Error(parseEnvelopeError(error.body, error.message));
      }
      throw error as Error;
    }
  }
}

export const chatScheduleRepository: XopcChatScheduleRepository = new XopcChatScheduleRepository();
