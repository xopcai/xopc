import { getMemoryFileStore } from '../../memory-store/index.js';
import { listAutonomyPromotions } from '../../proactive-hub/index.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { getUserProfileSnapshot } from '../../user-model/profile.js';
import { createLogger } from '../../utils/logger.js';
import type {
  PersonalizedAutomationIdeaEntry,
  PersonalizedAutomationIdeasRecord,
} from './types.js';

const log = createLogger('AutomationIdeas:Personalizer');

const PERSONALIZED_IDEAS_TTL_MS = 7 * 24 * 60 * 60_000;
const personalizedIdeasStore = new DurableState<PersonalizedAutomationIdeasRecord>('automations.personalized-ideas');

export interface ProjectSummaryForIdeas {
  id: string;
  name: string;
  description?: string;
  updatedAt?: number;
}

export interface SynthesizePersonalizedIdeasInput {
  ownerId: string;
  mode: 'heuristic' | 'dreaming';
  now?: number;
  projects?: readonly ProjectSummaryForIdeas[];
  overdueTaskCount?: number;
  recentNoteTitles?: readonly string[];
  role?: string;
}

function safeListPendingPromotions(ownerId: string) {
  try {
    return listAutonomyPromotions(ownerId, { status: 'pending' });
  } catch {
    return [];
  }
}

function safeCollectRecentNoteTitles(): string[] {
  try {
    const docs = getMemoryFileStore().listDocs({ includeArchive: false });
    return [...docs]
      .filter((doc) => doc.kind !== 'profile' && doc.title.trim().length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 6)
      .map((doc) => doc.title.trim());
  } catch {
    // Memory store may not be initialized in lightweight test environments.
  }
  return [];
}

function safeCountOverdueTasks(now: number): number {
  try {
    const tasks = new TaskRepository().list({ limit: 100 });
    return tasks.filter((task) => {
      if (task.status === 'completed' || task.status === 'cancelled') return false;
      const dueAt = (task as { dueAt?: number; deadlineAt?: number }).dueAt
        ?? (task as { deadlineAt?: number }).deadlineAt;
      return typeof dueAt === 'number' && dueAt > 0 && dueAt < now;
    }).length;
  } catch {
    return 0;
  }
}

