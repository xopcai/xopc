import type {
  ChatSchedule,
  ChatScheduleBusyPolicy,
  ChatScheduleMode,
  ChatScheduleRule,
  ChatScheduleRun,
  ChatScheduleSkipReason,
  ChatScheduleStatePayload,
  CreateChatScheduleInput,
  UpdateChatScheduleInput,
} from '@xopcai/gateway-contract';

import { messages } from '@/i18n/messages';
import { formatCronExpressionLabel } from '@/lib/cron-format';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { applyChatScheduleListPresence } from './chat-schedule-presence-store';

export interface ChatScheduleOverviewItem extends ChatSchedule {
  conversationName?: string;
  projectId?: string;
  agentId?: string;
}

export const OPEN_CHAT_SCHEDULE_DIALOG_EVENT = 'open-chat-schedule-dialog';

export interface OpenChatScheduleDialogDetail {
  conversationId: string;
  initialTab?: 'config' | 'runs';
  /** Specific schedule ID to select, or `'new'` to start creating an additional schedule. */
  scheduleId?: string | 'new';
  prefill?: {
    scheduleId?: string;
    mode?: ChatScheduleMode;
    prompt?: string;
    watchPrompt?: string;
    watcherAgentId?: string;
    watcherModel?: string;
    schedule?: ChatScheduleRule;
    stopCondition?: string;
    busyPolicy?: ChatScheduleBusyPolicy;
    maxRuns?: number | null;
    expiresInHours?: number | null;
  };
}

export function dispatchOpenChatScheduleDialog(detail: OpenChatScheduleDialogDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<OpenChatScheduleDialogDetail>(OPEN_CHAT_SCHEDULE_DIALOG_EVENT, { detail }));
}

function syncPresenceFromState(conversationId: string, state: ChatScheduleStatePayload): void {
  const list = state.schedules ?? (state.schedule ? [state.schedule] : []);
  applyChatScheduleListPresence(conversationId, list);
}

export async function fetchAllChatSchedules(projectId?: string): Promise<ChatScheduleOverviewItem[]> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
  const res = await fetchJson<{ ok: true; payload: { schedules: ChatScheduleOverviewItem[] } }>(
    apiUrl(`/api/chat-schedules${qs}`),
  );
  return res.payload.schedules;
}

export async function fetchChatScheduleState(conversationId: string, limit = 50): Promise<ChatScheduleStatePayload> {
  const res = await fetchJson<{ ok: true; payload: ChatScheduleStatePayload }>(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/schedules?limit=${limit}`),
  );
  syncPresenceFromState(conversationId, res.payload);
  return res.payload;
}

export async function createChatSchedule(
  conversationId: string,
  input: CreateChatScheduleInput,
): Promise<{ schedule: ChatSchedule; state: ChatScheduleStatePayload }> {
  const res = await fetchJson<{ ok: true; payload: { schedule: ChatSchedule; state: ChatScheduleStatePayload } }>(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/schedules`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  syncPresenceFromState(conversationId, res.payload.state);
  return res.payload;
}

export async function updateChatSchedule(
  conversationId: string,
  scheduleId: string,
  patch: UpdateChatScheduleInput,
): Promise<{ schedule: ChatSchedule; state: ChatScheduleStatePayload }> {
  const res = await fetchJson<{ ok: true; payload: { schedule: ChatSchedule; state: ChatScheduleStatePayload } }>(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/schedules/${encodeURIComponent(scheduleId)}`),
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  );
  syncPresenceFromState(conversationId, res.payload.state);
  return res.payload;
}

export async function deleteChatSchedule(
  conversationId: string,
  scheduleId: string,
): Promise<{ deleted: boolean; state: ChatScheduleStatePayload }> {
  const res = await fetchJson<{ ok: true; payload: { deleted: boolean; state: ChatScheduleStatePayload } }>(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/schedules/${encodeURIComponent(scheduleId)}`),
    { method: 'DELETE' },
  );
  syncPresenceFromState(conversationId, res.payload.state);
  return res.payload;
}

