import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { summarizeFocusRulesForPrompt } from './focus-rules.js';
import { listRecurringTasks } from './recurring-task-repository.js';
import { formatLocalPromptTime } from './time-guards.js';

export const STATUS_VIEW_MAX_PLANS_CHARS = 4_000;
export const STATUS_VIEW_CALENDAR_WINDOW_MS = 48 * 3_600_000;

export interface StatusViewMatterItem {
  taskId: string;
  title: string;
  delegated: boolean;
  attentionStatus: 'none' | 'needs_user';
  latestSummary: string;
  nextTriggerAtMs?: number;
}

export interface StatusViewCalendarItem {
  title: string;
  startAtMs: number;
  endAtMs: number;
  startLocal: string;
}

export interface ProactiveStatusView {
  generatedAt: number;
  localTime: string;
  trackedMatters: StatusViewMatterItem[];
  upcomingCalendar: StatusViewCalendarItem[];
  recentPlansExcerpt: string;
  activeFocusRules: string[];
}

/**
 * Live, unstored on-demand StatusView (mirrors today-cloud D19):
 * Aggregates active Tracked matters, upcoming 48h calendar events, dated memory plans,
 * and active Focus Rules in a single read-only snapshot.
 *
 * Audience isolation:
 * - Main Chat / user-facing surfaces MUST pass `includeUndelegated: false`.
 * - Proactive Decision / Scout passes `includeUndelegated: true` to deduplicate across both layers.
 */
export function buildProactiveStatusView(params: {
  ownerId: string;
  includeUndelegated: boolean;
  timezone?: string;
  now?: number;
}): ProactiveStatusView {
  const now = params.now ?? Date.now();
  const db = getSqliteDatabase();

  // 1) Active Tracked matters (strictly audience-scoped)
  const trackedMatters: StatusViewMatterItem[] = listRecurringTasks(params.ownerId, {
    includeUndelegated: params.includeUndelegated,
    status: 'active',
    limit: 15,
  }).map((matter) => ({
    taskId: matter.taskId,
    title: matter.title,
    delegated: matter.delegated,
    attentionStatus: matter.attentionStatus,
    latestSummary: matter.summary.slice(0, 240),
    ...(matter.nextTriggerAtMs != null ? { nextTriggerAtMs: matter.nextTriggerAtMs } : {}),
  }));

  // 2) Upcoming 48h calendar events
  let upcomingCalendar: StatusViewCalendarItem[] = [];
  try {
    const rows = db.prepare(`
      SELECT title, start_at_ms, end_at_ms
      FROM calendar_events
      WHERE status <> 'cancelled'
        AND end_at_ms >= ?
        AND start_at_ms <= ?
      ORDER BY start_at_ms ASC
      LIMIT 12
    `).all(now - 3_600_000, now + STATUS_VIEW_CALENDAR_WINDOW_MS) as Array<{
      title: string;
      start_at_ms: number;
      end_at_ms: number;
    }>;
    upcomingCalendar = rows.map((row) => ({
      title: row.title,
      startAtMs: row.start_at_ms,
      endAtMs: row.end_at_ms,
      startLocal: formatLocalPromptTime(row.start_at_ms, params.timezone),
    }));
  } catch {
    upcomingCalendar = [];
  }

  // 3) Dated / active plan memories from unified memory_entries (tail-bounded to preserve newest dates)
  let recentPlansExcerpt = '';
  try {
    const rows = db.prepare(`
      SELECT entry_date, section_title, clean_text
      FROM memory_entries
      WHERE (checked IS NULL OR checked = 0)
        AND (entry_date IS NOT NULL OR pinned = 1)
      ORDER BY CASE WHEN entry_date IS NOT NULL THEN 0 ELSE 1 END ASC,
               COALESCE(entry_date, '') DESC,
               updated_at DESC
      LIMIT 20
    `).all() as Array<{ entry_date: string | null; section_title: string; clean_text: string }>;

    const lines: string[] = [];
    let totalChars = 0;
    for (const row of rows) {
      const prefix = row.entry_date ? `[${row.entry_date}] ` : '';
      const line = `${prefix}${row.clean_text.trim().slice(0, 280)}`;
      if (!line.trim()) continue;
      if (totalChars + line.length + 1 > STATUS_VIEW_MAX_PLANS_CHARS) break;
      lines.push(line);
      totalChars += line.length + 1;
    }
    recentPlansExcerpt = lines.join('\n');
  } catch {
    recentPlansExcerpt = '';
  }

  // 4) Active Focus Rules
  const activeFocusRules = summarizeFocusRulesForPrompt(params.ownerId).slice(0, 8);

  return {
    generatedAt: now,
    localTime: formatLocalPromptTime(now, params.timezone),
    trackedMatters,
    upcomingCalendar,
    recentPlansExcerpt,
    activeFocusRules,
  };
}

/**
 * Formats a compact, bounded Markdown overlay for Main Chat or Proactive prompts.
 * Returns empty string when there are no active items/events/plans/rules (zero token overhead).
 */
export function formatStatusViewForPrompt(view: ProactiveStatusView): string {
  const sections: string[] = [];

  if (view.trackedMatters.length > 0) {
    const rows = view.trackedMatters.map(item => {
      const attention = item.attentionStatus === 'needs_user' ? ' [needs_user]' : '';
      const scope = item.delegated ? '' : ' [found_by_system]';
      return `- ${item.title}${attention}${scope}: ${item.latestSummary}`;
    });
    sections.push(`### Active Tracked Matters\n${rows.join('\n')}`);
  }

  if (view.upcomingCalendar.length > 0) {
    const rows = view.upcomingCalendar.map(ev => `- ${ev.startLocal}: ${ev.title}`);
    sections.push(`### Upcoming Calendar (48h)\n${rows.join('\n')}`);
  }

  if (view.recentPlansExcerpt.trim()) {
    sections.push(`### Recent Dated Plans\n${view.recentPlansExcerpt.trim()}`);
  }

  if (view.activeFocusRules.length > 0) {
    sections.push(`### Active Focus Rules\n${view.activeFocusRules.map(r => `- ${r}`).join('\n')}`);
  }

  if (sections.length === 0) return '';
  return `## Live Status View (${view.localTime})\n${sections.join('\n\n')}`.slice(0, 6_000);
}
