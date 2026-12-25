import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CircleCheck, Clock3, Compass, Files, ListTodo, Paperclip, Pencil, Plus, ShieldCheck } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';

import { Skeleton } from '@/components/ui/skeleton';
import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { attachmentFromDeliverable } from '@/features/chat/attachments/attachment-utils-core';
import { TASK_DETAIL_MODAL_PARAM, taskDetailModalHref } from '@/features/tasks/task-detail-route';
import { messages } from '@/i18n/messages';
import { formatMediumDateTime } from '@/lib/date-formatters';
import { cn } from '@/lib/cn';
import { preloadRouteForPath, preloadTaskDetailView } from '@/lib/route-preload';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import {
  completePendingAssistantAvatarFlight,
  isAssistantAvatarAnchorHidden,
  registerAssistantAvatarAnchor,
  useAssistantAvatarFlightStore,
} from './assistant-avatar-flight';
import {
  assistantFollowUpCreatePrompt,
  assistantFollowingStarterChips,
  assistantTaskCreatePrompt,
  assistantTaskStarterChips,
  handoffToAssistantChat,
} from './assistant-chat-handoff';
import { DeliverablesPanel } from './assistant-deliverables-panel';
import {
  ProactiveFocusRulesSection,
  ProactiveFollowingSection,
  usePendingAutonomyPromotions,
  useProactiveFocusRules,
} from '../proactive/proactive-following';
import { AssistantChatWatchesSection, useAssistantChatWatches } from './assistant-chat-watches';
import { AssistantSchedules, useAssistantSchedules } from './assistant-schedules';
import { formatAssistantTaskTime } from './assistant-task-time';
import { AssistantAvatar } from './assistant-avatar';
import { AssistantPendingItems, useAssistantPendingItems } from './assistant-pending-items';
import { AssistantWorkStatusTicker } from './assistant-work-status-ticker';
import { useAssistantProfile } from './use-assistant-profile';
import {
  isOpenAssistantPrompt, needsAssistantWorkAttention, assistantWorkStatus,
  useAssistantListPagination, useAssistantWorkHistory, useAssistantWorkOverview, type AssistantWorkItem,
} from './use-assistant-work';

const rowClass = 'flex min-w-0 items-start gap-2.5 rounded-xl px-2 py-2 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent';
const rowIconClass = 'mt-0.5 grid size-5 shrink-0 place-items-center text-fg-muted';
const createActionBarClass = 'mb-3 flex flex-wrap items-center gap-1.5 px-1';
const createActionPillClass = 'inline-flex min-h-8 items-center gap-1.5 rounded-full bg-surface-inset px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';
type PersonalTab = 'tasks' | 'following' | 'deliverables';

function groupTasksByDate(items: AssistantWorkItem[], zh: boolean) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const week = new Date(today);
  week.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const month = new Date(today.getFullYear(), today.getMonth(), 1);
  const monthLabel = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', { year: 'numeric', month: 'long' });
  const currentYearMonthLabel = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', { month: 'long' });
  const seen = new Set<string>();
  const groups = new Map<string, { title: string; dateInHeading: boolean; items: AssistantWorkItem[] }>();
  for (const item of [...items].sort((left, right) => right.updatedAt - left.updatedAt)) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const title = item.updatedAt >= +today ? (zh ? '今天' : 'Today')
      : item.updatedAt >= +yesterday ? (zh ? '昨天' : 'Yesterday')
        : item.updatedAt >= +week ? (zh ? '本周' : 'This week')
          : item.updatedAt >= +month ? (zh ? '本月' : 'This month')
            : item.updatedAt > 0 ? (new Date(item.updatedAt).getFullYear() === today.getFullYear() ? currentYearMonthLabel : monthLabel).format(item.updatedAt)
              : (zh ? '更早' : 'Earlier');
    const group = groups.get(title);
    if (group) group.items.push(item);
    else groups.set(title, { title, dateInHeading: item.updatedAt >= +yesterday, items: [item] });
  }
  return [...groups.values()];
}