export async function activateChatScheduleDraft(
  conversationId: string,
  scheduleId: string,
): Promise<{ schedule: ChatSchedule; state: ChatScheduleStatePayload }> {
  const res = await fetchJson<{ ok: true; payload: { schedule: ChatSchedule; state: ChatScheduleStatePayload } }>(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/schedules/${encodeURIComponent(scheduleId)}/activate`),
    { method: 'POST' },
  );
  syncPresenceFromState(conversationId, res.payload.state);
  return res.payload;
}

export async function cancelChatScheduleDraft(
  conversationId: string,
  scheduleId: string,
): Promise<{ schedule: ChatSchedule; state: ChatScheduleStatePayload }> {
  const res = await fetchJson<{ ok: true; payload: { schedule: ChatSchedule; state: ChatScheduleStatePayload } }>(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/schedules/${encodeURIComponent(scheduleId)}/cancel-draft`),
    { method: 'POST' },
  );
  syncPresenceFromState(conversationId, res.payload.state);
  return res.payload;
}

export async function triggerChatScheduleNow(
  conversationId: string,
  scheduleId: string,
): Promise<{ triggered: boolean; run: ChatScheduleRun; skipReason?: ChatScheduleSkipReason; state: ChatScheduleStatePayload }> {
  const res = await fetchJson<{
    ok: boolean;
    payload: { triggered: boolean; run: ChatScheduleRun; skipReason?: ChatScheduleSkipReason; state: ChatScheduleStatePayload };
  }>(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/schedules/${encodeURIComponent(scheduleId)}/trigger`),
    { method: 'POST' },
  );
  syncPresenceFromState(conversationId, res.payload.state);
  return res.payload;
}

export function formatScheduleCadence(rule: ChatScheduleRule, language: 'en' | 'zh'): string {
  const zh = language === 'zh';
  if (rule.kind === 'cron') {
    const locale = language === 'zh' ? 'zh-CN' : 'en-US';
    const badgeLabels = messages(language).cron.scheduleBadge;
    const label = formatCronExpressionLabel(
      rule.expr,
      locale,
      badgeLabels,
      rule.tz ? { timezone: rule.tz } : undefined,
    );
    const tzSuffix = rule.tz ? ` (${rule.tz})` : '';
    if (!label || label === badgeLabels.customSchedule) {
      return `Cron (${rule.expr})${tzSuffix}`;
    }
    return `${label}${tzSuffix}`;
  }
  const minutes = Math.round(rule.everyMs / 60_000);
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return zh ? `每 ${hours} 小时` : `Every ${hours}h`;
  }
  return zh ? `每 ${minutes} 分钟` : `Every ${minutes}m`;
}

export function formatSkipReason(reason: ChatScheduleSkipReason | undefined, language: 'en' | 'zh'): string {
  const zh = language === 'zh';
  switch (reason) {
    case 'active_run':
      return zh ? '对话正在执行中' : 'Chat is currently running';
    case 'queued_inputs':
      return zh ? '队列中有待处理消息' : 'Queued messages pending';
    case 'awaiting_clarification':
      return zh ? '等待用户确认或澄清' : 'Waiting for user clarification';
    case 'awaiting_secret':
      return zh ? '等待用户输入密钥' : 'Waiting for secret input';
    case 'session_blocked':
      return zh ? '会话暂时忙碌' : 'Session is currently busy';
    default:
      return zh ? '对话忙碌' : 'Session busy';
  }
}

export function formatScheduleTimeShort(ms: number | null | undefined, language: 'en' | 'zh'): string {
  if (!ms) return '—';
  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mm}`;
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return language === 'zh' ? `${month}/${day} ${hh}:${mm}` : `${month}/${day} ${hh}:${mm}`;
}
