import * as Dialog from '@radix-ui/react-dialog';
import {
  Bell,
  BookOpen,
  Calendar,
  CalendarClock,
  Clock,
  Code2,
  Compass,
  Folder,
  Link2,
  ListChecks,
  Loader2,
  Mail,
  MessageSquare,
  Radar,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
  Zap,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  assistantAutomationCreatePrompt,
  navigateToAssistantCreation,
} from '@/features/chat/composer/assistant-chat-handoff';
import { cn } from '@/lib/cn';

import {
  automationApi,
  type Automation,
  type AutomationIdea,
  type AutomationIdeaCategory,
  type AutomationIdeasResponse,
} from './automation-api';

const ideas = [
  ['☀️', '晨间简报', '每天开始工作前，整理今天值得关注的任务与进展。', 'Morning briefing', 'Start each day with your tasks and project updates.', '每天早上帮我整理当天到期、逾期的任务和项目进展，给出今天的重点。', 'Each morning, summarize my due and overdue tasks and project progress, and suggest priorities.'],
  ['📝', '每周工作回顾', '回顾一周的成果和问题，为下周留出清晰的方向。', 'Weekly review', 'Review the week and find a clear direction for the next.', '每周五帮我回顾本周完成的任务和项目进展，整理未解决的问题，建议下周的重点。', 'Every Friday, review completed tasks and project progress, unresolved issues, and priorities for next week.'],
  ['🌱', '项目进展跟进', '定期看看项目进度，找出需要你关注的事情。', 'Project check-in', 'Keep an eye on project progress and what needs attention.', '定期帮我检查项目进度，整理延期、阻塞和需要我决策的事项。先和我确认关注哪个项目以及运行时间。', 'Regularly review a project for delays, blockers, and decisions I need to make. Ask which project and when to run.'],
  ['🔔', '重要事项提醒', '把容易忘记的事情交给提醒，安心专注眼前。', 'A timely reminder', 'Make room to focus by setting a reminder for later.', '我想安排一个重要事项提醒。请先问我需要提醒什么、什么时候提醒，以及是否重复。', 'Help me schedule a reminder. Ask what to remember, when, and whether it should repeat.'],
  ['📚', '笔记整理', '回看新收集的想法，整理出值得继续推进的线索。', 'Notes roundup', 'Revisit recent ideas and surface useful next steps.', '每周帮我回顾最近新增的笔记，按主题整理，找出值得继续推进的想法。请先确认时间和范围。', 'Each week, group my recent notes by topic and suggest ideas worth pursuing. Confirm the schedule and scope.'],
  ['🧭', '明日工作计划', '下班前梳理未完成的事，安排明天最重要的三件事。', 'Plan tomorrow', 'Wrap up loose ends and choose tomorrow’s top three priorities.', '每个工作日下班前，帮我梳理未完成的任务，建议明天最重要的三件事。请先确认具体时间。', 'Before the end of each workday, review unfinished tasks and suggest tomorrow’s top three priorities. Confirm the time.'],
  ['🗓️', '月度复盘', '拉远一点看进展，发现反复出现的问题和新的机会。', 'Monthly reflection', 'Step back to spot progress, recurring problems, and opportunities.', '每月月底帮我回顾项目和任务的进展，总结成果、反复出现的问题和下个月的重点。请确认运行时间。', 'At the end of each month, review project and task progress, achievements, recurring problems, and priorities. Confirm the schedule.'],
  ['🎯', '逾期任务检查', '定期发现被搁置的事项，让重要的事重新向前。', 'Overdue task check', 'Find neglected tasks and get important work moving again.', '定期帮我检查逾期任务，按紧迫程度整理，并建议下一步。请先确认运行频率和时间。', 'Regularly review overdue tasks, prioritize them by urgency, and suggest next steps. Confirm the frequency and time.'],
] as const;

export function pickAutomationIdeas(random = Math.random) {
  const shuffled = [...ideas];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.max(0, Math.floor(random() * (i + 1))));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, 6);
}