function WorkRow({ item, zh, scope, personalHref, dateInHeading, onNavigate }: {
  item: AssistantWorkItem; zh: boolean; scope: string; personalHref: string; dateInHeading?: boolean; onNavigate?: () => void;
}) {
  const [status, tone] = assistantWorkStatus(item, zh);
  const result = item.phase === 'closed' && item.resolution === 'done';
  const Icon = item.attention ? ShieldCheck : result ? CircleCheck : item.phase === 'closed' ? Clock3 : ListTodo;
  const working = item.operationalState === 'running' || item.operationalState === 'verifying';
  const body = <>
    <span className={rowIconClass} aria-hidden><Icon className="size-4" strokeWidth={1.7} /></span>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-sm leading-5 font-medium text-fg" title={item.title}>{item.title}</span>
      <span className="flex items-center gap-1.5 text-xs leading-5 text-fg-muted">
        <span className={cn('size-1.5 shrink-0 rounded-full', tone)} aria-hidden />
        <span className="truncate">{status}</span>
        {item.updatedAt > 0 ? <>
          <span aria-hidden>·</span>
          <time className="shrink-0 text-fg-subtle" dateTime={new Date(item.updatedAt).toISOString()} title={formatMediumDateTime(item.updatedAt, zh ? 'zh' : 'en')}>
            {formatAssistantTaskTime(item.updatedAt, zh, dateInHeading)}
          </time>
        </> : null}
      </span>
    </span>
  </>;
  const className = cn(rowClass, working && 'bg-surface-hover/75');
  if (item.prompt) return <Link to={item.prompt.conversationId === scope ? personalHref : `/chat/${encodeURIComponent(item.prompt.conversationId)}`}
    state={{ focusClarification: item.prompt.id }} onClick={onNavigate} className={className}>{body}</Link>;
  const artifact = item.artifact;
  return <div className="flex min-w-0 items-center gap-1">
    <Link to={taskDetailModalHref(personalHref, item.id)}
      state={{ taskPreview: { id: item.id, title: item.title }, focusTaskResults: result ? item.id : undefined }}
      onPointerEnter={preloadTaskDetailView} onFocus={preloadTaskDetailView} onClick={onNavigate}
      className={cn(className, 'flex-1 active:bg-surface-hover')}>{body}</Link>
    {artifact ? <button type="button" title={artifact.title} aria-label={`${zh ? '打开' : 'Open'} ${artifact.title}`}
      className="grid size-8 shrink-0 place-items-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      onClick={() => useRightWorkspaceStore.getState().openFile({ attachment: attachmentFromDeliverable(artifact), conversationId: scope }, scope)}>
      <Paperclip className="size-4" aria-hidden />
    </button> : null}
  </div>;
}

function WorkGroup({ title, children }: { title: string; children: ReactNode }) {
  return <section className="space-y-1">
    <h3 className="px-2 text-xs font-semibold text-fg-muted">{title}</h3>
    <ul className="space-y-0.5">{children}</ul>
  </section>;
}

