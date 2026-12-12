import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import type { CalendarOccurrence, HomeAdvisor } from '@xopcai/gateway-contract';

import { CalendarService } from '../calendar/index.js';
import { DurableState } from '../storage/sqlite/durable-state.js';
import { TaskRepository } from '../tasks/task-repository.js';
import { TaskReadModelProjector } from '../tasks/task-read-model-projector.js';
import { listFocusRules } from './focus-rules.js';
import { listMatters, type FollowUpMatter } from './matters.js';
import { localDay } from './proactivity/settings.js';
import { listBufferedDigestCandidates, listProactiveInboxItems } from './repository.js';
import type { ProactiveItem } from './types.js';

export const DAILY_BRIEFINGS_NAMESPACE = 'proactive.daily-briefings';
const BRIEFING_RETENTION_MS = 14 * 86_400_000;
const BRIEFING_TTL_MS = 18 * 3_600_000;

export const DailyBriefingWindowSchema = z.enum(['morning', 'evening']);
export type DailyBriefingWindow = z.infer<typeof DailyBriefingWindowSchema>;

export const DailyBriefingSectionKindSchema = z.enum(['schedule', 'attention', 'signals', 'recommended']);
export type DailyBriefingSectionKind = z.infer<typeof DailyBriefingSectionKindSchema>;

export const DailyBriefingItemSchema = z.object({
  id: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(180),
  detail: z.string().trim().min(1).max(400),
  meta: z.string().trim().max(120).optional(),
  href: z.string().trim().max(500).optional(),
  projectId: z.string().trim().max(200).optional(),
}).strict();
export type DailyBriefingItem = z.infer<typeof DailyBriefingItemSchema>;

export const DailyBriefingSectionSchema = z.object({
  kind: DailyBriefingSectionKindSchema,
  heading: z.string().trim().min(1).max(80),
  items: z.array(DailyBriefingItemSchema).min(1).max(6),
}).strict();
export type DailyBriefingSection = z.infer<typeof DailyBriefingSectionSchema>;

export const DailyBriefingRecordSchema = z.object({
  id: z.string().trim().min(1).max(120),
  ownerId: z.string().trim().min(1).max(120),
  window: DailyBriefingWindowSchema,
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  locale: z.enum(['zh', 'en']),
  headline: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(600),
  sections: z.array(DailyBriefingSectionSchema).min(1).max(4),
  ctaLabel: z.string().trim().min(1).max(60),
  prefillPrompt: z.string().trim().min(1).max(3_500),
  focusTopics: z.array(z.string().trim().min(1).max(120)).max(8).default([]),
  itemCount: z.number().int().positive(),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
}).strict();
export type DailyBriefingRecord = z.infer<typeof DailyBriefingRecordSchema>;

export interface GenerateDailyBriefingInput {
  ownerId: string;
  window: DailyBriefingWindow;
  locale: 'zh' | 'en';
  timezone?: string;
  now?: number;
  advisor?: HomeAdvisor;
  calendarOccurrences?: readonly CalendarOccurrence[];
  proactiveItems?: readonly ProactiveItem[];
  bufferedDigestItems?: readonly ProactiveItem[];
  matters?: readonly FollowUpMatter[];
  attentionTasks?: ReadonlyArray<{ id: string; title: string; detail: string; projectId?: string }>;
  focusTopics?: readonly string[];
  persist?: boolean;
}

function storeFor(ownerId: string): DurableState<DailyBriefingRecord> {
  return new DurableState<DailyBriefingRecord>(DAILY_BRIEFINGS_NAMESPACE, ownerId);
}

