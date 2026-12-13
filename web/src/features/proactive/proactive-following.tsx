import { AlertTriangle, Bell, Check, Compass, Eye, EyeOff, Inbox, MessageSquare, Pause, Play, Plus, Sparkles, Square, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';
import type { OneShotFollowUpDto } from '@xopcai/gateway-contract';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { WORK_PATH } from '@/navigation/product-navigation';
import { useGatewayStore } from '@/stores/gateway-store';
import { ProactiveMatterDialog } from './proactive-matter-dialog';
import { formatOneShotFollowUpStatus, OneShotFollowUpDialog } from './one-shot-follow-up';
import {
  assistantFocusRuleCreatePrompt,
  assistantFollowUpAdjustPrompt,
} from '../assistant/assistant-chat-handoff';
import { formatAssistantScheduleTime } from '../assistant/assistant-task-time';

export type ProactiveMatterBinding =
  | { kind: 'web_url'; watchId: string; url: string; label: string }
  | { kind: 'event_source'; subscriptionId: string; sourcePattern: string; eventTypePattern: string; label: string; keyword?: string; sender?: string }
  | { kind: 'web_search'; query: string; label: string }
  | { kind: 'task'; taskId: string; label?: string }
  | { kind: 'project'; projectId: string; label?: string };

export interface ProactiveMatterProgressEntry {
  id: string;
  at: number;
  kind: 'created' | 'check_silent' | 'update_sent' | 'action_proposed' | 'resolved' | 'blocked' | 'user_note' | 'state_changed';
  summary: string;
  evidenceRefs?: string[];
  preparedDraft?: string;
  inboxItemId?: string;
  nextCheckAt?: number | null;
}

export interface ProactiveMatterItem {
  id: string;
  title: string;
  goal: string;
  notifyWhen: string;
  doneCriteria?: string;
  status: 'active' | 'waiting_user' | 'paused' | 'resolved' | 'expired';
  deliveryPreference: 'auto' | 'chat' | 'inbox';
  deadlineAt: number | null;
  checkIntervalMs: number;
  nextCheckAt: number | null;
  lastCheckedAt: number | null;
  lastSummary: string;
  lastError: string | null;
  bindings: ProactiveMatterBinding[];
  progressLog: ProactiveMatterProgressEntry[];
  revision: number;
  createdAt: number;
  updatedAt: number;
}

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
  matters: ProactiveMatterItem[];
  oneShot: OneShotFollowUpDto[];
  recurring: ProactiveRecurringFollowingItem[];
  waitingMatterCount: number;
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
const FOCUS_RULES_PATH = '/api/proactivity/focus-rules';
const PROMOTIONS_PATH = '/api/proactivity/autonomy-promotions?status=pending';

async function fetchPersonalFollowing([url]: readonly [string, string | undefined]) {
  return (await fetchJson<{ payload: ProactiveFollowingSnapshot }>(url)).payload;
}

async function fetchFocusRules([url]: readonly [string, string | undefined]) {
  const res = await fetchJson<{ payload?: { rules?: ProactiveFocusRuleItem[] } }>(url);
  return Array.isArray(res?.payload?.rules) ? res.payload.rules : [];
}

async function fetchPendingPromotions([url]: readonly [string, string | undefined]) {
  const res = await fetchJson<{ payload?: { items?: AutonomyPromotionItem[] } }>(url);
  return Array.isArray(res?.payload?.items) ? res.payload.items : [];
}

export function useProactiveFollowing(enabled: boolean) {
  const identity = useGatewayStore(state => state.conversationId);
  const swr = useSWR(
    enabled ? [apiUrl(FOLLOWING_PATH), identity] as const : null,
    fetchPersonalFollowing,
    { refreshInterval: 20_000 },
  );

  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      void swr.mutate();
    };
    const events = [
      'proactivity-follow-up-updated',
      'proactive-inbox-updated',
      'proactive-item-resolved',
      'gateway-realtime-connected',
    ];
    events.forEach(event => window.addEventListener(event, refresh));
    return () => {
      events.forEach(event => window.removeEventListener(event, refresh));
    };
  }, [enabled, swr.mutate]);

  return swr;
}

export function useProactiveFocusRules(enabled: boolean) {
  const identity = useGatewayStore(state => state.conversationId);
  const swr = useSWR(
    enabled ? [apiUrl(FOCUS_RULES_PATH), identity] as const : null,
    fetchFocusRules,
    { refreshInterval: 30_000 },
  );

  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      void swr.mutate();
    };
    const events = ['proactivity-focus-rules-updated', 'gateway-realtime-connected'];
    events.forEach(event => window.addEventListener(event, refresh));
    return () => {
      events.forEach(event => window.removeEventListener(event, refresh));
    };
  }, [enabled, swr.mutate]);

  return swr;
}

export function usePendingAutonomyPromotions(enabled: boolean) {
  const identity = useGatewayStore(state => state.conversationId);
  const swr = useSWR(
    enabled ? [apiUrl(PROMOTIONS_PATH), identity] as const : null,
    fetchPendingPromotions,
    { refreshInterval: 30_000 },
  );

  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      void swr.mutate();
    };
    const events = [
      'proactivity-focus-rules-updated',
      'proactive-attention-synced',
      'gateway-realtime-connected',
    ];
    events.forEach(event => window.addEventListener(event, refresh));
    return () => {
      events.forEach(event => window.removeEventListener(event, refresh));
    };
  }, [enabled, swr.mutate]);

  return swr;
}