export function selectIdeaBatch(
  response: AutomationIdeasResponse | undefined,
  batchIndex: number,
  pageSize = 6,
): AutomationIdea[] {
  if (!response) return [];
  const actionable = response.catalog.filter((item) => item.activationMode !== 'connect_capability');
  const pool = actionable.length > 0 ? actionable : response.catalog;
  if (batchIndex === 0 && response.featured.length > 0) {
    const seen = new Set(response.featured.map((item) => item.id));
    const extras = pool.filter((item) => !seen.has(item.id));
    return [...response.featured, ...extras].slice(0, pageSize);
  }
  if (pool.length <= pageSize) return pool;
  const start = (batchIndex * pageSize) % pool.length;
  const rotated: AutomationIdea[] = [];
  for (let i = 0; i < Math.min(pageSize, pool.length); i++) {
    const item = pool[(start + i) % pool.length];
    if (item) rotated.push(item);
  }
  return rotated;
}

function renderIdeaIcon(icon: AutomationIdea['icon'], className = 'size-5 shrink-0 text-accent') {
  switch (icon) {
    case 'sun': return <Sun className={className} aria-hidden />;
    case 'clock': return <Clock className={className} aria-hidden />;
    case 'list': return <ListChecks className={className} aria-hidden />;
    case 'book': return <BookOpen className={className} aria-hidden />;
    case 'folder': return <Folder className={className} aria-hidden />;
    case 'bell': return <Bell className={className} aria-hidden />;
    case 'radar': return <Radar className={className} aria-hidden />;
    case 'shield': return <ShieldCheck className={className} aria-hidden />;
    case 'calendar': return <Calendar className={className} aria-hidden />;
    case 'mail': return <Mail className={className} aria-hidden />;
    case 'code': return <Code2 className={className} aria-hidden />;
    default: return <Sparkles className={className} aria-hidden />;
  }
}

function fallbackIdeas(language: 'zh' | 'en'): AutomationIdea[] {
  const zh = language === 'zh';
  return ideas.slice(0, 6).map((item, idx) => ({
    id: `fallback:${idx}`,
    intentKey: `fallback_${idx}`,
    source: 'builtin',
    category: idx === 2 ? 'project' : idx === 1 || idx === 6 ? 'review' : idx === 4 ? 'learning' : 'daily',
    icon: idx === 0 ? 'sun' : idx === 1 ? 'list' : idx === 2 ? 'folder' : idx === 3 ? 'bell' : idx === 4 ? 'book' : 'clock',
    title: zh ? item[1] : item[3],
    summary: zh ? item[2] : item[4],
    cadenceLabel: zh ? '按需设定' : 'Flexible schedule',
    prompt: zh ? item[5] : item[6],
    activationMode: 'chat_setup',
    requiredCapabilities: [],
    graduated: false,
    score: 50 - idx,
  }));
}

