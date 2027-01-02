import type { MobileChatStarterCard } from '@xopcai/gateway-contract';

import { getMemoryFileStore } from '../../memory-store/index.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { getUserProfileSnapshot } from '../../user-model/profile.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('ChatStarters:Personalizer');

const PERSONALIZED_STARTERS_TTL_MS = 7 * 24 * 60 * 60_000;
const personalizedStartersStore = new DurableState<PersonalizedChatStartersRecord>('chat.personalized-starters');

export interface ProjectSummaryForStarters {
  id: string;
  name: string;
  description?: string;
  status?: string;
  updatedAt?: number;
}

export interface PersonalizedChatStarterEntry {
  id: string;
  intentKey: string;
  iconKind: MobileChatStarterCard['iconKind'];
  projectId?: string;
  projectName?: string;
  titleZh: string;
  titleEn: string;
  teaserZh: string;
  teaserEn: string;
  summaryZh: string;
  summaryEn: string;
  ctaLabelZh: string;
  ctaLabelEn: string;
  prefillPromptZh: string;
  prefillPromptEn: string;
  sourceLabelZh: string;
  sourceLabelEn: string;
  score: number;
  createdAt: number;
  expiresAt: number;
}

export interface PersonalizedChatStartersRecord {
  ownerId: string;
  generatedAt: number;
  mode: 'heuristic' | 'dreaming';
  items: PersonalizedChatStarterEntry[];
}

export interface SynthesizePersonalizedChatStartersInput {
  ownerId: string;
  mode: 'heuristic' | 'dreaming';
  now?: number;
  projects?: readonly ProjectSummaryForStarters[];
  overdueTaskCount?: number;
  recentNoteTitles?: readonly string[];
  role?: string;
}

function slugifyId(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'item';
}

function safeCollectRecentMemoryTitles(): string[] {
  try {
    const docs = getMemoryFileStore().listDocs({ includeArchive: false });
    return [...docs]
      .filter((doc) => doc.kind !== 'profile' && doc.title.trim().length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 5)
      .map((doc) => doc.title.trim());
  } catch {
    return [];
  }
}