export function AssistantTaskPanel({ scope, zh, closeOnNavigate = false, visible = true, flightReady = true, onNavigate }: {
  scope: string; zh: boolean; closeOnNavigate?: boolean; visible?: boolean; flightReady?: boolean; onNavigate?: () => void;
}) {
  const [tab, setTab] = useState<PersonalTab>('tasks');
  const [followingVisited, setFollowingVisited] = useState(false);
  const [deliverablesVisited, setDeliverablesVisited] = useState(false);
  const avatarAnchorRef = useRef<HTMLDivElement>(null);
  const avatarHidden = useAssistantAvatarFlightStore(state => isAssistantAvatarAnchorHidden(state, 'panel'));
  const pendingToPanelId = useAssistantAvatarFlightStore(state => state.pending?.to === 'panel' ? state.pending.id : null);
  const flyingToPanel = useAssistantAvatarFlightStore(state => state.pending?.to === 'panel' || state.active?.to === 'panel');
  const justLandedPanel = useAssistantAvatarFlightStore(state => state.justLanded?.anchor === 'panel' ? state.justLanded.id : null);
  const panelId = useId();
  const location = useLocation();
  const search = new URLSearchParams(location.search);
  search.delete(TASK_DETAIL_MODAL_PARAM);
  if (closeOnNavigate) search.delete('workspaceTab');
  const query = search.toString();
  const personalHref = query ? `${location.pathname}?${query}` : location.pathname;
  const {
    work: data,
    workError: error,
    prompt,
    following,
    refreshWork: mutate,
    avatarState,
    summary,
    statusItems,
    taskAttentionCount,
    activeFollowingCount,
  } = useAssistantWorkOverview(scope, zh);
  const tasksVisible = tab === 'tasks';
  const proactivePending = useAssistantPendingItems(visible && tasksVisible && scope !== 'new');
  const followingVisible = tab === 'following';
  const deliverablesVisible = tab === 'deliverables';
  const followingDataActive = visible && (followingVisible || followingVisited);
  const { data: schedulesData, error: schedulesError } = useAssistantSchedules(scope, visible);
  const { schedules: chatWatches, error: chatWatchesError } = useAssistantChatWatches(scope, visible);
  const { data: focusRulesData, error: focusRulesError } = useProactiveFocusRules(followingDataActive && scope !== 'new');
  const { data: pendingPromotionsData } = usePendingAutonomyPromotions(visible && scope !== 'new');
  const { items: historyItems, error: historyError, loading, hasMore, loadMore, retry } = useAssistantWorkHistory(scope, data, tasksVisible);
  const { listRef, loadMoreRef } = useAssistantListPagination(visible && hasMore && !loading && !historyError, loadMore);
  const { profile, displayName } = useAssistantProfile();
  const appearance = profile?.appearance ?? 'loopi';
  const agentId = profile?.agentId;

  useLayoutEffect(() => {
    const node = visible ? avatarAnchorRef.current : null;
    registerAssistantAvatarAnchor('panel', node, () => ({ appearance, agentId, activity: avatarState }));
    return () => registerAssistantAvatarAnchor('panel', null, () => ({ appearance, agentId, activity: avatarState }));
  }, [agentId, appearance, avatarState, visible]);

  useLayoutEffect(() => {
    if (!visible || !flightReady || pendingToPanelId === null) return;
    if (completePendingAssistantAvatarFlight('panel', avatarAnchorRef.current)) return;
    const frame = window.requestAnimationFrame(() => {
      completePendingAssistantAvatarFlight('panel', avatarAnchorRef.current);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [flightReady, pendingToPanelId, visible]);

  const boopAvatar = () => {
    const node = avatarAnchorRef.current;
    if (!node || typeof node.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    node.animate([
      { transform: 'scale(1)' },
      { transform: 'scale(0.98)', offset: 0.28 },
      { transform: 'scale(1.018) translateY(-1.5px)', offset: 0.62 },
      { transform: 'scale(1)' },
    ], { duration: 360, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
  };
  const current = data?.current ?? [];
  const currentIds = new Set(current.map(item => item.id));
  const attention = current.filter(needsAssistantWorkAttention);
  const attentionIds = new Set(attention.map(item => item.id));
  const pending = current.filter(item => !attentionIds.has(item.id));
  const ended = (item: AssistantWorkItem) => item.phase === 'closed'
    || item.operationalState === 'failed' || item.operationalState === 'cancelled';
  const active = pending.filter(item => !ended(item));
  const groups = groupTasksByDate([...pending.filter(ended), ...historyItems.filter(item => !currentIds.has(item.id))], zh);
  const mainPrompt = isOpenAssistantPrompt(prompt) && !attention.some(item => item.prompt?.id === prompt.id) ? prompt : null;
  const closePanel = onNavigate ?? (closeOnNavigate ? () => useRightWorkspaceStore.getState().setOpen(false, scope) : undefined);
  const handleChatPrompt = (text: string) => handoffToAssistantChat(text, scope, closePanel);
  const row = (item: AssistantWorkItem, dateInHeading = false) => <li key={item.id}><WorkRow item={item} zh={zh} scope={scope} personalHref={personalHref} dateInHeading={dateInHeading} onNavigate={closePanel} /></li>;
  const spaceLabel = messages(zh ? 'zh' : 'en').productNavigation.domains.space;
  const schedules = schedulesData?.payload ?? [];
  const enabledSchedulesCount = schedules.filter(item => item.enabled).length;
  const focusRules = Array.isArray(focusRulesData) ? focusRulesData : [];
  const pendingPromotionsCount = Array.isArray(pendingPromotionsData)
    ? pendingPromotionsData.filter(item => item.status === 'pending').length
    : 0;
  const hasFollowingItems = Boolean(
    following && (
      (following.oneShot?.length ?? 0) > 0
      || (following.recurring?.length ?? 0) > 0
    ),
  ) || pendingPromotionsCount > 0 || chatWatches.length > 0;
  const followingBadgeCount = activeFollowingCount
    + pendingPromotionsCount
    + enabledSchedulesCount;
  const followingLoaded = Boolean(following || schedulesData || focusRulesData || chatWatches.length > 0);
  const followingEmpty = followingLoaded
    && !hasFollowingItems
    && schedules.length === 0
    && focusRules.length === 0
    && !schedulesError
    && !chatWatchesError
    && !focusRulesError;
  const tabs = [
    { id: 'tasks', label: zh ? '任务' : 'Tasks', Icon: ListTodo, badge: taskAttentionCount },
    { id: 'following', label: zh ? '跟进' : 'Following', Icon: Compass, badge: followingBadgeCount },
    { id: 'deliverables', label: spaceLabel, Icon: Files, badge: 0 },
  ] as const;
  const hasProactivePending = Boolean(proactivePending.data?.length || proactivePending.error || proactivePending.isLoading);
  const tasksEmpty = !current.length && !data?.total && !mainPrompt && !hasProactivePending;
  return <div className="flex min-h-0 flex-1 flex-col overflow-hidden" aria-label={zh ? '派发的任务' : 'Delegated tasks'}>
    <header data-personal-task-identity className="flex shrink-0 flex-col items-center px-4 pb-7 pt-1 text-center sm:px-6">
      <div className="relative size-[7.5rem] sm:size-32">
        <div
          ref={avatarAnchorRef}
          data-assistant-avatar-anchor="panel"
          data-activity={avatarState}
          data-avatar-flight-hidden={avatarHidden ? 'true' : undefined}
          data-avatar-landed={justLandedPanel ? 'true' : undefined}
          onClick={boopAvatar}
          className={cn(
            'personal-panel-avatar-ring relative grid size-full cursor-pointer place-items-center rounded-full border border-edge-subtle bg-surface-inset',
            avatarHidden && 'opacity-0',
          )}
        >
          <AssistantAvatar appearance={appearance} agentId={agentId} activity={avatarState} lively className="relative z-10 size-full" />
        </div>
        <Link to="/settings/assistant" state={{ settingsBackPath: personalHref }} aria-label={zh ? '编辑智能体资料' : 'Edit agent profile'}
          className={cn(
            'personal-edit-badge absolute bottom-0 right-0 z-20 grid size-9 place-items-center rounded-full border-[3px] border-surface-base bg-surface-hover text-fg transition-[background-color,transform,opacity] duration-150 hover:scale-105 hover:bg-surface-active active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent motion-reduce:transition-colors motion-reduce:hover:scale-100 motion-reduce:active:scale-100',
            flyingToPanel && 'pointer-events-none scale-75 opacity-0',
            justLandedPanel && 'personal-edit-badge-pop',
          )}>
          <Pencil className="size-3.5" strokeWidth={1.8} aria-hidden />
        </Link>
      </div>
      <h2 className="personal-panel-stagger personal-panel-stagger-1 mt-3 max-w-full truncate text-[1.375rem] leading-7 font-semibold text-fg">{displayName}</h2>
      <div className="personal-panel-stagger personal-panel-stagger-2 min-h-6 w-full max-w-[min(18rem,100%)]">
        {statusItems.length > 0 ? (
          <div className="mt-1 flex justify-center" title={statusItems.length > 1 ? statusItems.map(item => item.text).join('\n') : summary}>
            <AssistantWorkStatusTicker
              items={statusItems}
              paused={!visible}
              className="min-h-5 text-sm text-fg-muted"
            />
          </div>
        ) : null}
      </div>
    </header>
    <SlidingTabList role="tablist" aria-label={zh ? `任务、跟进与${spaceLabel}` : `Tasks, Following and ${spaceLabel}`} className="personal-panel-stagger personal-panel-stagger-3 mx-4 mb-3 grid shrink-0 grid-cols-3 gap-1 rounded-full bg-surface-inset p-1 sm:mx-6"
      indicatorClassName="rounded-full bg-surface-base shadow-sm dark:bg-surface-active dark:shadow-none">
      {tabs.map(({ id, label, Icon, badge }) => <button key={id} type="button" role="tab" id={`${panelId}-${id}-tab`} aria-controls={`${panelId}-${id}`}
        aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => {
          setTab(id);
          if (id === 'following') setFollowingVisited(true);
          if (id === 'deliverables') setDeliverablesVisited(true);
        }}
        className={cn('flex min-h-9 min-w-0 items-center justify-center gap-1 rounded-full px-1 text-xs font-medium whitespace-nowrap text-fg-muted transition-[color,transform] duration-150 hover:text-fg active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent motion-reduce:active:scale-100', tab === id && 'text-fg')}>
        <Icon className="size-3.5 shrink-0" strokeWidth={1.7} aria-hidden />
        <span className="truncate">{label}</span>
        {badge > 0 ? <span className="tabular-nums text-[11px] text-fg-muted" aria-label={id === 'tasks' ? (zh ? `${badge} 项待处理` : `${badge} need attention`) : (zh ? `${badge} 项跟进中` : `${badge} active`)}>{badge}</span> : null}
      </button>)}
    </SlidingTabList>
    <div ref={listRef} hidden={!tasksVisible} role="tabpanel" id={`${panelId}-tasks`} aria-labelledby={`${panelId}-tasks-tab`}
      className="personal-panel-stagger personal-panel-stagger-4 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-2 [scrollbar-gutter:stable] sm:px-6">
      <div className={createActionBarClass}>
        <button
          type="button"
          disabled={scope === 'new'}
          onClick={() => handleChatPrompt(assistantTaskCreatePrompt(zh))}
          className={createActionPillClass}
        >
          <Plus className="size-3.5 text-fg-muted" aria-hidden />
          {zh ? '新建任务' : 'New task'}
        </button>
      </div>
      {!data && !error && !mainPrompt ? <div className="space-y-2" aria-label={zh ? '正在读取任务' : 'Loading tasks'}>{[0, 1, 2].map(key => <Skeleton key={key} className="h-14 rounded-xl" />)}</div> : null}
      {error ? <p role="alert" className="px-3 pb-3 text-sm text-fg-muted">{zh ? '暂时无法更新任务。' : 'Could not update tasks.'} <button type="button" className="text-accent-fg underline" onClick={() => void mutate()}>{zh ? '重试' : 'Try again'}</button></p> : null}
      {data && tasksEmpty ? (
        <div className="space-y-3 px-2 py-6 text-center">
          <p className="text-sm text-fg-muted">
            {zh ? '在对话里交代想推进的事，Ada 会帮你拆解并跟进完成。' : 'Tell Ada what you want to move forward right in chat.'}
          </p>
          <div className="flex flex-col gap-1.5">
            {assistantTaskStarterChips(zh).map(chip => (
              <button
                key={chip}
                type="button"
                disabled={scope === 'new'}
                onClick={() => handleChatPrompt(chip)}
                className="rounded-xl bg-surface-inset px-3 py-2 text-left text-xs leading-5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {chip}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="space-y-5">
        {mainPrompt || attention.length || hasProactivePending ? <WorkGroup title={zh ? '待你处理' : 'Needs your attention'}>
          {mainPrompt ? <li><Link to={personalHref} state={{ focusClarification: mainPrompt.id }} className={rowClass} onClick={closePanel}>
            <span className={rowIconClass} aria-hidden><ShieldCheck className="size-[1.125rem]" strokeWidth={1.7} /></span>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium" title={mainPrompt.question}>{mainPrompt.question}</span>
              <span className="block text-xs leading-5 text-fg-muted">{mainPrompt.kind === 'approval' ? (zh ? '待确认' : 'Needs approval') : (zh ? '待回复' : 'Needs a reply')}</span></span>
          </Link></li> : null}
          {attention.map(item => row(item))}
          <AssistantPendingItems pending={proactivePending} zh={zh} refreshWork={mutate} />
        </WorkGroup> : null}
        {active.length ? <WorkGroup title={zh ? '当前任务' : 'Current tasks'}>{active.map(item => row(item))}</WorkGroup> : null}
        {groups.map(({ title, items, dateInHeading }) => <WorkGroup key={title} title={title}>{items.map(item => row(item, dateInHeading))}</WorkGroup>)}
        {historyError ? <p role="alert" className="px-2 text-sm text-fg-muted">
          <button type="button" className="min-h-9 text-accent-fg underline" onClick={retry}>{zh ? '加载失败，重试' : 'Loading failed. Try again'}</button>
        </p> : null}
        {loading ? <div role="status" aria-label={zh ? '正在加载更多任务' : 'Loading more tasks'}><Skeleton className="h-14 rounded-xl" /></div> : null}
      </div>
      {hasMore ? <div ref={loadMoreRef} className="h-px" aria-hidden /> : null}
    </div>
    <div hidden={!followingVisible} role="tabpanel" id={`${panelId}-following`} aria-labelledby={`${panelId}-following-tab`}
      className="personal-panel-stagger personal-panel-stagger-4 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-2 [scrollbar-gutter:stable] sm:px-6">
      <div className={createActionBarClass}>
        <button
          type="button"
          disabled={scope === 'new'}
          onClick={() => handleChatPrompt(assistantFollowUpCreatePrompt(zh))}
          className={createActionPillClass}
        >
          <Plus className="size-3.5 text-fg-muted" aria-hidden />
          {zh ? '新增跟进或定时' : 'New watch or schedule'}
        </button>
        <Link
          to="/tasks/automations"
          onPointerEnter={() => preloadRouteForPath('/tasks/automations')}
          onFocus={() => preloadRouteForPath('/tasks/automations')}
          onClick={closePanel}
          className="ml-auto inline-flex h-7 items-center rounded-full px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {zh ? '全部管理' : 'Manage all'}
        </Link>
      </div>
      {followingEmpty ? (
        <div className="space-y-3 px-2 py-6 text-center">
          <p className="text-sm text-fg-muted">
            {zh ? '在对话里告诉 Ada 需要盯着的进展、定时提醒或周期任务。' : 'Tell Ada in chat what to keep watching, schedule, or follow up on.'}
          </p>
          <div className="flex flex-col gap-1.5">
            {assistantFollowingStarterChips(zh).map(chip => (
              <button
                key={chip}
                type="button"
                disabled={scope === 'new'}
                onClick={() => handleChatPrompt(chip)}
                className="rounded-xl bg-surface-inset px-3 py-2 text-left text-xs leading-5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {chip}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          <AssistantChatWatchesSection scope={scope} visible={visible && followingVisible} zh={zh} hideWhenEmpty />
          <AssistantSchedules scope={scope} visible={visible && followingVisible} zh={zh} onChatPrompt={handleChatPrompt} hideWhenEmpty={followingEmpty} />
          <ProactiveFollowingSection scope={scope} visible={visible && followingVisible} zh={zh} onChatPrompt={handleChatPrompt} />
          <ProactiveFocusRulesSection scope={scope} visible={visible && followingVisible} zh={zh} onChatPrompt={handleChatPrompt} hideWhenEmpty />
        </div>
      )}
    </div>
    <DeliverablesPanel scope={scope} zh={zh} enabled={deliverablesVisited} active={visible && deliverablesVisible}
      id={`${panelId}-deliverables`} labelledBy={`${panelId}-deliverables-tab`} sourceHref={personalHref} onSource={closePanel} />
  </div>;
}