function trimTo(value: string, max: number): string {
  const normalized = value.replace(/\s+/gu, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function formatClockTime(epochMs: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(epochMs);
  } catch {
    return new Date(epochMs).toISOString().slice(11, 16);
  }
}

function collectDefaultCalendarOccurrences(window: DailyBriefingWindow, now: number, timezone: string): CalendarOccurrence[] {
  try {
    const startMs = now;
    const endMs = window === 'morning' ? now + 15 * 3_600_000 : now + 18 * 3_600_000;
    return new CalendarService().listOccurrences({
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
      timezone,
      includeCancelled: false,
      limit: 6,
    }).occurrences.filter((occ) => !occ.allDay && occ.status !== 'cancelled');
  } catch {
    return [];
  }
}

function collectDefaultAttentionTasks(locale: 'zh' | 'en'): Array<{ id: string; title: string; detail: string; projectId?: string }> {
  try {
    const tasks = new TaskRepository().list({ limit: 40 });
    const projector = new TaskReadModelProjector();
    const results: Array<{ id: string; title: string; detail: string; projectId?: string }> = [];
    for (const task of tasks) {
      if (task.phase === 'closed') continue;
      const model = projector.project(task);
      const attn = model.attention[0];
      if (!attn && model.personalAttention !== 'review') continue;
      results.push({
        id: task.id,
        title: task.title,
        detail: attn?.summary || (locale === 'zh' ? '等待你验收结果' : 'Ready for your review'),
        ...(task.projectId ? { projectId: task.projectId } : {}),
      });
      if (results.length >= 4) break;
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * Synthesizes a calm, bounded morning or evening Ada Daily Briefing from real local state.
 * Returns `null` when all sections are empty (quiet-by-default; zero noise).
 */
export function generateDailyBriefing(input: GenerateDailyBriefingInput): DailyBriefingRecord | null {
  const now = input.now ?? Date.now();
  const timezone = input.timezone || 'Asia/Shanghai';
  const dateKey = localDay(now, timezone);
  const zh = input.locale === 'zh';

  const occurrences = (input.calendarOccurrences ?? collectDefaultCalendarOccurrences(input.window, now, timezone))
    .filter((occ) => !occ.allDay && occ.status !== 'cancelled');
  const attentionTasks = input.attentionTasks ?? collectDefaultAttentionTasks(input.locale);
  const matters = (input.matters ?? (() => {
    try { return listMatters(input.ownerId, { includeClosed: false }); } catch { return []; }
  })()).filter((m) => m.status === 'waiting_user');

  const inboxItems = (input.proactiveItems ?? (() => {
    try { return listProactiveInboxItems(input.ownerId, { includeActed: false, limit: 8 }); } catch { return []; }
  })()).filter((item) => item.category !== 'pulse_digest' && item.validUntil > now);

  const bufferedItems = (input.bufferedDigestItems ?? (() => {
    try { return listBufferedDigestCandidates(input.ownerId); } catch { return []; }
  })()).filter((item) => item.validUntil > now);

  const focusTopics = input.focusTopics
    ? [...input.focusTopics].slice(0, 8)
    : (() => {
      try {
        return listFocusRules(input.ownerId, { enabledOnly: true })
          .filter((r) => r.mode === 'briefing_topic' || r.mode === 'watch')
          .slice(0, 6)
          .map((r) => r.title);
      } catch {
        return [];
      }
    })();

  const sections: DailyBriefingSection[] = [];

  if (occurrences.length > 0) {
    sections.push({
      kind: 'schedule',
      heading: zh
        ? (input.window === 'morning' ? '今日关键日程' : '接下来关键日程')
        : (input.window === 'morning' ? 'Today’s key schedule' : 'Coming up next'),
      items: occurrences.slice(0, 4).map((occ) => ({
        id: `cal:${occ.eventId}:${occ.startAtMs}`,
        title: trimTo(occ.title, 160),
        detail: trimTo(occ.notes || occ.location || (zh ? '可提前整理议程与背景资料' : 'Prep agenda and context ahead of time'), 360),
        meta: formatClockTime(occ.startAtMs, timezone),
      })),
    });
  }

  const attentionEntries: DailyBriefingItem[] = [
    ...attentionTasks.slice(0, 3).map((task) => ({
      id: `task:${task.id}`,
      title: trimTo(task.title, 160),
      detail: trimTo(task.detail, 360),
      meta: zh ? '待你拍板' : 'Needs decision',
      href: `/tasks?task=${encodeURIComponent(task.id)}`,
      ...(task.projectId ? { projectId: task.projectId } : {}),
    })),
    ...matters.slice(0, 2).map((matter) => ({
      id: `matter:${matter.id}`,
      title: trimTo(matter.title, 160),
      detail: trimTo(matter.lastSummary || matter.goal, 360),
      meta: zh ? '跟进有新动态' : 'Follow-up update',
    })),
  ].slice(0, 4);

  if (attentionEntries.length > 0) {
    sections.push({
      kind: 'attention',
      heading: zh ? '需要你拍板或跟进' : 'Needs your decision',
      items: attentionEntries,
    });
  }

  const combinedSignals = [...inboxItems, ...bufferedItems]
    .filter((item, idx, arr) => arr.findIndex((other) => other.id === item.id) === idx)
    .slice(0, 4);
  if (combinedSignals.length > 0) {
    sections.push({
      kind: 'signals',
      heading: zh
        ? (input.window === 'morning' ? '隔夜与最新动态' : '今日汇总动态')
        : (input.window === 'morning' ? 'Overnight & fresh signals' : 'Today’s digest'),
      items: combinedSignals.map((sig) => ({
        id: `sig:${sig.id}`,
        title: trimTo(sig.title, 160),
        detail: trimTo(sig.summary, 360),
        meta: sig.provenance.source,
        ...(sig.provenance.matchedProjectId ? { projectId: sig.provenance.matchedProjectId } : {}),
      })),
    });
  }

  if (input.advisor?.state === 'ready' && input.advisor.primary.expiresAt > now) {
    const primary = input.advisor.primary;
    sections.push({
      kind: 'recommended',
      heading: zh
        ? (input.window === 'morning' ? '今日最值得推进' : '明天可提前准备')
        : (input.window === 'morning' ? 'Top move today' : 'Worth prepping next'),
      items: [{
        id: `opp:${primary.id}`,
        title: trimTo(primary.title, 160),
        detail: trimTo(primary.outcome || primary.rationale, 360),
        meta: primary.ctaLabel || (zh ? '高优先建议' : 'Top recommendation'),
        ...(primary.projectId ? { projectId: primary.projectId, href: `/projects/${encodeURIComponent(primary.projectId)}` } : {}),
      }],
    });
  }

  if (sections.length === 0) {
    return null;
  }

  const itemCount = sections.reduce((sum, sec) => sum + sec.items.length, 0);
  const headline = zh
    ? (input.window === 'morning' ? `早安简报 · ${itemCount} 项值得关注` : `日终收口 · ${itemCount} 项待确认或动态`)
    : (input.window === 'morning' ? `Morning brief · ${itemCount} items` : `Evening wrap-up · ${itemCount} items`);

  const summaryParts = sections.map((sec) => `${sec.heading}：${sec.items.map((i) => i.title).slice(0, 2).join('、')}`);
  const summary = trimTo(summaryParts.join('；'), 580);

  const bulletLines = sections.flatMap((sec) => [
    `## ${sec.heading}`,
    ...sec.items.map((item) => `- ${item.title}${item.meta ? ` (${item.meta})` : ''}：${item.detail}`),
  ]);

  const prefillPrompt = zh
    ? `结合我今天的${input.window === 'morning' ? '晨间简报' : '日终收口'}内容，帮我按优先级排个 3 步行动清单，并标注哪些可以先交给你在后台起草或调查（暂不执行外部写入）：\n\n${bulletLines.join('\n')}`
    : `Using my ${input.window === 'morning' ? 'morning brief' : 'evening wrap-up'} below, prioritize the top 3 concrete moves and highlight which ones you can prepare as private drafts first (no external writes yet):\n\n${bulletLines.join('\n')}`;

  const record = DailyBriefingRecordSchema.parse({
    id: `briefing-${input.window}-${dateKey}-${randomUUID().slice(0, 6)}`,
    ownerId: input.ownerId,
    window: input.window,
    dateKey,
    locale: input.locale,
    headline,
    summary,
    sections,
    ctaLabel: zh
      ? (input.window === 'morning' ? '梳理今日优先级' : '收口今日并规划明天')
      : (input.window === 'morning' ? 'Prioritize my day' : 'Wrap up & plan tomorrow'),
    prefillPrompt: prefillPrompt.slice(0, 3_500),
    focusTopics,
    itemCount,
    createdAt: now,
    expiresAt: now + BRIEFING_TTL_MS,
  });

  if (input.persist !== false) {
    const store = storeFor(input.ownerId);
    store.set(`${dateKey}:${input.window}`, record);
    for (const [key, entry] of store.entries()) {
      if (entry && typeof entry.createdAt === 'number' && entry.createdAt < now - BRIEFING_RETENTION_MS) {
        store.delete(key);
      }
    }
  }

  return record;
}

export function listDailyBriefings(ownerId: string, limit = 10): DailyBriefingRecord[] {
  try {
    return [...storeFor(ownerId).entries()]
      .map(([, val]) => DailyBriefingRecordSchema.safeParse(val))
      .filter((parsed): parsed is { success: true; data: DailyBriefingRecord } => parsed.success)
      .map((parsed) => parsed.data)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, Math.max(1, Math.min(30, limit)));
  } catch {
    return [];
  }
}

export function getLatestDailyBriefing(ownerId: string, now = Date.now()): DailyBriefingRecord | undefined {
  return listDailyBriefings(ownerId, 4).find((record) => record.expiresAt > now);
}