function safeCountOverdueTasks(now: number): number {
  try {
    const tasks = new TaskRepository().list({ limit: 100 });
    return tasks.filter((task) => {
      if (task.status === 'completed' || task.status === 'cancelled') return false;
      const dueAt = (task as { dueAt?: number }).dueAt;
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

/**
 * Distills personalized Ada conversation starters from local workspace signals
 * (active projects, overdue tasks, recent memory themes, and user role) and persists
 * them to SQLite so /api/chat/starters stays millisecond-fast.
 */
export function synthesizePersonalizedChatStarters(
  input: SynthesizePersonalizedChatStartersInput,
): PersonalizedChatStartersRecord {
  const now = input.now ?? Date.now();
  const expiresAt = now + PERSONALIZED_STARTERS_TTL_MS;
  const items: PersonalizedChatStarterEntry[] = [];
  const seenIntents = new Set<string>();

  const pushUnique = (entry: PersonalizedChatStarterEntry) => {
    if (seenIntents.has(entry.intentKey)) return;
    seenIntents.add(entry.intentKey);
    items.push(entry);
  };

  const activeProjects = [...(input.projects ?? [])]
    .filter((p) => p.id.trim() && p.name.trim() && p.status !== 'archived' && p.status !== 'completed')
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

  const topProject = activeProjects[0];
  if (topProject) {
    const cleanName = topProject.name.trim();
    pushUnique({
      id: `personalized:project-next:${slugifyId(topProject.id)}`,
      intentKey: `project_next:${topProject.id}`,
      iconKind: 'project',
      projectId: topProject.id,
      projectName: cleanName,
      titleZh: `梳理「${cleanName}」下一步推进重点`,
      titleEn: `Plan next steps for "${cleanName}"`,
      teaserZh: `结合项目最新进度与待办，快速定位最该先做的事`,
      teaserEn: `Review latest progress and tasks to pick the highest-impact move`,
      summaryZh: `围绕当前活跃项目「${cleanName}」只读检查近期任务、阻塞与笔记，输出 3 条可立即执行的下一步建议。`,
      summaryEn: `Inspect open tasks, blockers, and recent notes for "${cleanName}" in read-only mode and propose 3 immediate next steps.`,
      ctaLabelZh: '梳理项目重点',
      ctaLabelEn: 'Review project',
      prefillPromptZh: `帮我只读梳理项目「${cleanName}」当前的任务进展、潜在风险和近期记录，列出接下来最值得推进的 3 件事。`,
      prefillPromptEn: `Review current tasks, risks, and recent notes for project "${cleanName}" in read-only mode, and recommend the top 3 next steps.`,
      sourceLabelZh: input.mode === 'dreaming' ? '记忆整理为你定制' : `活跃项目 · ${cleanName}`,
      sourceLabelEn: input.mode === 'dreaming' ? 'Distilled from your memory' : `Active project · ${cleanName}`,
      score: 96,
      createdAt: now,
      expiresAt,
    });
  }

  const overdueCount = input.overdueTaskCount ?? safeCountOverdueTasks(now);
  if (overdueCount >= 2) {
    pushUnique({
      id: 'personalized:overdue-triage',
      intentKey: 'overdue_triage',
      iconKind: 'risk',
      titleZh: `重排当前 ${overdueCount} 项逾期任务的优先级`,
      titleEn: `Reprioritize ${overdueCount} overdue tasks`,
      teaserZh: '区分立刻完成、重新排期或果断搁置',
      teaserEn: 'Decide what to finish now, reschedule, or drop',
      summaryZh: `当前检测到 ${overdueCount} 项逾期未完成任务。我可以先做只读盘点，帮你按影响度分级并给出精简处理方案。`,
      summaryEn: `Detected ${overdueCount} overdue tasks. I can triage them by impact in read-only mode and propose a crisp cleanup plan.`,
      ctaLabelZh: '梳理逾期项',
      ctaLabelEn: 'Triage overdue',
      prefillPromptZh: '只读盘点我当前的逾期和搁置任务，按影响程度排序，逐条给出“立刻推进 / 顺延排期 / 建议关闭”的建议。',
      prefillPromptEn: 'Inspect my overdue and stalled tasks in read-only mode, rank them by impact, and recommend whether to finish, reschedule, or close each item.',
      sourceLabelZh: `待清理逾期任务 (${overdueCount})`,
      sourceLabelEn: `Overdue tasks (${overdueCount})`,
      score: 93,
      createdAt: now,
      expiresAt,
    });
  }

  const recentMemoryTitles = (input.recentNoteTitles && input.recentNoteTitles.length > 0
    ? [...input.recentNoteTitles]
    : safeCollectRecentMemoryTitles()).slice(0, 3);
  if (recentMemoryTitles.length >= 2) {
    const sample = recentMemoryTitles[0]!.slice(0, 26);
    pushUnique({
      id: 'personalized:memory-synthesis',
      intentKey: 'memory_synthesis',
      iconKind: 'research',
      titleZh: `围绕「${sample}」串联近期笔记与想法`,
      titleEn: `Connect recent notes around "${sample}"`,
      teaserZh: '把分散记录沉淀为清晰结论与下一步',
      teaserEn: 'Synthesize recent captures into conclusions and actions',
      summaryZh: `结合「${sample}」等近期笔记和记忆线索，帮你提炼共识、发现待验证问题并形成可复用摘要。`,
      summaryEn: `Bring together recent notes like "${sample}" to extract insights, open questions, and reusable takeaways.`,
      ctaLabelZh: '串联近期线索',
      ctaLabelEn: 'Synthesize notes',
      prefillPromptZh: `帮我只读回顾「${sample}」以及近期相关笔记与记忆要点，提炼核心结论、未解问题和值得继续跟进的 2-3 个方向。`,
      prefillPromptEn: `Review "${sample}" and related recent notes in read-only mode, then summarize core takeaways, open questions, and 2-3 directions worth pursuing.`,
      sourceLabelZh: input.mode === 'dreaming' ? '由记忆整理周期提炼' : '基于近期笔记主题',
      sourceLabelEn: input.mode === 'dreaming' ? 'From memory consolidation' : 'From recent notes',
      score: 89,
      createdAt: now,
      expiresAt,
    });
  }

  const role = (input.role ?? safeReadUserRole())?.toLowerCase() ?? '';
  if (role && /(engineer|dev|architect|tech|研发|开发|架构|程序)/.test(role)) {
    pushUnique({
      id: 'personalized:role-architecture-review',
      intentKey: 'role_architecture_review',
      iconKind: 'code_change',
      titleZh: '做一次技术方案评审与风险排查',
      titleEn: 'Run a quick architecture & risk review',
      teaserZh: '贴出设计思路或代码片段，快速找出边界隐患',
      teaserEn: 'Stress-test a design or diff for edge cases and tradeoffs',
      summaryZh: '结合你的研发角色，快速评估技术选型、并发/边界条件和最小验证路径，少走弯路。',
      summaryEn: 'Tailored to your engineering workflow: evaluate architecture tradeoffs, edge cases, and minimal verification steps.',
      ctaLabelZh: '开始方案评审',
      ctaLabelEn: 'Review design',
      prefillPromptZh: '帮我做一次技术方案或代码设计的深度评审：先听我描述目标和现状，再重点指出边界风险、可简化点与最小验证方案。',
      prefillPromptEn: 'Help me review a technical design or change: ask for the goal and context first, then surface edge-case risks, simplifications, and minimal verification steps.',
      sourceLabelZh: '匹配你的研发画像',
      sourceLabelEn: 'Tailored to your engineering role',
      score: 85,
      createdAt: now,
      expiresAt,
    });
  }

  const record: PersonalizedChatStartersRecord = {
    ownerId: input.ownerId,
    generatedAt: now,
    mode: input.mode,
    items: items.slice(0, 4),
  };

  try {
    personalizedStartersStore.set(input.ownerId, record);
  } catch (err) {
    log.debug({ err, ownerId: input.ownerId }, 'Could not persist personalized chat starters');
  }
  return record;
}

export function getPersistedPersonalizedChatStarters(
  ownerId: string,
  now = Date.now(),
): PersonalizedChatStartersRecord | undefined {
  try {
    const record = personalizedStartersStore.get(ownerId);
    if (!record) return undefined;
    const active = record.items.filter((item) => item.expiresAt > now);
    if (active.length === 0) return undefined;
    return { ...record, items: active };
  } catch {
    return undefined;
  }
}