function safeReadUserRole(): string | undefined {
  try {
    return getUserProfileSnapshot().role?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function slugifyId(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'item';
}

/**
 * Distills personalized automation ideas from local owner signals (autonomy promotions,
 * active projects, overdue task pressure, user role, and memory themes) and persists
 * them to SQLite so UI reads are instant and never block on LLM latency.
 */
export function synthesizePersonalizedAutomationIdeas(
  input: SynthesizePersonalizedIdeasInput,
): PersonalizedAutomationIdeasRecord {
  const now = input.now ?? Date.now();
  const expiresAt = now + PERSONALIZED_IDEAS_TTL_MS;
  const items: PersonalizedAutomationIdeaEntry[] = [];
  const seenIntents = new Set<string>();

  const pushUnique = (entry: PersonalizedAutomationIdeaEntry) => {
    if (seenIntents.has(entry.intentKey)) return;
    seenIntents.add(entry.intentKey);
    items.push(entry);
  };

  // 1. Graduated autonomy promotions (highest precision: user repeatedly approved this pattern)
  for (const promotion of safeListPendingPromotions(input.ownerId).slice(0, 2)) {
    const title = promotion.title.trim();
    if (!title) continue;
    const intentKey = `promotion:${slugifyId(promotion.patternKey || title)}`;
    pushUnique({
      id: `promotion:${promotion.id}`,
      intentKey,
      source: 'autonomy_promotion',
      category: promotion.projectId ? 'project' : 'daily',
      icon: 'sparkles',
      scope: promotion.projectId ? 'project' : 'workspace',
      ...(promotion.projectId ? { projectId: promotion.projectId } : {}),
      titleZh: `自动处理：${title}`,
      titleEn: `Automate: ${title}`,
      summaryZh: `你已多次采纳同类建议，可转为定期自动检查并提前准备方案。`,
      summaryEn: 'You repeatedly approved this workflow—turn it into a recurring automated check.',
      cadenceLabelZh: '工作日 09:00',
      cadenceLabelEn: 'Weekdays 09:00',
      reasonZh: `基于你最近 ${promotion.consecutiveApprovals} 次采纳同类建议`,
      reasonEn: `Based on ${promotion.consecutiveApprovals} recent approvals of similar actions`,
      promptZh: `帮我把「${title}」设成一个定期自动化任务，每次按之前确认的标准只读检查并整理建议。`,
      promptEn: `Turn "${title}" into a recurring automation that runs a read-only check and summarizes recommended next steps.`,
      activationMode: 'quick_create',
      draftZh: {
        name: title.slice(0, 80),
        description: `由高频采纳模式升级的定期自动检查。`,
        cron: '0 9 * * 1-5',
        cadenceLabel: '工作日 09:00',
        instruction: `每个工作日 09:00 围绕「${title}」做一次只读检查，汇总最新变化与建议动作。`,
      },
      draftEn: {
        name: title.slice(0, 80),
        description: 'Recurring check promoted from your repeatedly approved pattern.',
        cron: '0 9 * * 1-5',
        cadenceLabel: 'Weekdays 09:00',
        instruction: `Every weekday at 09:00, run a read-only check for "${title}" and summarize new changes and recommended actions.`,
      },
      scoreBoost: 30,
      createdAt: now,
      expiresAt,
    });
  }

  // 2. Active project-specific cadence idea
  const topProject = [...(input.projects ?? [])]
    .filter((project) => project.id.trim() && project.name.trim())
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];

  if (topProject) {
    const cleanName = topProject.name.trim();
    pushUnique({
      id: `personalized:project-pulse:${slugifyId(topProject.id)}`,
      intentKey: `project_pulse:${topProject.id}`,
      source: 'personalized',
      category: 'project',
      icon: 'folder',
      scope: 'workspace',
      projectId: topProject.id,
      projectName: cleanName,
      titleZh: `每周复盘「${cleanName}」进展与风险`,
      titleEn: `Weekly review for "${cleanName}"`,
      summaryZh: `聚焦当前活跃项目，每周五汇总任务推进、延期风险与下周优先级。`,
      summaryEn: `Focused Friday recap for ${cleanName}: progress, blockers, and next week’s priorities.`,
      cadenceLabelZh: '每周五 17:00',
      cadenceLabelEn: 'Fridays 17:00',
      reasonZh: `基于你的活跃项目「${cleanName}」`,
      reasonEn: `Tailored to your active project "${cleanName}"`,
      promptZh: `每周五下午 5 点，汇总项目「${cleanName}」本周进展、阻塞风险和下周优先事项。`,
      promptEn: `Every Friday at 5:00 PM, summarize progress, blockers, and next-week priorities for project "${cleanName}".`,
      activationMode: 'quick_create',
      draftZh: {
        name: `${cleanName} · 每周项目复盘`,
        description: `自动梳理项目「${cleanName}」的周度进展、风险与下周重点。`,
        cron: '0 17 * * 5',
        cadenceLabel: '每周五 17:00',
        instruction: `每周五 17:00 只读梳理项目「${cleanName}」本周完成的任务、新增问题和未解决阻塞，输出精简周报并建议下周 3 个重点。`,
      },
      draftEn: {
        name: `${cleanName} · Weekly review`,
        description: `Weekly recap of progress, risks, and next steps for ${cleanName}.`,
        cron: '0 17 * * 5',
        cadenceLabel: 'Fridays 17:00',
        instruction: `Every Friday at 17:00, review completed tasks, open issues, and blockers for project "${cleanName}" in read-only mode, and propose next week’s top 3 priorities.`,
      },
      scoreBoost: 24,
      createdAt: now,
      expiresAt,
    });
  }

  // 3. Overdue task pressure -> targeted triage idea
  const overdueCount = input.overdueTaskCount ?? safeCountOverdueTasks(now);
  if (overdueCount >= 2) {
    pushUnique({
      id: 'personalized:overdue-recovery',
      intentKey: 'overdue_triage',
      source: 'personalized',
      category: 'daily',
      icon: 'shield',
      scope: 'workspace',
      titleZh: `清理当前 ${overdueCount} 项逾期与搁置任务`,
      titleEn: `Triage ${overdueCount} overdue tasks weekly`,
      summaryZh: '定期盘点超期未完成项，自动区分立刻推进、重新排期或果断关闭。',
      summaryEn: 'Review overdue work every Wednesday and decide what to finish, reschedule, or drop.',
      cadenceLabelZh: '每周三 10:00',
      cadenceLabelEn: 'Wednesdays 10:00',
      reasonZh: `检测到当前有 ${overdueCount} 项逾期任务待梳理`,
      reasonEn: `Detected ${overdueCount} overdue tasks needing triage`,
      promptZh: '每周三上午 10 点帮我梳理逾期和长期未动任务，给出推进、顺延或取消建议。',
      promptEn: 'Every Wednesday at 10:00 AM, triage my overdue and stale tasks with clear finish, reschedule, or close recommendations.',
      activationMode: 'quick_create',
      draftZh: {
        name: '逾期与搁置任务每周清理',
        description: '每周三盘点逾期任务并给出处理建议。',
        cron: '0 10 * * 3',
        cadenceLabel: '每周三 10:00',
        instruction: '每周三上午 10:00 只读检查所有逾期和长期未更新的任务，按紧迫程度分级，并逐条给出“今日推进 / 顺延排期 / 建议关闭”的处理建议。',
      },
      draftEn: {
        name: 'Weekly overdue task triage',
        description: 'Wednesday review of overdue and stale tasks.',
        cron: '0 10 * * 3',
        cadenceLabel: 'Wednesdays 10:00',
        instruction: 'Every Wednesday at 10:00, review all overdue and stalled tasks in read-only mode, rank them by urgency, and advise whether to act now, reschedule, or close each one.',
      },
      scoreBoost: 22,
      createdAt: now,
      expiresAt,
    });
  }

  // 4. Memory / notes theme distillation
  const recentNotes = (input.recentNoteTitles ?? safeCollectRecentNoteTitles()).slice(0, 3);
  if (recentNotes.length >= 2) {
    const sampleTopic = recentNotes[0]!.slice(0, 28);
    pushUnique({
      id: 'personalized:memory-theme-digest',
      intentKey: 'notes_roundup',
      source: 'personalized',
      category: 'learning',
      icon: 'sparkles',
      scope: 'workspace',
      titleZh: '每周提炼笔记与记忆线索',
      titleEn: 'Weekly notes & memory synthesis',
      summaryZh: `围绕「${sampleTopic}」等近期记录，每周自动整理出值得深挖或行动的线索。`,
      summaryEn: `Synthesize recent notes like "${sampleTopic}" into themes and next actions every Monday.`,
      cadenceLabelZh: '每周一 10:00',
      cadenceLabelEn: 'Mondays 10:00',
      reasonZh: input.mode === 'dreaming' ? '由记忆整理周期为你提炼' : '基于你最近频繁记录的笔记主题',
      reasonEn: input.mode === 'dreaming' ? 'Distilled during your memory consolidation cycle' : 'Based on themes in your recent notes',
      promptZh: '每周一上午 10 点，把过去一周新增的笔记和记忆线索按主题整理，挑出 3 条值得继续推进的想法。',
      promptEn: 'Every Monday at 10:00 AM, cluster my recent notes and memory entries by theme and highlight 3 ideas worth pursuing.',
      activationMode: 'quick_create',
      draftZh: {
        name: '每周笔记与记忆线索提炼',
        description: '每周一整理近 7 天新增笔记与关键记忆线索。',
        cron: '0 10 * * 1',
        cadenceLabel: '每周一 10:00',
        instruction: '每周一上午 10:00 只读回顾过去 7 天的笔记与记忆要点，按主题聚合并提炼 3 条最值得继续研究或转为任务的行动建议。',
      },
      draftEn: {
        name: 'Weekly notes & memory synthesis',
        description: 'Monday synthesis of the past 7 days of notes and memory themes.',
        cron: '0 10 * * 1',
        cadenceLabel: 'Mondays 10:00',
        instruction: 'Every Monday at 10:00, review notes and memory highlights from the past 7 days in read-only mode, group them by theme, and surface 3 actionable next steps.',
      },
      scoreBoost: 18,
      createdAt: now,
      expiresAt,
    });
  }

  // 5. Role-aware personalized cadence (from user profile)
  const role = (input.role ?? safeReadUserRole())?.toLowerCase() ?? '';
  if (role && /(engineer|dev|architect|tech|研发|开发|架构|程序)/.test(role)) {
    pushUnique({
      id: 'personalized:role-engineering-digest',
      intentKey: 'engineering_release_check',
      source: 'personalized',
      category: 'project',
      icon: 'code',
      scope: 'workspace',
      titleZh: '每周技术债与发版前检查',
      titleEn: 'Weekly tech-debt & release readiness check',
      summaryZh: '结合你的研发角色，每周四梳理待处理 bug、阻塞项和发版风险。',
      summaryEn: 'Tailored to your engineering role: Thursday check of open bugs, blockers, and release risks.',
      cadenceLabelZh: '每周四 16:00',
      cadenceLabelEn: 'Thursdays 16:00',
      reasonZh: '结合你的用户画像（研发角色）推荐',
      reasonEn: 'Recommended for your engineering profile',
      promptZh: '每周四下午 4 点，帮我梳理当前项目中的关键问题、阻塞任务与发版前注意事项。',
      promptEn: 'Every Thursday at 4:00 PM, review open bugs, blockers, and release-readiness checks across my active projects.',
      activationMode: 'quick_create',
      draftZh: {
        name: '每周技术债与发版前检查',
        description: '每周四梳理关键缺陷、阻塞任务与发版风险。',
        cron: '0 16 * * 4',
        cadenceLabel: '每周四 16:00',
        instruction: '每周四 16:00 只读检查当前活跃项目中的高优缺陷、阻塞项和待验证任务，整理成一份简明发版前检查清单。',
      },
      draftEn: {
        name: 'Weekly tech-debt & release check',
        description: 'Thursday checklist of high-priority bugs, blockers, and release risks.',
        cron: '0 16 * * 4',
        cadenceLabel: 'Thursdays 16:00',
        instruction: 'Every Thursday at 16:00, review high-priority bugs, blockers, and unverified tasks across active projects in read-only mode and produce a concise release-readiness checklist.',
      },
      scoreBoost: 15,
      createdAt: now,
      expiresAt,
    });
  }

  const record: PersonalizedAutomationIdeasRecord = {
    ownerId: input.ownerId,
    generatedAt: now,
    mode: input.mode,
    items: items.slice(0, 5),
  };

  try {
    personalizedIdeasStore.set(input.ownerId, record);
  } catch (err) {
    log.debug({ err, ownerId: input.ownerId }, 'Could not persist personalized automation ideas to SQLite');
  }
  return record;
}

export function getPersistedPersonalizedAutomationIdeas(
  ownerId: string,
  now = Date.now(),
): PersonalizedAutomationIdeasRecord | undefined {
  try {
    const record = personalizedIdeasStore.get(ownerId);
    if (!record) return undefined;
    const activeItems = record.items.filter((item) => !item.expiresAt || item.expiresAt > now);
    if (activeItems.length === 0) return undefined;
    return { ...record, items: activeItems };
  } catch {
    return undefined;
  }
}
