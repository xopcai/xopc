import { XopcProductPresentation } from '../model/chat';
import {
  XopcChatScheduleCronRule,
  XopcChatScheduleIntervalRule,
  XopcChatScheduleMode,
  XopcChatScheduleProposal,
  XopcChatScheduleRule,
  XopcChatScheduleStatus,
} from '../model/chatSchedule';
import { capabilityText } from './capabilityText';
import { composerRange } from './composerTokens';

export interface XopcScheduleSkillInsertion {
  text: string;
  cursor: number;
}

export function isScheduleTerminalStatus(status?: string): boolean {
  return status === 'completed' || status === 'expired' || status === 'failed' || status === 'cancelled';
}

export function buildIntervalRule(everyMs: number): XopcChatScheduleIntervalRule {
  const safeMs = Math.max(60_000, Math.round(everyMs));
  return { kind: 'interval', everyMs: safeMs };
}

export function buildCronRule(expr: string, tz?: string): XopcChatScheduleCronRule {
  const trimmedTz = tz?.trim() ?? '';
  if (trimmedTz.length > 0) {
    return { kind: 'cron', expr: expr.trim(), tz: trimmedTz };
  }
  return { kind: 'cron', expr: expr.trim() };
}

export function formatScheduleCadence(rule: XopcChatScheduleRule | undefined, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (!rule) return zh ? '定时' : 'Scheduled';
  if (rule.kind === 'cron') {
    const expr = rule.expr?.trim() || '* * * * *';
    return 'Cron (' + expr + ')';
  }
  const rawMs = typeof rule.everyMs === 'number' && Number.isFinite(rule.everyMs) ? rule.everyMs : 900_000;
  const minutes = Math.max(1, Math.round(rawMs / 60_000));
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return zh ? '每 ' + hours.toString() + ' 小时' : 'Every ' + hours.toString() + 'h';
  }
  return zh ? '每 ' + minutes.toString() + ' 分钟' : 'Every ' + minutes.toString() + 'm';
}

export function formatScheduleTimeShort(ms: number | null | undefined, language: string, nowMs?: number): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms) || ms <= 0) return '—';
  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const now = nowMs !== undefined ? new Date(nowMs) : new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) return hh + ':' + mm;
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return language.toLowerCase().startsWith('zh')
    ? month.toString() + '/' + day.toString() + ' ' + hh + ':' + mm
    : month.toString() + '/' + day.toString() + ' ' + hh + ':' + mm;
}

export function formatSkipReason(reason: string | undefined, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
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

export function formatWatcherStateSummary(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!trimmed.startsWith('{')) return trimmed;
  try {
    const parsed: Object = JSON.parse(trimmed) as Object;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return trimmed;
    const record = parsed as Record<string, Object | null | undefined>;
    const keys = Object.keys(record);
    const values = Object.values(record);
    const parts: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const val = values[i];
      if (val === null || val === undefined || val === '') continue;
      if (Array.isArray(val)) {
        parts.push(key + ': ' + val.length.toString());
      } else if (typeof val === 'object') {
        continue;
      } else {
        parts.push(key + ': ' + String(val));
      }
      if (parts.length >= 6) break;
    }
    return parts.length > 0 ? parts.join(' · ') : trimmed;
  } catch (_) {
    return trimmed;
  }
}

export function formatScheduleStatusLabel(status: XopcChatScheduleStatus | string, mode: XopcChatScheduleMode | string, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (status === 'active') {
    if (mode === 'watch') return zh ? '跟进中' : 'Watching';
    return zh ? '定时发送中' : 'Scheduled';
  }
  if (zh && mode === 'watch') {
    if (status === 'paused') return '跟进已暂停';
    if (status === 'draft') return '待开启跟进';
  }
  if (status === 'paused') return zh ? '已暂停' : 'Paused';
  if (status === 'draft') return zh ? '待确认提案' : 'Draft proposal';
  if (status === 'completed') return zh ? '已完成' : 'Completed';
  if (status === 'expired') return zh ? '已过期' : 'Expired';
  if (status === 'failed') return zh ? '失败已暂停' : 'Failed';
  if (status === 'cancelled') return zh ? '已取消' : 'Cancelled';
  return status;
}