export function AutomationDiscovery({
  language,
  projectId,
  projectName,
  onActivated,
}: {
  language: 'zh' | 'en';
  projectId?: string;
  projectName?: string;
  onActivated?: (automation: Automation) => void;
}) {
  const navigate = useNavigate();
  const zh = language === 'zh';

  const [batchIndex, setBatchIndex] = useState(0);
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [storeOpen, setStoreOpen] = useState(false);
  const [storeCategory, setStoreCategory] = useState<'all' | AutomationIdeaCategory>('all');
  const [storeSearch, setStoreSearch] = useState('');
  const [refreshingStore, setRefreshingStore] = useState(false);

  const [quickIdea, setQuickIdea] = useState<AutomationIdea | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftCron, setDraftCron] = useState('');
  const [draftInstruction, setDraftInstruction] = useState('');
  const [activating, setActivating] = useState(false);
  const [activateError, setActivateError] = useState<string | null>(null);

  const ideasSwr = useSWR(
    ['automation-ideas', language, projectId ?? ''],
    () => automationApi.ideas({ locale: language, projectId, limit: 6 }),
    { revalidateOnFocus: false },
  );

  const visibleSuggestions = useMemo(() => {
    const hidden = new Set(hiddenIds);
    const list = ideasSwr.data
      ? selectIdeaBatch(ideasSwr.data, batchIndex, 6)
      : fallbackIdeas(language);
    return list.filter((idea) => !hidden.has(idea.id));
  }, [ideasSwr.data, batchIndex, hiddenIds, language]);

  const storeItems = useMemo(() => {
    const hidden = new Set(hiddenIds);
    const source = ideasSwr.data?.catalog ?? fallbackIdeas(language);
    const q = storeSearch.trim().toLowerCase();
    return source.filter((item) => {
      if (hidden.has(item.id)) return false;
      if (storeCategory !== 'all' && item.category !== storeCategory) return false;
      if (!q) return true;
      return `${item.title} ${item.summary} ${item.cadenceLabel} ${item.reason ?? ''}`.toLowerCase().includes(q);
    });
  }, [ideasSwr.data, hiddenIds, language, storeCategory, storeSearch]);

  const openChat = (prompt?: string, scopedProjectId?: string, scopedProjectName?: string) => {
    const hasIdeaPrompt = Boolean(prompt?.trim());
    navigateToAssistantCreation(navigate, {
      text: assistantAutomationCreatePrompt({
        prompt,
        projectId: scopedProjectId ?? projectId,
        projectName: scopedProjectName ?? projectName,
        zh,
      }),
      autoSend: hasIdeaPrompt,
    });
  };

  const handleSelectIdea = (idea: AutomationIdea) => {
    if (idea.activationMode === 'connect_capability') {
      const missing = idea.requiredCapabilities.find((cap) => !cap.connected && cap.setupHref);
      if (missing?.setupHref) {
        setStoreOpen(false);
        navigate(missing.setupHref);
        return;
      }
      openChat(idea.prompt, idea.projectId, idea.projectName);
      return;
    }
    if (idea.activationMode === 'quick_create' && idea.draft) {
      setQuickIdea(idea);
      setDraftName(idea.draft.name);
      setDraftCron(idea.draft.cron);
      setDraftInstruction(idea.draft.instruction);
      setActivateError(null);
      return;
    }
    setStoreOpen(false);
    openChat(idea.prompt, idea.projectId, idea.projectName);
  };

  const handleDismissIdea = async (idea: AutomationIdea) => {
    setHiddenIds((prev) => (prev.includes(idea.id) ? prev : [...prev, idea.id]));
    try {
      await automationApi.ideaFeedback({
        ideaId: idea.id,
        intentKey: idea.intentKey,
        action: 'dismiss',
      });
      void ideasSwr.mutate();
    } catch {
      // Keep optimistic hide on client even if offline.
    }
  };

  const handleRefreshCatalog = async () => {
    setRefreshingStore(true);
    try {
      const fresh = await automationApi.refreshIdeas({ locale: language, projectId, limit: 6 });
      setHiddenIds([]);
      setBatchIndex(0);
      await ideasSwr.mutate(fresh, false);
    } catch {
      await ideasSwr.mutate();
    } finally {
      setRefreshingStore(false);
    }
  };

  const handleActivateDraft = async () => {
    if (!quickIdea || !draftName.trim() || !draftCron.trim() || !draftInstruction.trim()) return;
    setActivating(true);
    setActivateError(null);
    try {
      const { automation } = await automationApi.activateIdea({
        ideaId: quickIdea.id,
        intentKey: quickIdea.intentKey,
        draft: {
          name: draftName.trim(),
          ...(quickIdea.draft?.description ? { description: quickIdea.draft.description } : {}),
          cron: draftCron.trim(),
          ...(quickIdea.draft?.tz ? { tz: quickIdea.draft.tz } : {}),
          instruction: draftInstruction.trim(),
          ...(quickIdea.draft?.projectId ?? projectId ? { projectId: quickIdea.draft?.projectId ?? projectId } : {}),
        },
      });
      setHiddenIds((prev) => (prev.includes(quickIdea.id) ? prev : [...prev, quickIdea.id]));
      setQuickIdea(null);
      setStoreOpen(false);
      void ideasSwr.mutate();
      onActivated?.(automation);
    } catch (err) {
      setActivateError(err instanceof Error ? err.message : (zh ? '启用失败，请检查 Cron 表达式或稍后重试' : 'Failed to enable automation'));
    } finally {
      setActivating(false);
    }
  };

  const sourceLabel = ideasSwr.data?.catalogSource === 'store'
    ? (zh ? '已同步商店灵感' : 'Synced from Store')
    : ideasSwr.data?.personalizedCount
      ? (zh ? '已结合你的上下文推荐' : 'Personalized for you')
      : null;

  return (
    <section aria-label={zh ? '安排任务' : 'Schedule a task'} className="@container/discovery w-full min-w-0">
      <div className="mx-auto w-full max-w-3xl px-4 py-8 @[34rem]/discovery:px-6 @[40rem]/discovery:py-14">
        <div className="text-center">
          <CalendarClock className="mx-auto size-10 text-fg-muted" strokeWidth={1.3} aria-hidden />
          <h2 className="mt-4 text-xl font-semibold tracking-tight text-fg">
            {zh ? '安排任务' : 'Schedule a task'}
          </h2>
          <p className="mt-2 text-sm leading-6 text-fg-muted">
            {zh
              ? '说说你希望定期完成什么，或直接从为你筛选的自动化灵感开始。'
              : 'Tell us what you’d like done regularly, or start with tailored automation ideas.'}
          </p>
        </div>

        <div className="mb-3 mt-8 flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted @[34rem]/discovery:mt-10">
          <div className="flex min-w-0 items-center gap-2">
            <span>{zh ? '从这里开始' : 'Start from here'}</span>
            {sourceLabel && (
              <span className="inline-flex items-center gap-1 rounded-full border border-edge bg-surface-panel px-2 py-0.5 text-[11px] text-fg-muted">
                <Sparkles className="size-3 text-accent" aria-hidden />
                {sourceLabel}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setBatchIndex((prev) => prev + 1)}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1.5 hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
            >
              <RefreshCw className="size-3.5 shrink-0" aria-hidden />
              {zh ? '换一组' : 'More ideas'}
            </button>
            <button
              type="button"
              onClick={() => setStoreOpen(true)}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1.5 text-accent hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Compass className="size-3.5 shrink-0" aria-hidden />
              {zh ? '全部灵感' : 'Browse all'}
            </button>
          </div>
        </div>

        {ideasSwr.isLoading && !ideasSwr.data ? (
          <div className="grid grid-cols-1 gap-3 @[34rem]/discovery:grid-cols-2">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="flex min-h-28 flex-col justify-between rounded-xl border border-dashed border-edge bg-surface-panel p-4">
                <div className="flex items-center gap-3">
                  <Skeleton className="size-8 rounded-lg" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-3 w-full" />
                  </div>
                </div>
                <Skeleton className="mt-3 h-3 w-1/3" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 @[34rem]/discovery:grid-cols-2">
            {visibleSuggestions.map((idea) => {
              const isPersonalized = idea.source === 'personalized' || idea.source === 'autonomy_promotion';
              return (
                <div
                  key={idea.id}
                  className={cn(
                    'group relative flex min-h-28 flex-col justify-between rounded-xl border border-dashed bg-surface-panel px-4 py-3.5 text-left transition-colors hover:border-edge-strong hover:bg-surface-hover @[34rem]/discovery:px-5 @[34rem]/discovery:py-4',
                    isPersonalized ? 'border-accent/40' : 'border-edge',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectIdea(idea)}
                    className="flex flex-1 items-start gap-3.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-hover/80">
                      {renderIdeaIcon(idea.icon)}
                    </span>
                    <span className="min-w-0 flex-1 pr-5">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium text-fg">{idea.title}</span>
                        {isPersonalized && (
                          <span className="rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                            {zh ? '为你推荐' : 'For you'}
                          </span>
                        )}
                      </span>
                      <span className="mt-1 block text-xs leading-5 text-fg-muted line-clamp-2">
                        {idea.summary}
                      </span>
                    </span>
                  </button>

                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-edge/60 pt-2 text-[11px] text-fg-muted">
                    <span className="truncate">{idea.reason ?? idea.cadenceLabel}</span>
                    <span className="inline-flex shrink-0 items-center gap-1 font-medium text-accent">
                      {idea.activationMode === 'quick_create' && idea.draft ? (
                        <>
                          <Zap className="size-3" aria-hidden />
                          {zh ? '一键启用' : 'Quick enable'}
                        </>
                      ) : idea.activationMode === 'connect_capability' ? (
                        <>
                          <Link2 className="size-3" aria-hidden />
                          {zh ? '先连接能力' : 'Connect'}
                        </>
                      ) : (
                        <>
                          <MessageSquare className="size-3" aria-hidden />
                          {zh ? '对话定制' : 'Customize'}
                        </>
                      )}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDismissIdea(idea);
                    }}
                    title={zh ? '不感兴趣' : 'Hide idea'}
                    aria-label={zh ? '不感兴趣' : 'Hide idea'}
                    className="absolute right-2.5 top-2.5 rounded-md p-1 text-fg-muted opacity-0 transition-opacity hover:bg-surface-hover hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <X className="size-3.5" aria-hidden />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div className="mt-6 text-center">
          <button
            type="button"
            onClick={() => openChat()}
            className="rounded-md px-3 py-2 text-sm text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-accent"
          >
            {zh ? '说说你想安排的其他任务' : 'Describe another task'}
          </button>
        </div>
      </div>

      {/* Quick-Enable Dialog */}
      <Dialog.Root open={Boolean(quickIdea)} onOpenChange={(open) => { if (!open) setQuickIdea(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[min(34rem,88vh)] w-[min(34rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-edge px-5 py-4">
              <div className="min-w-0">
                <Dialog.Title className="text-base font-semibold text-fg">
                  {quickIdea?.title}
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-xs text-fg-muted">
                  {quickIdea?.reason ?? quickIdea?.summary}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="rounded-md p-1 text-fg-muted hover:bg-surface-hover hover:text-fg">
                  <X className="size-4" aria-hidden />
                </button>
              </Dialog.Close>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-fg">{zh ? '任务名称' : 'Name'}</span>
                <input
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  className="w-full rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg focus:border-accent focus:outline-none"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="flex items-center justify-between text-xs font-medium text-fg">
                  <span>{zh ? '执行时间 (Cron)' : 'Schedule (Cron)'}</span>
                  <span className="font-normal text-fg-muted">{quickIdea?.draft?.cadenceLabel}</span>
                </span>
                <input
                  value={draftCron}
                  onChange={(e) => setDraftCron(e.target.value)}
                  className="w-full rounded-lg border border-edge bg-surface-panel px-3 py-2 font-mono text-sm text-fg focus:border-accent focus:outline-none"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-fg">{zh ? '执行指令' : 'Instructions'}</span>
                <textarea
                  rows={5}
                  value={draftInstruction}
                  onChange={(e) => setDraftInstruction(e.target.value)}
                  className="w-full resize-none rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm leading-6 text-fg focus:border-accent focus:outline-none"
                />
              </label>

              {activateError && (
                <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
                  {activateError}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-edge px-5 py-3.5">
              <Button
                variant="ghost"
                className="h-8 px-2.5 text-xs"
                onClick={() => {
                  const current = quickIdea;
                  setQuickIdea(null);
                  setStoreOpen(false);
                  if (current) openChat(current.prompt, current.projectId, current.projectName);
                }}
              >
                <MessageSquare className="mr-1.5 size-3.5" aria-hidden />
                {zh ? '和 Ada 聊着改' : 'Customize in chat'}
              </Button>
              <div className="flex items-center gap-2">
                <Button variant="ghost" className="h-8 px-3 text-xs" onClick={() => setQuickIdea(null)}>
                  {zh ? '取消' : 'Cancel'}
                </Button>
                <Button
                  className="h-8 px-3 text-xs"
                  disabled={activating || !draftName.trim() || !draftCron.trim() || !draftInstruction.trim()}
                  onClick={() => void handleActivateDraft()}
                >
                  {activating && <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden />}
                  {zh ? '立即开启' : 'Enable now'}
                </Button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Full Ideas Store Dialog */}
      <Dialog.Root open={storeOpen} onOpenChange={setStoreOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[min(42rem,88vh)] w-[min(52rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface shadow-xl">
            <div className="flex items-center justify-between gap-3 border-b border-edge px-5 py-4">
              <div>
                <Dialog.Title className="text-base font-semibold text-fg">
                  {zh ? '自动化灵感商店' : 'Automation Ideas Store'}
                </Dialog.Title>
                <Dialog.Description className="mt-0.5 text-xs text-fg-muted">
                  {zh
                    ? '由 Store 精选配置 + 你的本地上下文共同排序，已建立的同类任务会自动去重。'
                    : 'Ranked locally from Store templates and your workspace context; already-active routines graduate automatically.'}
                </Dialog.Description>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="ghost" className="h-8 px-2.5 text-xs" disabled={refreshingStore} onClick={() => void handleRefreshCatalog()}>
                  <RefreshCw className={cn('mr-1.5 size-3.5', refreshingStore && 'animate-spin')} aria-hidden />
                  {zh ? '刷新推荐' : 'Refresh'}
                </Button>
                <Dialog.Close asChild>
                  <button type="button" className="rounded-md p-1 text-fg-muted hover:bg-surface-hover hover:text-fg">
                    <X className="size-4" aria-hidden />
                  </button>
                </Dialog.Close>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-b border-edge px-5 py-3">
              <div className="relative min-w-48 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-muted" aria-hidden />
                <input
                  value={storeSearch}
                  onChange={(e) => setStoreSearch(e.target.value)}
                  placeholder={zh ? '搜索灵感场景…' : 'Search ideas…'}
                  className="w-full rounded-lg border border-edge bg-surface-panel py-1.5 pl-8 pr-3 text-xs text-fg focus:border-accent focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setStoreCategory('all')}
                  className={cn(
                    'rounded-full px-2.5 py-1 text-xs transition-colors',
                    storeCategory === 'all' ? 'bg-accent text-white' : 'bg-surface-panel text-fg-muted hover:bg-surface-hover',
                  )}
                >
                  {zh ? '全部' : 'All'}
                </button>
                {(ideasSwr.data?.categories ?? []).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setStoreCategory(cat.id)}
                    className={cn(
                      'rounded-full px-2.5 py-1 text-xs transition-colors',
                      storeCategory === cat.id ? 'bg-accent text-white' : 'bg-surface-panel text-fg-muted hover:bg-surface-hover',
                    )}
                  >
                    {cat.label} ({cat.count})
                  </button>
                ))}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {storeItems.length === 0 ? (
                <div className="flex h-full items-center justify-center text-sm text-fg-muted">
                  {zh ? '没有找到匹配的自动化灵感' : 'No matching automation ideas'}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {storeItems.map((idea) => {
                    const missingCaps = idea.requiredCapabilities.filter((c) => !c.connected);
                    return (
                      <div
                        key={idea.id}
                        className="flex flex-col justify-between rounded-xl border border-edge bg-surface-panel p-4"
                      >
                        <div className="flex items-start gap-3">
                          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-hover/80">
                            {renderIdeaIcon(idea.icon)}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <h3 className="truncate text-sm font-medium text-fg">{idea.title}</h3>
                              {(idea.source === 'personalized' || idea.source === 'autonomy_promotion') && (
                                <span className="shrink-0 rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                                  {zh ? '为你定制' : 'Tailored'}
                                </span>
                              )}
                              {idea.source === 'store' && (
                                <span className="shrink-0 rounded-full border border-edge px-1.5 py-0.5 text-[10px] text-fg-muted">
                                  Store
                                </span>
                              )}
                            </div>
                            <p className="mt-1 text-xs leading-5 text-fg-muted">{idea.summary}</p>
                            {idea.reason && (
                              <p className="mt-1.5 text-[11px] text-accent">{idea.reason}</p>
                            )}
                          </div>
                        </div>

                        <div className="mt-3 flex items-center justify-between gap-2 border-t border-edge/60 pt-2.5">
                          <span className="text-[11px] text-fg-muted">
                            {missingCaps.length > 0
                              ? (zh ? `需要：${missingCaps.map((c) => c.label).join(' / ')}` : `Requires: ${missingCaps.map((c) => c.label).join(', ')}`)
                              : idea.cadenceLabel}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleDismissIdea(idea)}
                              className="rounded-md px-2 py-1 text-[11px] text-fg-muted hover:bg-surface-hover hover:text-fg"
                            >
                              {zh ? '隐藏' : 'Hide'}
                            </button>
                            <Button variant="secondary" className="h-7 px-2.5 text-xs" onClick={() => handleSelectIdea(idea)}>
                              {idea.activationMode === 'connect_capability'
                                ? (zh ? '去连接' : 'Connect')
                                : idea.activationMode === 'quick_create' && idea.draft
                                  ? (zh ? '启用' : 'Enable')
                                  : (zh ? '定制' : 'Setup')}
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
