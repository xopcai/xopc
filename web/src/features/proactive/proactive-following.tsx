import { Bell, Check, Eye, EyeOff, MessageSquare, Pause, Play, Plus, Sparkles, Square, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import useSWRSubscription from 'swr/subscription';
import type { OneShotFollowUpDto } from '@xopcai/gateway-contract';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';
import { formatOneShotFollowUpStatus, OneShotFollowUpDialog } from './one-shot-follow-up';
import { TrackedMatterDialog, type ProactiveTrackedMatterItem } from './tracked-matter-dialog';
import {
  assistantFocusRuleCreatePrompt,
  assistantFollowUpAdjustPrompt,
} from '@/features/chat/composer/assistant-chat-handoff';
import { formatScheduleDateTime as formatAssistantScheduleTime } from '@/lib/date-formatters';

export interface ProactiveRecurringFollowingItem {
  id: string;
  subject: string;
  summary: string;
  status: 'active' | 'paused';
  authority: 'user_explicit' | 'inferred';
  taskId: string | null;
  projectId: string | null;
  nextCheckAt: number | null;
  lastCheckedAt: number | null;
  lastMeaningfulAt: number;
  expiresAt: number;
  revision: number;
}

export interface ProactiveFollowingSnapshot {
  matters?: ProactiveTrackedMatterItem[];
  waitingMatterCount?: number;
  endedMatterCount?: number;
  oneShot: OneShotFollowUpDto[];
  recurring: ProactiveRecurringFollowingItem[];
  inboxPendingCount: number;
  digestBufferedCount: number;
  activeCount: number;
}

export interface ProactiveFocusRuleItem {
  id: string;
  title: string;
  instruction: string;
  mode: 'watch' | 'mute' | 'briefing_topic';
  scope: 'global' | 'project';
  projectId?: string;
  keywords: string[];
  sources: string[];
  enabled: boolean;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface AutonomyPromotionItem {
  id: string;
  kind: string;
  projectId?: string;
  title: string;
  summary: string;
  consecutiveApprovals: number;
  safetyBoundary: string;
  status: 'pending' | 'accepted' | 'dismissed' | 'rolled_back';
  createdAt: number;
  updatedAt: number;
}

const FOLLOWING_PATH = '/api/proactivity/following';
const ENDED_MATTERS_PATH = '/api/proactivity/matters?status=ended&limit=30';
const FOCUS_RULES_PATH = '/api/proactivity/focus-rules';
const PROMOTIONS_PATH = '/api/proactivity/autonomy-promotions?status=pending';

async function fetchPersonalFollowing([url]: readonly [string, string | undefined]) {
  return (await fetchJson<{ payload: ProactiveFollowingSnapshot }>(url)).payload;
}

async function fetchEndedMatters([url]: readonly [string, string | undefined]) {
  const res = await fetchJson<{ payload?: { items?: ProactiveTrackedMatterItem[] } }>(url);
  return Array.isArray(res?.payload?.items) ? res.payload.items : [];
}

async function fetchFocusRules([url]: readonly [string, string | undefined]) {
  const res = await fetchJson<{ payload?: { rules?: ProactiveFocusRuleItem[] } }>(url);
  return Array.isArray(res?.payload?.rules) ? res.payload.rules : [];
}

async function fetchPendingPromotions([url]: readonly [string, string | undefined]) {
  const res = await fetchJson<{ payload?: { items?: AutonomyPromotionItem[] } }>(url);
  return Array.isArray(res?.payload?.items) ? res.payload.items : [];
}

function useProactiveEvents(key: readonly [string, string | undefined] | null, events: string[]) {
  const { mutate } = useSWRConfig();
  useSWRSubscription(key, () => {
    const refresh = () => { void mutate(key); };
    for (const event of events) window.addEventListener(event, refresh);
    return () => { for (const event of events) window.removeEventListener(event, refresh); };
  });
}

export function useProactiveFollowing(enabled: boolean) {
  const identity = useGatewayStore(state => state.conversationId);
  const key = enabled ? [apiUrl(FOLLOWING_PATH), identity] as const : null;
  const swr = useSWR(key, fetchPersonalFollowing, { revalidateOnFocus: false, revalidateOnReconnect: false });
  useProactiveEvents(key, [
    'proactivity-follow-up-updated', 'proactive-inbox-updated', 'proactive-item-resolved',
    'proactive-attention-synced', 'gateway-realtime-connected',
  ]);
  return swr;
}

export function useProactiveFocusRules(enabled: boolean) {
  const identity = useGatewayStore(state => state.conversationId);
  const key = enabled ? [apiUrl(FOCUS_RULES_PATH), identity] as const : null;
  const swr = useSWR(key, fetchFocusRules, { revalidateOnFocus: false, revalidateOnReconnect: false });
  useProactiveEvents(key, ['proactivity-focus-rules-updated', 'gateway-realtime-connected']);
  return swr;
}

export function usePendingAutonomyPromotions(enabled: boolean) {
  const identity = useGatewayStore(state => state.conversationId);
  const key = enabled ? [apiUrl(PROMOTIONS_PATH), identity] as const : null;
  const swr = useSWR(key, fetchPendingPromotions, { revalidateOnFocus: false, revalidateOnReconnect: false });
  useProactiveEvents(key, [
    'proactivity-focus-rules-updated', 'proactive-attention-synced', 'gateway-realtime-connected',
  ]);
  return swr;
}

export function ProactiveFollowingSection({
  scope,
  visible,
  zh,
  onChatPrompt,
}: {
  scope: string;
  visible: boolean;
  zh: boolean;
  onChatPrompt?: (prompt: string) => void;
}) {
  const enabled = visible && scope !== 'new';
  const identity = useGatewayStore(state => state.conversationId);
  const [lifecycleTab, setLifecycleTab] = useState<'active' | 'ended'>('active');
  const { data, error, mutate } = useProactiveFollowing(enabled);
  const endedKey = enabled && lifecycleTab === 'ended' ? [apiUrl(ENDED_MATTERS_PATH), identity] as const : null;
  const { data: endedMatters, mutate: mutateEnded } = useSWR(
    endedKey,
    fetchEndedMatters,
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  );
  useProactiveEvents(endedKey, ['proactivity-follow-up-updated', 'gateway-realtime-connected']);
  const { data: promotions, mutate: mutatePromotions } = usePendingAutonomyPromotions(enabled);
  const [openOneShotId, setOpenOneShotId] = useState<string | null>(null);
  const [openMatterId, setOpenMatterId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const matters = Array.isArray(data?.matters) ? data.matters : [];
  const oneShot = Array.isArray(data?.oneShot) ? data.oneShot : [];
  const recurring = Array.isArray(data?.recurring) ? data.recurring : [];
  const pendingPromotions = Array.isArray(promotions) ? promotions.filter(p => p.status === 'pending') : [];
  const endedList = Array.isArray(endedMatters) ? endedMatters : [];
  const endedMatterCount = typeof data?.endedMatterCount === 'number' ? data.endedMatterCount : 0;

  const hasItems = matters.length > 0
    || oneShot.length > 0
    || recurring.length > 0
    || pendingPromotions.length > 0
    || endedMatterCount > 0
    || lifecycleTab === 'ended';
  if (!data && !error && visible) {
    return (
      <section className="space-y-1.5 px-2" aria-busy>
        <Skeleton className="h-3.5 w-24 rounded-md" />
        <Skeleton className="h-12 w-full rounded-xl" />
      </section>
    );
  }
  if (!hasItems && !error) return null;

  const updateRecurring = async (item: ProactiveRecurringFollowingItem, status: 'active' | 'paused' | 'completed') => {
    setBusyId(item.id);
    try {
      await fetchJson(apiUrl(`/api/proactivity/attention/${encodeURIComponent(item.id)}`), {
        method: 'PATCH',
        body: JSON.stringify({ revision: item.revision, status }),
      });
      await mutate();
    } finally {
      setBusyId(null);
    }
  };

  const actOnPromotion = async (promoId: string, action: 'accept' | 'dismiss') => {
    setBusyId(promoId);
    try {
      await fetchJson(apiUrl(`/api/proactivity/autonomy-promotions/${encodeURIComponent(promoId)}/${action}`), {
        method: 'POST',
      });
      await Promise.all([mutatePromotions(), mutate()]);
      window.dispatchEvent(new Event('proactivity-focus-rules-updated'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="space-y-1" aria-label={zh ? '正在替你跟进' : 'Following for you'}>
      <div className="flex items-center justify-between gap-2 px-2">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-semibold text-fg-muted">
            {zh ? '正在替你跟进' : 'Following for you'}
          </h3>
          {typeof data?.waitingMatterCount === 'number' && data.waitingMatterCount > 0 ? (
            <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-accent-fg">
              {zh ? `${data.waitingMatterCount} 项待处理` : `${data.waitingMatterCount} needs you`}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1 text-[11px]" role="tablist" aria-label={zh ? '跟进状态筛选' : 'Following status'}>
          <button
            type="button"
            role="tab"
            aria-selected={lifecycleTab === 'active'}
            onClick={() => setLifecycleTab('active')}
            className={cn(
              'rounded-md px-1.5 py-0.5 transition-colors',
              lifecycleTab === 'active' ? 'bg-surface-active font-medium text-fg' : 'text-fg-subtle hover:text-fg',
            )}
          >
            {zh ? '跟进中' : 'Active'}
            {typeof data?.activeCount === 'number' && data.activeCount > 0 ? ` ${data.activeCount}` : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={lifecycleTab === 'ended'}
            onClick={() => setLifecycleTab('ended')}
            className={cn(
              'rounded-md px-1.5 py-0.5 transition-colors',
              lifecycleTab === 'ended' ? 'bg-surface-active font-medium text-fg' : 'text-fg-subtle hover:text-fg',
            )}
          >
            {zh ? '已结束' : 'Ended'}
          </button>
        </div>
      </div>

      {error ? (
        <button type="button" onClick={() => void mutate()} className="px-2 py-1 text-xs text-accent-fg underline">
          {zh ? '加载失败，重试' : 'Loading failed. Try again'}
        </button>
      ) : null}

      {lifecycleTab === 'ended' ? (
        <ul className="space-y-0.5">
          {endedMatters === undefined ? (
            <li className="space-y-1.5 px-2 py-2" aria-busy>
              <Skeleton className="h-11 w-full rounded-xl" />
              <Skeleton className="h-11 w-full rounded-xl" />
            </li>
          ) : endedList.length === 0 ? (
            <li className="px-2 py-3 text-xs text-fg-subtle">
              {zh ? '暂无已结束的持续跟进事项。' : 'No ended tracked matters yet.'}
            </li>
          ) : endedList.map(matter => (
            <li key={matter.id}>
              <button
                type="button"
                onClick={() => setOpenMatterId(matter.id)}
                className="flex w-full min-w-0 items-start gap-2.5 rounded-xl px-2 py-2 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              >
                <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-fg-subtle" aria-hidden>
                  <Eye className="size-4" strokeWidth={1.7} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm leading-5 font-medium text-fg-muted" title={matter.title}>
                    {matter.title}
                  </span>
                  <span className="block truncate text-xs leading-5 text-fg-subtle">
                    {zh ? '已结束 · ' : 'Ended · '}
                    {formatAssistantScheduleTime(matter.updatedAt, zh)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
      <ul className="space-y-0.5">
        {matters.map(matter => (
          <li key={matter.id}>
            <button
              type="button"
              onClick={() => setOpenMatterId(matter.id)}
              className="flex w-full min-w-0 items-start gap-2.5 rounded-xl px-2 py-2 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            >
              <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-fg-muted" aria-hidden>
                <Eye className="size-4" strokeWidth={1.7} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-sm leading-5 font-medium text-fg" title={matter.title}>
                    {matter.title}
                  </span>
                  {matter.attentionStatus === 'needs_user' ? (
                    <span className="shrink-0 rounded-full bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent-fg">
                      {zh ? '需要你' : 'Needs you'}
                    </span>
                  ) : null}
                </span>
                <span className="flex items-center gap-1.5 text-xs leading-5 text-fg-muted">
                  <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden />
                  <span className="truncate">{matter.summary}</span>
                  {matter.nextTriggerAtMs ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="shrink-0 text-fg-subtle">{formatAssistantScheduleTime(matter.nextTriggerAtMs, zh)}</span>
                    </>
                  ) : null}
                </span>
              </span>
            </button>
          </li>
        ))}
        {pendingPromotions.map(promo => (
          <li key={promo.id} className="rounded-xl bg-surface-hover/70 px-2.5 py-2.5">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-accent-fg" aria-hidden>
                <Sparkles className="size-4" strokeWidth={1.7} />
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="truncate text-sm leading-5 font-medium text-fg" title={promo.title}>{promo.title}</p>
                <p className="line-clamp-2 text-xs leading-5 text-fg-muted">{promo.summary}</p>
                <p className="text-[11px] leading-4 text-fg-subtle">{promo.safetyBoundary}</p>
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    disabled={busyId === promo.id}
                    onClick={() => void actOnPromotion(promo.id, 'accept')}
                    className="inline-flex min-h-7 items-center gap-1 rounded-full bg-accent px-2.5 text-xs font-medium text-accent-contrast transition-opacity hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Check className="size-3" aria-hidden />
                    {zh ? '同意晋升' : 'Approve'}
                  </button>
                  <button
                    type="button"
                    disabled={busyId === promo.id}
                    onClick={() => void actOnPromotion(promo.id, 'dismiss')}
                    className="inline-flex min-h-7 items-center gap-1 rounded-full bg-surface-base px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-active hover:text-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <X className="size-3" aria-hidden />
                    {zh ? '暂不' : 'Dismiss'}
                  </button>
                </div>
              </div>
            </div>
          </li>
        ))}

        {oneShot.map(item => (
          <li key={item.followUpId}>
            <button
              type="button"
              onClick={() => setOpenOneShotId(item.followUpId)}
              className="flex w-full min-w-0 items-start gap-2.5 rounded-xl px-2 py-2 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            >
              <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-fg-muted" aria-hidden>
                <Bell className="size-4" strokeWidth={1.7} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm leading-5 font-medium text-fg" title={item.taskTitle || item.subject}>
                  {item.taskTitle || item.subject}
                </span>
                <span className="flex items-center gap-1.5 text-xs leading-5 text-fg-muted">
                  <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden />
                  <span className="truncate">{formatOneShotFollowUpStatus(item, zh)}</span>
                  <span aria-hidden>·</span>
                  <span className="shrink-0 text-fg-subtle">{formatAssistantScheduleTime(item.checkAt, zh)}</span>
                </span>
              </span>
            </button>
          </li>
        ))}

        {recurring.map(item => (
          <li key={item.id} className="flex min-w-0 items-start gap-1 rounded-xl px-2 py-2 transition-colors hover:bg-surface-hover">
            <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-fg-muted" aria-hidden>
              <Eye className="size-4" strokeWidth={1.7} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm leading-5 font-medium text-fg" title={item.subject}>
                {item.subject}
              </p>
              <p className="flex items-center gap-1.5 text-xs leading-5 text-fg-muted">
                <span className={cn('size-1.5 shrink-0 rounded-full', item.status === 'active' ? 'bg-accent' : 'bg-fg-subtle')} aria-hidden />
                <span className="truncate">
                  {item.status === 'paused'
                    ? (zh ? '已暂停' : 'Paused')
                    : item.nextCheckAt
                      ? (zh ? `下次检查 ${formatAssistantScheduleTime(item.nextCheckAt, zh)}` : `Next ${formatAssistantScheduleTime(item.nextCheckAt, zh)}`)
                      : (zh ? '持续留意中' : 'Watching')}
                </span>
                {item.lastCheckedAt ? (
                  <>
                    <span aria-hidden>·</span>
                    <span className="shrink-0 text-fg-subtle">
                      {zh ? `上次 ${formatAssistantScheduleTime(item.lastCheckedAt, zh)}` : `Checked ${formatAssistantScheduleTime(item.lastCheckedAt, zh)}`}
                    </span>
                  </>
                ) : null}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              {onChatPrompt ? (
                <button
                  type="button"
                  disabled={busyId === item.id}
                  onClick={() => onChatPrompt(assistantFollowUpAdjustPrompt(item.subject, zh))}
                  title={zh ? '在对话里调整' : 'Adjust in chat'}
                  aria-label={zh ? '在对话里调整' : 'Adjust in chat'}
                  className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-fg disabled:opacity-50"
                >
                  <MessageSquare className="size-3.5" aria-hidden />
                </button>
              ) : null}
              <button
                type="button"
                disabled={busyId === item.id}
                onClick={() => void updateRecurring(item, item.status === 'active' ? 'paused' : 'active')}
                title={item.status === 'active' ? (zh ? '暂停跟进' : 'Pause') : (zh ? '恢复跟进' : 'Resume')}
                aria-label={item.status === 'active' ? (zh ? '暂停跟进' : 'Pause') : (zh ? '恢复跟进' : 'Resume')}
                className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-fg disabled:opacity-50"
              >
                {item.status === 'active' ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
              </button>
              <button
                type="button"
                disabled={busyId === item.id}
                onClick={() => void updateRecurring(item, 'completed')}
                title={zh ? '停止跟进' : 'Stop following'}
                aria-label={zh ? '停止跟进' : 'Stop following'}
                className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-fg disabled:opacity-50"
              >
                <Square className="size-3" aria-hidden />
              </button>
            </div>
          </li>
        ))}
      </ul>
      )}

      {openOneShotId ? (
        <OneShotFollowUpDialog
          followUpId={openOneShotId}
          open
          onOpenChange={open => { if (!open) setOpenOneShotId(null); }}
          onChanged={() => void mutate()}
        />
      ) : null}

      {openMatterId ? (
        <TrackedMatterDialog
          taskId={openMatterId}
          open
          zh={zh}
          onOpenChange={open => { if (!open) setOpenMatterId(null); }}
          onChanged={() => {
            void mutate();
            void mutateEnded();
          }}
        />
      ) : null}
    </section>
  );
}

function focusRuleModeLabel(mode: ProactiveFocusRuleItem['mode'], zh: boolean): string {
  switch (mode) {
    case 'mute':
      return zh ? '静音' : 'Muted';
    case 'briefing_topic':
      return zh ? '简报主题' : 'Briefing';
    default:
      return zh ? '重点盯紧' : 'Watching';
  }
}

export function ProactiveFocusRulesSection({
  scope,
  visible,
  zh,
  onChatPrompt,
  hideWhenEmpty = false,
}: {
  scope: string;
  visible: boolean;
  zh: boolean;
  onChatPrompt?: (prompt: string) => void;
  hideWhenEmpty?: boolean;
}) {
  const enabled = visible && scope !== 'new';
  const { data, error, mutate } = useProactiveFocusRules(enabled);
  const [busyId, setBusyId] = useState<string | null>(null);
  const rules = Array.isArray(data) ? data : [];

  if (!data && !error && visible) {
    return (
      <section className="space-y-1.5 px-2" aria-busy>
        <Skeleton className="h-3.5 w-20 rounded-md" />
        <Skeleton className="h-11 w-full rounded-xl" />
      </section>
    );
  }
  if (hideWhenEmpty && !error && rules.length === 0) return null;

  const toggleRule = async (rule: ProactiveFocusRuleItem) => {
    setBusyId(rule.id);
    try {
      await fetchJson(apiUrl(`/api/proactivity/focus-rules/${encodeURIComponent(rule.id)}`), {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !rule.enabled, expectedRevision: rule.revision }),
      });
      await mutate();
    } finally {
      setBusyId(null);
    }
  };

  const removeRule = async (rule: ProactiveFocusRuleItem) => {
    setBusyId(rule.id);
    try {
      await fetchJson(apiUrl(`/api/proactivity/focus-rules/${encodeURIComponent(rule.id)}`), {
        method: 'DELETE',
      });
      await mutate();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="space-y-1" aria-label={zh ? '关注清单' : 'Focus rules'}>
      <div className="flex items-center justify-between gap-2 px-2">
        <h3 className="text-xs font-semibold text-fg-muted">
          {zh ? '关注清单' : 'Focus rules'}
        </h3>
        {onChatPrompt ? (
          <Button
            type="button"
            variant="ghost"
            className="h-7 gap-1 px-2 text-xs text-fg-muted hover:text-fg"
            disabled={scope === 'new'}
            onClick={() => onChatPrompt(assistantFocusRuleCreatePrompt(zh))}
          >
            <Plus className="size-3.5" aria-hidden />{zh ? '添加关注' : 'Add watch'}
          </Button>
        ) : null}
      </div>

      {error ? (
        <button type="button" onClick={() => void mutate()} className="px-2 py-1 text-xs text-accent-fg underline">
          {zh ? '加载失败，重试' : 'Loading failed. Try again'}
        </button>
      ) : null}

      {rules.length > 0 ? (
        <ul className="space-y-0.5">
          {rules.map(rule => (
            <li key={rule.id} className="flex min-w-0 items-start gap-2 rounded-xl px-2 py-2 transition-colors hover:bg-surface-hover">
              <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-fg-muted" aria-hidden>
                {rule.mode === 'mute' ? <EyeOff className="size-4" strokeWidth={1.7} /> : <Eye className="size-4" strokeWidth={1.7} />}
              </span>
              <div className="min-w-0 flex-1">
                <p className={cn('truncate text-sm leading-5 font-medium', rule.enabled ? 'text-fg' : 'text-fg-muted line-through')} title={rule.title}>
                  {rule.title}
                </p>
                <p className="flex items-center gap-1.5 text-xs leading-5 text-fg-muted">
                  <span className={cn('size-1.5 shrink-0 rounded-full', !rule.enabled ? 'bg-fg-subtle' : rule.mode === 'mute' ? 'bg-warning' : 'bg-accent')} aria-hidden />
                  <span className="shrink-0">{focusRuleModeLabel(rule.mode, zh)}</span>
                  {rule.instruction ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="truncate text-fg-subtle" title={rule.instruction}>{rule.instruction}</span>
                    </>
                  ) : null}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  disabled={busyId === rule.id}
                  onClick={() => void toggleRule(rule)}
                  title={rule.enabled ? (zh ? '暂停规则' : 'Pause rule') : (zh ? '启用规则' : 'Enable rule')}
                  aria-label={rule.enabled ? (zh ? '暂停规则' : 'Pause rule') : (zh ? '启用规则' : 'Enable rule')}
                  className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-fg disabled:opacity-50"
                >
                  {rule.enabled ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
                </button>
                <button
                  type="button"
                  disabled={busyId === rule.id}
                  onClick={() => void removeRule(rule)}
                  title={zh ? '移除规则' : 'Remove rule'}
                  aria-label={zh ? '移除规则' : 'Remove rule'}
                  className="grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-surface-active hover:text-danger disabled:opacity-50"
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