export function parseScheduleProposalFromPresentation(presentation?: XopcProductPresentation): XopcChatScheduleProposal | undefined {
  if (!presentation || presentation.kind !== 'chat_schedule_proposal') return undefined;
  const scheduleId = typeof presentation.scheduleId === 'string' ? presentation.scheduleId.trim() : '';
  const conversationId = typeof presentation.conversationId === 'string' ? presentation.conversationId.trim() : '';
  const prompt = typeof presentation.prompt === 'string' ? presentation.prompt : '';
  const modeRaw = presentation.mode;
  const mode: XopcChatScheduleMode = modeRaw === 'direct' ? 'direct' : 'watch';
  const rawRule = presentation.schedule;
  if (!scheduleId || !conversationId || !rawRule || (rawRule.kind !== 'interval' && rawRule.kind !== 'cron')) {
    return undefined;
  }
  const schedule: XopcChatScheduleRule = rawRule.kind === 'cron'
    ? { kind: 'cron', expr: typeof rawRule.expr === 'string' ? rawRule.expr : '* * * * *', tz: typeof rawRule.tz === 'string' ? rawRule.tz : undefined }
    : { kind: 'interval', everyMs: typeof rawRule.everyMs === 'number' && rawRule.everyMs > 0 ? rawRule.everyMs : 900_000, anchorMs: typeof rawRule.anchorMs === 'number' ? rawRule.anchorMs : undefined };
  const missingDetails: string[] | undefined = Array.isArray(presentation.missingDetails)
    ? presentation.missingDetails.filter((item: string): boolean => typeof item === 'string' && item.trim().length > 0)
    : undefined;
  return {
    scheduleId,
    conversationId,
    mode,
    prompt,
    watchPrompt: typeof presentation.watchPrompt === 'string' ? presentation.watchPrompt : undefined,
    watcherAgentId: typeof presentation.watcherAgentId === 'string' ? presentation.watcherAgentId : undefined,
    watcherModel: typeof presentation.watcherModel === 'string' ? presentation.watcherModel : undefined,
    schedule,
    stopCondition: typeof presentation.stopCondition === 'string' ? presentation.stopCondition : undefined,
    maxRuns: typeof presentation.maxRuns === 'number' || presentation.maxRuns === null ? presentation.maxRuns : undefined,
    expiresInHours: typeof presentation.expiresInHours === 'number' || presentation.expiresInHours === null ? presentation.expiresInHours : undefined,
    missingDetails: missingDetails && missingDetails.length > 0 ? missingDetails : undefined,
    hasBaseline: presentation.hasBaseline === true,
  };
}

export function insertScheduleSkillToken(text: string, cursor: number, skillName: string): XopcScheduleSkillInsertion {
  const cleanName = skillName.trim();
  if (!cleanName) return { text, cursor: Math.min(text.length, Math.max(0, cursor)) };
  const safeCursor = Math.min(text.length, Math.max(0, cursor));
  const token = '/skill:' + cleanName + ' ';
  const range = composerRange(text, safeCursor);
  if (range && range.kind === 'slash') {
    const before = text.slice(0, range.start);
    const after = text.slice(range.end);
    const nextText = before + token + after;
    return { text: nextText, cursor: before.length + token.length };
  }
  const before = text.slice(0, safeCursor);
  const after = text.slice(safeCursor);
  const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
  const inserted = (needsLeadingSpace ? ' ' : '') + token;
  const nextText = before + inserted + after;
  return { text: nextText, cursor: before.length + inserted.length };
}

export function stripSkillWireTokensForPreview(text: string, labels: Map<string, string> = new Map<string, string>()): string {
  if (!text) return '';
  return capabilityText(text, labels, false).text.replace(/\s+/g, ' ').trim();
}