export function ProactiveFollowingSection({
  scope,
  visible,
  zh,
  onNavigate,
  onChatPrompt,
}: {
  scope: string;
  visible: boolean;
  zh: boolean;
  onNavigate?: () => void;
  onChatPrompt?: (prompt: string) => void;
}) {
  const enabled = visible && scope !== 'new';
  const { data, error, mutate } = useProactiveFollowing(enabled);
  const { data: promotions, mutate: mutatePromotions } = usePendingAutonomyPromotions(enabled);
  const [openOneShotId, setOpenOneShotId] = useState<string | null>(null);
  const [openMatter, setOpenMatter] = useState<ProactiveMatterItem | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const matters = Array.isArray(data?.matters) ? data.matters : [];
  const oneShot = Array.isArray(data?.oneShot) ? data.oneShot : [];
  const recurring = Array.isArray(data?.recurring) ? data.recurring : [];
  const pendingPromotions = Array.isArray(promotions) ? promotions.filter(p => p.status === 'pending') : [];
  const inboxPendingCount = typeof data?.inboxPendingCount === 'number' ? data.inboxPendingCount : 0;

  const hasItems = matters.length > 0 || oneShot.length > 0 || recurring.length > 0 || inboxPendingCount > 0 || pendingPromotions.length > 0;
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
        <h3 className="text-xs font-semibold text-fg-muted">
          {zh ? '正在替你跟进' : 'Following for you'}
        </h3>
        {typeof data?.activeCount === 'number' && data.activeCount > 0 ? (
          <span className="text-xs tabular-nums text-fg-subtle">{data.activeCount}</span>
        ) : null}
      </div>

      {error ? (
        <button type="button" onClick={() => void mutate()} className="px-2 py-1 text-xs text-accent-fg underline">
          {zh ? '加载失败，重试' : 'Loading failed. Try again'}
        </button>
      ) : null}

      <ul className="space-y-0.5">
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

        {inboxPendingCount > 0 ? (
          <li>
            <Link
              to={WORK_PATH}
              onClick={onNavigate}
              className="flex min-w-0 items-start gap-2.5 rounded-xl bg-surface-hover/70 px-2 py-2 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            >
              <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-accent-fg" aria-hidden>
                <Inbox className="size-4" strokeWidth={1.7} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm leading-5 font-medium text-fg">
                  {zh ? `${inboxPendingCount} 项主动动态待你确认` : `${inboxPendingCount} proactive updates to review`}
                </span>
                <span className="block truncate text-xs leading-5 text-fg-muted">
                  {zh ? '前往工作台查看预备草稿与依据' : 'Open workbench to review drafts & evidence'}
                </span>
              </span>
            </Link>
          </li>
        ) : null}

        {matters.map(matter => {
          const dotTone = matter.lastError
            ? 'bg-warning'
            : matter.status === 'waiting_user'
              ? 'bg-warning'
              : matter.status === 'paused'
                ? 'bg-fg-subtle'
                : 'bg-accent';
          return (
            <li key={matter.id}>
              <button
                type="button"
                onClick={() => setOpenMatter(matter)}
                className="flex w-full min-w-0 items-start gap-2.5 rounded-xl px-2 py-2 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              >
                <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-fg-muted" aria-hidden>
                  {matter.lastError
                    ? <AlertTriangle className="size-4 text-warning" strokeWidth={1.7} />
                    : <Compass className="size-4" strokeWidth={1.7} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm leading-5 font-medium text-fg" title={matter.title}>
                    {matter.title}
                  </span>
                  <span className="block truncate text-xs leading-5 text-fg-muted" title={matter.lastSummary}>
                    {matter.lastSummary}
                  </span>
                  <span className="flex items-center gap-1.5 text-[11px] leading-4 text-fg-subtle">
                    <span className={cn('size-1.5 shrink-0 rounded-full', dotTone)} aria-hidden />
                    <span className="truncate">
                      {matter.status === 'waiting_user'
                        ? (zh ? '待你拍板' : 'Needs decision')
                        : matter.status === 'paused'
                          ? (zh ? '已暂停' : 'Paused')
                          : matter.nextCheckAt
                            ? (zh ? `下次检查 ${formatAssistantScheduleTime(matter.nextCheckAt, zh)}` : `Next ${formatAssistantScheduleTime(matter.nextCheckAt, zh)}`)
                            : (zh ? '持续跟进中' : 'Following')}
                    </span>
                    {matter.bindings.length > 0 ? (
                      <>
                        <span aria-hidden>·</span>
                        <span className="shrink-0">
                          {zh ? `${matter.bindings.length} 个来源` : `${matter.bindings.length} sources`}
                        </span>
                      </>
                    ) : null}
                  </span>
                </span>
              </button>
            </li>
          );
        })}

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

      {openMatter ? (
        <ProactiveMatterDialog
          matter={matters.find(m => m.id === openMatter.id) ?? openMatter}
          zh={zh}
          open
          onOpenChange={open => { if (!open) setOpenMatter(null); }}
          onUpdated={next => {
            setOpenMatter(next);
            void mutate();
          }}
          onDeleted={() => {
            setOpenMatter(null);
            void mutate();
          }}
        />
      ) : null}

      {openOneShotId ? (
        <OneShotFollowUpDialog
          followUpId={openOneShotId}
          open
          onOpenChange={open => { if (!open) setOpenOneShotId(null); }}
          onChanged={() => void mutate()}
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
