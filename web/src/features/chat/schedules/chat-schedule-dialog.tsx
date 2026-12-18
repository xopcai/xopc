import * as Dialog from '@radix-ui/react-dialog';
import {
  DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS,
  DEFAULT_CHAT_SCHEDULE_MAX_FAILURES,
  DEFAULT_CHAT_SCHEDULE_MAX_RUNS,
  type ChatSchedule,
  type ChatScheduleBusyPolicy,
  type ChatScheduleMode,
  type ChatScheduleRule,
  type ChatScheduleRun,
} from '@xopcai/gateway-contract';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  MinusCircle,
  Pause,
  Play,
  Plus,
  SkipForward,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import {
  CONFIGURED_MODELS_SWR_KEY,
  fetchConfiguredModelsCached,
} from '@/features/chat/api/registry-api';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { agentListDisplayName } from '@/features/settings/agents/agent-display-names';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { modelDisplayName } from '@/lib/model-display-name';
import {
  activateChatScheduleDraft,
  createChatSchedule,
  deleteChatSchedule,
  formatScheduleCadence,
  formatScheduleTimeShort,
  formatSkipReason,
  updateChatSchedule,
  type OpenChatScheduleDialogDetail,
} from './chat-schedule-api';
import { ScheduleSkillPromptInput } from './schedule-skill-prompt-input';

const INTERVAL_PRESETS = [5, 10, 15, 30, 60] as const;

const STOP_CHIPS_ZH = [
  { label: 'PR 已合并/关闭', value: 'PR 已合并（merged）或关闭（closed）' },
  { label: 'CI 通过', value: 'CI 检查全部通过' },
  { label: '3 次无变化', value: '连续 3 次检查无新变化' },
];

const STOP_CHIPS_EN = [
  { label: 'PR merged/closed', value: 'PR is merged or closed' },
  { label: 'CI green', value: 'All CI checks pass' },
  { label: '3× unchanged', value: '3 consecutive checks with no changes' },
];

interface ScheduleStarterTemplate {
  id: string;
  label: string;
  mode: ChatScheduleMode;
  intervalMinutes: number;
  watchPrompt: string;
  prompt: string;
  stopCondition: string;
}

const STARTER_TEMPLATES_ZH: readonly ScheduleStarterTemplate[] = [
  {
    id: 'pr',
    label: '盯 PR 评论与合并',
    mode: 'watch',
    intervalMinutes: 15,
    watchPrompt: '检查当前 PR 是否有新的未解决 Review 评论或 CI 失败；若已获批、CI 全绿且无未解决评论则准备合并',
    prompt: '如有新评论请修复并回复；如满足合并条件请确认后合并',
    stopCondition: 'PR 已合并（merged）或关闭（closed）',
  },
  {
    id: 'build',
    label: '盯构建 / 测试结果',
    mode: 'watch',
    intervalMinutes: 5,
    watchPrompt: '检查当前构建或测试任务的最新状态，仅在状态变化、失败或完成时触发',
    prompt: '汇总最新构建/测试结果；若失败请定位原因并给出修复方案',
    stopCondition: '构建或测试已完成并汇报结果',
  },
  {
    id: 'digest',
    label: '定时整理进展',
    mode: 'direct',
    intervalMinutes: 60,
    watchPrompt: '',
    prompt: '结合当前对话上下文，简要汇总最新进展与待办事项',
    stopCondition: '',
  },
];

const STARTER_TEMPLATES_EN: readonly ScheduleStarterTemplate[] = [
  {
    id: 'pr',
    label: 'Watch PR & CI',
    mode: 'watch',
    intervalMinutes: 15,
    watchPrompt: 'Check the current PR for new unresolved review comments or CI failures; also notify when approved with green CI and no unresolved comments',
    prompt: 'Fix and reply to any new review comments; if merge criteria are met, proceed to merge',
    stopCondition: 'PR is merged or closed',
  },
  {
    id: 'build',
    label: 'Watch build / tests',
    mode: 'watch',
    intervalMinutes: 5,
    watchPrompt: 'Check the latest status of the running build or test suite and trigger only when status changes, fails, or finishes',
    prompt: 'Summarize the build/test result; if it failed, diagnose the cause and propose a fix',
    stopCondition: 'Build or test run finished and reported',
  },
  {
    id: 'digest',
    label: 'Recurring check-in',
    mode: 'direct',
    intervalMinutes: 60,
    watchPrompt: '',
    prompt: 'Summarize the latest progress and open action items from this conversation',
    stopCondition: '',
  },
];

function formatWatcherStateSummary(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return trimmed;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return trimmed;
    const parts: string[] = [];
    for (const [key, val] of Object.entries(parsed)) {
      if (val === null || val === undefined || val === '') continue;
      if (Array.isArray(val)) {
        parts.push(`${key}: ${val.length}`);
      } else if (typeof val === 'object') {
        continue;
      } else {
        parts.push(`${key}: ${String(val)}`);
      }
      if (parts.length >= 6) break;
    }
    return parts.length > 0 ? parts.join(' · ') : trimmed;
  } catch {
    return trimmed;
  }
}

function scheduleShortTitle(item: ChatSchedule): string {
  const raw = (item.watchPrompt || item.prompt).replace(/\s+/g, ' ').trim();
  return raw.length > 22 ? `${raw.slice(0, 22)}…` : raw;
}

export function ChatScheduleDialog({
  open,
  onOpenChange,
  conversationId,
  currentAgentId,
  schedules,
  drafts,
  runs,
  initialTab = 'config',
  initialScheduleId,
  prefill,
  language,
  onStateMutated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string;
  currentAgentId?: string;
  schedules: ChatSchedule[];
  drafts: ChatSchedule[];
  runs: ChatScheduleRun[];
  initialTab?: 'config' | 'runs';
  initialScheduleId?: string | 'new';
  prefill?: OpenChatScheduleDialogDetail['prefill'];
  language: 'en' | 'zh';
  onStateMutated?: () => void;
}) {
  const zh = language === 'zh';
  const agentsMessages = useMemo(() => messages(language).agentsSettings, [language]);
  const allItems = useMemo(() => [...schedules, ...drafts], [drafts, schedules]);
  const [selectedId, setSelectedId] = useState<string | 'new'>('new');
  const [tab, setTab] = useState<'config' | 'runs'>(initialTab);
  const [scheduleMode, setScheduleMode] = useState<ChatScheduleMode>('watch');
  const [watchPrompt, setWatchPrompt] = useState('');
  const [watcherAgentId, setWatcherAgentId] = useState('');
  const [watcherModel, setWatcherModel] = useState('');
  const [prompt, setPrompt] = useState('');
  const [cadenceMode, setCadenceMode] = useState<'interval' | 'cron'>('interval');
  const [intervalValue, setIntervalValue] = useState('15');
  const [intervalUnit, setIntervalUnit] = useState<'minutes' | 'hours'>('minutes');
  const [cronExpr, setCronExpr] = useState('*/15 * * * *');
  const [stopCondition, setStopCondition] = useState('');
  const [busyPolicy, setBusyPolicy] = useState<ChatScheduleBusyPolicy>('skip');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [maxRuns, setMaxRuns] = useState(String(DEFAULT_CHAT_SCHEDULE_MAX_RUNS));
  const [expiresHours, setExpiresHours] = useState(String(DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS));
  const [expiresDirty, setExpiresDirty] = useState(false);
  const [maxFailures, setMaxFailures] = useState(String(DEFAULT_CHAT_SCHEDULE_MAX_FAILURES));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: agentsPayload, isLoading: agentsLoading } = useSWR(
    open ? 'chat-schedule-agents' : null,
    () => fetchChatAgents(),
    { revalidateOnFocus: false, dedupingInterval: 30_000 },
  );
  const { data: modelsList, isLoading: modelsLoading } = useSWR(
    open ? CONFIGURED_MODELS_SWR_KEY : null,
    () => fetchConfiguredModelsCached(),
    { revalidateOnFocus: false, dedupingInterval: 30_000 },
  );

  const nativeAgents = useMemo(
    () => (agentsPayload?.items ?? []).filter((agent) => !agent.execution),
    [agentsPayload?.items],
  );

  const schedule = useMemo(
    () => (selectedId === 'new' ? null : (allItems.find((item) => item.id === selectedId) ?? null)),
    [allItems, selectedId],
  );
  const selectedRuns = useMemo(
    () => (schedule ? runs.filter((run) => run.scheduleId === schedule.id) : []),
    [runs, schedule],
  );

  // Pick initial target item whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    if (initialScheduleId === 'new') {
      setSelectedId('new');
      return;
    }
    const targetId = initialScheduleId ?? prefill?.scheduleId;
    if (targetId && allItems.some((item) => item.id === targetId)) {
      setSelectedId(targetId);
      return;
    }
    if (allItems.length > 0 && !prefill) {
      setSelectedId(allItems[0].id);
      return;
    }
    setSelectedId('new');
  }, [open, initialScheduleId, initialTab, prefill]);

  // Hydrate form fields when switching selected item or opening with prefill.
  useEffect(() => {
    if (!open) return;
    setError(null);
    const activePrefill =
      prefill && (selectedId === 'new' || prefill.scheduleId === selectedId)
        ? prefill
        : undefined;
    const sourceMode: ChatScheduleMode = activePrefill?.mode ?? schedule?.mode ?? 'watch';
    const sourceWatch = activePrefill?.watchPrompt ?? schedule?.watchPrompt ?? '';
    const sourceAgent = activePrefill?.watcherAgentId ?? schedule?.watcherAgentId ?? '';
    const sourceModel = activePrefill?.watcherModel ?? schedule?.watcherModel ?? '';
    const sourcePrompt = activePrefill?.prompt ?? schedule?.prompt ?? '';
    const sourceRule = activePrefill?.schedule ?? schedule?.schedule;
    const sourceStop = activePrefill?.stopCondition ?? schedule?.stopCondition ?? '';
    const sourceBusyPolicy: ChatScheduleBusyPolicy = activePrefill?.busyPolicy ?? schedule?.busyPolicy ?? 'skip';
    const sourceMaxRuns = activePrefill?.maxRuns !== undefined ? activePrefill.maxRuns : schedule?.maxRuns;
    setScheduleMode(sourceMode);
    setWatchPrompt(sourceWatch);
    setWatcherAgentId(sourceAgent);
    setWatcherModel(sourceModel);
    setPrompt(sourcePrompt);
    setStopCondition(sourceStop);
    setBusyPolicy(sourceBusyPolicy);
    if (sourceRule?.kind === 'cron') {
      setCadenceMode('cron');
      setCronExpr(sourceRule.expr);
    } else {
      setCadenceMode('interval');
      const mins = sourceRule?.kind === 'interval' ? Math.max(1, Math.round(sourceRule.everyMs / 60_000)) : 15;
      if (mins >= 60 && mins % 60 === 0) {
        setIntervalUnit('hours');
        setIntervalValue(String(mins / 60));
      } else {
        setIntervalUnit('minutes');
        setIntervalValue(String(mins));
      }
    }
    const nextMaxRuns = sourceMaxRuns === null ? '' : String(sourceMaxRuns ?? DEFAULT_CHAT_SCHEDULE_MAX_RUNS);
    let nextExpires: string;
    if (activePrefill?.expiresInHours !== undefined) {
      nextExpires = activePrefill.expiresInHours === null ? '' : String(activePrefill.expiresInHours);
    } else if (schedule) {
      if (schedule.expiresAtMs == null) {
        nextExpires = '';
      } else {
        const remainingHours = Math.max(0.25, Math.round(((schedule.expiresAtMs - Date.now()) / 3_600_000) * 100) / 100);
        nextExpires = String(remainingHours);
      }
    } else {
      nextExpires = String(DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS);
    }
    const nextFailures = String(schedule?.maxConsecutiveFailures ?? DEFAULT_CHAT_SCHEDULE_MAX_FAILURES);
    setMaxRuns(nextMaxRuns);
    setExpiresHours(nextExpires);
    setExpiresDirty(false);
    setMaxFailures(nextFailures);
    const hasCustomAdvanced = Boolean(
      sourceAgent.trim()
      || sourceModel.trim()
      || sourceBusyPolicy !== 'skip'
      || nextMaxRuns !== String(DEFAULT_CHAT_SCHEDULE_MAX_RUNS)
      || nextExpires !== String(DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS)
      || nextFailures !== String(DEFAULT_CHAT_SCHEDULE_MAX_FAILURES),
    );
    setShowAdvanced(hasCustomAdvanced);
  }, [open, selectedId, prefill]);

  const buildRule = (): ChatScheduleRule | null => {
    if (cadenceMode === 'cron') {
      const expr = cronExpr.trim();
      if (!expr) {
        setError(zh ? '请填写 Cron 表达式' : 'Enter a cron expression');
        return null;
      }
      return { kind: 'cron', expr };
    }
    const numeric = Number(intervalValue);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setError(zh ? '请输入有效间隔（至少 1 分钟）' : 'Enter a valid interval (min 1m)');
      return null;
    }
    const everyMs = Math.round(numeric * (intervalUnit === 'hours' ? 60 : 1) * 60_000);
    if (everyMs < 60_000) {
      setError(zh ? '最小间隔为 1 分钟' : 'Minimum interval is 1 minute');
      return null;
    }
    return { kind: 'interval', everyMs };
  };

  const handleSave = async () => {
    if (saving) return;
    setError(null);
    const trimmedPrompt = prompt.trim();
    const trimmedWatch = watchPrompt.trim();
    const effectivePrompt = trimmedPrompt || trimmedWatch;
    if (!effectivePrompt) {
      setError(
        scheduleMode === 'watch'
          ? (zh ? '请填写检查内容或发送消息' : 'Enter a watch check or message')
          : (zh ? '请填写发送消息' : 'Enter a message to send'),
      );
      return;
    }
    const rule = buildRule();
    if (!rule) return;

    const parsedMaxRuns = maxRuns.trim() ? Number(maxRuns) : null;
    if (parsedMaxRuns !== null && (!Number.isInteger(parsedMaxRuns) || parsedMaxRuns < 1)) {
      setError(zh ? '次数上限需为正整数或留空' : 'Max checks must be a positive integer or blank');
      return;
    }
    const parsedExpires = expiresHours.trim() ? Number(expiresHours) : null;
    if (parsedExpires !== null && (!Number.isFinite(parsedExpires) || parsedExpires <= 0)) {
      setError(zh ? '有效期需为正数小时或留空' : 'TTL must be positive hours or blank');
      return;
    }
    const parsedFailures = Math.max(1, Math.min(20, Math.trunc(Number(maxFailures) || DEFAULT_CHAT_SCHEDULE_MAX_FAILURES)));

    setSaving(true);
    try {
      const normalizedWatch = scheduleMode === 'watch' ? (trimmedWatch || effectivePrompt) : null;
      const normalizedAgent = scheduleMode === 'watch' ? (watcherAgentId.trim() || null) : null;
      const normalizedModel = scheduleMode === 'watch' ? (watcherModel.trim() || null) : null;
      const draftIdToActivate =
        schedule?.status === 'draft'
          ? schedule.id
          : (selectedId === 'new' && prefill?.scheduleId ? prefill.scheduleId : null);
      if (draftIdToActivate) {
        await updateChatSchedule(conversationId, draftIdToActivate, {
          mode: scheduleMode,
          prompt: effectivePrompt,
          watchPrompt: normalizedWatch,
          watcherAgentId: normalizedAgent,
          watcherModel: normalizedModel,
          schedule: rule,
          stopCondition: stopCondition.trim() || null,
          busyPolicy,
          maxRuns: parsedMaxRuns,
          ...(expiresDirty ? { expiresInHours: parsedExpires } : {}),
          maxConsecutiveFailures: parsedFailures,
        });
        await activateChatScheduleDraft(conversationId, draftIdToActivate);
      } else if (schedule) {
        await updateChatSchedule(conversationId, schedule.id, {
          mode: scheduleMode,
          prompt: effectivePrompt,
          watchPrompt: normalizedWatch,
          watcherAgentId: normalizedAgent,
          watcherModel: normalizedModel,
          schedule: rule,
          stopCondition: stopCondition.trim() || null,
          busyPolicy,
          maxRuns: parsedMaxRuns,
          ...(expiresDirty ? { expiresInHours: parsedExpires } : {}),
          maxConsecutiveFailures: parsedFailures,
          status: 'active',
        });
      } else {
        await createChatSchedule(conversationId, {
          mode: scheduleMode,
          prompt: effectivePrompt,
          ...(normalizedWatch ? { watchPrompt: normalizedWatch } : {}),
          ...(normalizedAgent ? { watcherAgentId: normalizedAgent } : {}),
          ...(normalizedModel ? { watcherModel: normalizedModel } : {}),
          schedule: rule,
          ...(stopCondition.trim() ? { stopCondition: stopCondition.trim() } : {}),
          busyPolicy,
          maxRuns: parsedMaxRuns,
          expiresInHours: parsedExpires,
          maxConsecutiveFailures: parsedFailures,
        });
      }
      onStateMutated?.();
      showComposerNotification(
        'info',
        scheduleMode === 'watch'
          ? (zh ? '已开启跟进' : 'Watch enabled')
          : (zh ? '已开启定时发送' : 'Schedule enabled'),
      );
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '保存失败' : 'Failed to save'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!schedule || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      const remaining = allItems.filter((item) => item.id !== schedule.id);
      await deleteChatSchedule(conversationId, schedule.id);
      onStateMutated?.();
      showComposerNotification('info', zh ? '已删除定时跟进' : 'Schedule deleted');
      if (remaining.length > 0) {
        setSelectedId(remaining[0].id);
      } else {
        onOpenChange(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '删除失败' : 'Failed to delete'));
    } finally {
      setDeleting(false);
    }
  };

  const handleTogglePause = async () => {
    if (!schedule || saving) return;
    setSaving(true);
    setError(null);
    try {
      await updateChatSchedule(conversationId, schedule.id, {
        status: schedule.status === 'active' ? 'paused' : 'active',
      });
      onStateMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '操作失败' : 'Update failed'));
    } finally {
      setSaving(false);
    }
  };

  const chips = zh ? STOP_CHIPS_ZH : STOP_CHIPS_EN;
  const templates = zh ? STARTER_TEMPLATES_ZH : STARTER_TEMPLATES_EN;
  const activeMinutes = cadenceMode === 'interval' && intervalUnit === 'minutes' ? Number(intervalValue) : null;
  const isWatch = scheduleMode === 'watch';
  const showStarterTemplates = selectedId === 'new' && !prefill?.scheduleId && !watchPrompt.trim() && !prompt.trim();

  const applyStarterTemplate = (tpl: ScheduleStarterTemplate) => {
    setScheduleMode(tpl.mode);
    setCadenceMode('interval');
    if (tpl.intervalMinutes >= 60 && tpl.intervalMinutes % 60 === 0) {
      setIntervalUnit('hours');
      setIntervalValue(String(tpl.intervalMinutes / 60));
    } else {
      setIntervalUnit('minutes');
      setIntervalValue(String(tpl.intervalMinutes));
    }
    setWatchPrompt(tpl.watchPrompt);
    setPrompt(tpl.prompt);
    setStopCondition(tpl.stopCondition);
    setError(null);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[140] bg-black/45 backdrop-blur-[1px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-[145] flex h-[min(84vh,640px)] w-[min(94vw,880px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-popover outline-none"
        >
          {/* Compact Single-Row Header */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-edge-subtle px-6 py-4">
            <div className="flex items-center gap-2">
              <Clock className="size-4 text-accent-fg" aria-hidden />
              <Dialog.Title className="text-[15px] font-semibold tracking-tight text-fg">
                {zh ? '定时跟进' : 'Scheduled Watch'}
              </Dialog.Title>
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg bg-surface-grouped p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setTab('config')}
                  className={cn(
                    'rounded-md px-2.5 py-1 font-medium transition-colors',
                    tab === 'config'
                      ? 'bg-surface-panel text-fg shadow-xs'
                      : 'text-fg-muted hover:text-fg',
                  )}
                >
                  {zh ? '配置' : 'Setup'}
                </button>
                <button
                  type="button"
                  onClick={() => setTab('runs')}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors',
                    tab === 'runs'
                      ? 'bg-surface-panel text-fg shadow-xs'
                      : 'text-fg-muted hover:text-fg',
                  )}
                >
                  <span>{zh ? '记录' : 'Log'}</span>
                  {selectedRuns.length > 0 ? (
                    <span className="text-[10px] text-fg-subtle">{selectedRuns.length}</span>
                  ) : null}
                </button>
              </div>

              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={zh ? '关闭' : 'Close'}
                  className="inline-flex size-7 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                >
                  <X className="size-4" />
                </button>
              </Dialog.Close>
            </div>
          </div>

          {/* Multi-schedule selector strip */}
          {allItems.length > 0 ? (
            <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-edge-subtle bg-surface-grouped/40 px-6 py-2">
              {allItems.map((item) => {
                const isSelected = selectedId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedId(item.id)}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors',
                      isSelected
                        ? 'border-accent/50 bg-surface-panel font-medium text-fg shadow-xs'
                        : 'border-transparent bg-transparent text-fg-muted hover:bg-surface-hover hover:text-fg',
                    )}
                  >
                    <span
                      className={cn(
                        'size-1.5 shrink-0 rounded-full',
                        item.status === 'active'
                          ? 'bg-emerald-500'
                          : item.status === 'draft'
                            ? 'bg-accent'
                            : 'bg-fg-subtle',
                      )}
                      aria-hidden
                    />
                    <span className="max-w-[140px] truncate">{scheduleShortTitle(item)}</span>
                    <span className="text-[10px] text-fg-subtle">
                      {formatScheduleCadence(item.schedule, language)}
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  setSelectedId('new');
                  setTab('config');
                }}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors',
                  selectedId === 'new'
                    ? 'border-accent/50 bg-accent-soft font-medium text-accent-fg'
                    : 'border-dashed border-edge text-fg-muted hover:border-edge-strong hover:bg-surface-hover hover:text-fg',
                )}
              >
                <Plus className="size-3" aria-hidden />
                <span>{zh ? '新增跟进' : 'Add'}</span>
              </button>
            </div>
          ) : null}

          {/* Body */}
          {tab === 'config' ? (
            <div className="min-h-0 flex-1 overflow-y-auto md:flex md:overflow-hidden">
              {/* Left Main Canvas: Stepper Workflow */}
              <div className="min-w-0 flex-1 px-6 py-5 md:overflow-y-auto">
                {showStarterTemplates ? (
                  <div className="mb-4 rounded-xl border border-edge-subtle bg-surface-grouped/40 px-3.5 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-fg-muted">
                        {zh ? '快速套用模板' : 'Start from a template'}
                      </span>
                      <span className="text-[11px] text-fg-subtle">
                        {zh ? '也可直接对话或输入 /watch 自动生成' : 'Or ask in chat / type /watch to auto-fill'}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {templates.map((tpl) => (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => applyStarterTemplate(tpl)}
                          className="rounded-lg border border-edge bg-surface-panel px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:border-edge-strong hover:bg-surface-hover hover:text-fg"
                        >
                          {tpl.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="space-y-0">
                  {isWatch ? (
                    <div className="flex gap-3">
                      <div className="flex w-5 shrink-0 flex-col items-center">
                        <span className="mt-0.5 inline-flex size-5 items-center justify-center rounded-full bg-surface-grouped text-[11px] font-semibold text-fg-muted">
                          1
                        </span>
                        <span className="my-1.5 w-px flex-1 bg-edge-subtle" aria-hidden />
                      </div>
                      <div className="min-w-0 flex-1 pb-4">
                        <ScheduleSkillPromptInput
                          value={watchPrompt}
                          onChange={setWatchPrompt}
                          conversationId={conversationId}
                          agentId={watcherAgentId || currentAgentId}
                          language={language}
                          minRows={4}
                          ariaLabel={zh ? '后台检查内容' : 'Background check instruction'}
                          placeholder={zh
                            ? '描述后台要检查的目标与变化条件（输入 / 可选技能）'
                            : 'Describe what to inspect in the background (type / for skills)'}
                          headerLeft={(
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[13px] font-medium text-fg">
                                {zh ? '后台检查' : 'Background check'}
                              </span>
                              <span className="text-[11px] text-fg-subtle">
                                {zh ? '静默执行，不打扰对话' : 'Quiet check'}
                              </span>
                            </div>
                          )}
                        />
                      </div>
                    </div>
                  ) : null}

                  <div className="flex gap-3">
                    <div className="flex w-5 shrink-0 flex-col items-center">
                      <span className="mt-0.5 inline-flex size-5 items-center justify-center rounded-full bg-surface-grouped text-[11px] font-semibold text-fg-muted">
                        {isWatch ? '2' : '1'}
                      </span>
                      <span className="my-1.5 w-px flex-1 bg-edge-subtle" aria-hidden />
                    </div>
                    <div className="min-w-0 flex-1 pb-4">
                      <ScheduleSkillPromptInput
                        value={prompt}
                        onChange={setPrompt}
                        conversationId={conversationId}
                        agentId={currentAgentId}
                        language={language}
                        minRows={4}
                        ariaLabel={zh ? '发送给对话的消息' : 'Message to send to chat'}
                        placeholder={zh
                          ? '发现变化后要发送给当前对话的处理指令（输入 / 可选技能）'
                          : 'Message to send to this chat when triggered (type / for skills)'}
                        headerLeft={(
                          <span className="block text-[13px] font-medium text-fg">
                            {isWatch ? (zh ? '有变化时发送' : 'When changed, send') : (zh ? '定时发送消息' : 'Message to send')}
                          </span>
                        )}
                      />
                    </div>
                  </div>

                  <div className="flex gap-3">
                    <div className="flex w-5 shrink-0 flex-col items-center">
                      <span className="mt-0.5 inline-flex size-5 items-center justify-center rounded-full bg-surface-grouped text-[11px] font-semibold text-fg-muted">
                        {isWatch ? '3' : '2'}
                      </span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <label htmlFor="chat-schedule-stop-condition" className="text-[13px] font-medium text-fg">
                          {zh ? '自动停止' : 'Auto-stop'}
                        </label>
                        <span className="text-[11px] text-fg-subtle">
                          {zh ? '可选' : 'Optional'}
                        </span>
                      </div>
                      <textarea
                        id="chat-schedule-stop-condition"
                        rows={2}
                        value={stopCondition}
                        onChange={(e) => setStopCondition(e.target.value)}
                        placeholder={zh ? '满足什么条件后自动结束跟进' : 'Condition to automatically stop watching'}
                        className="w-full resize-none rounded-xl border border-edge bg-surface-panel px-3.5 py-2 text-[13px] leading-[1.6] text-fg placeholder:text-fg-subtle transition-[border-color,box-shadow] focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
                      />
                      {!stopCondition.trim() ? (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {chips.map((chip) => (
                            <button
                              key={chip.label}
                              type="button"
                              onClick={() => setStopCondition(chip.value)}
                              className="rounded-md border border-edge-subtle bg-surface-grouped/70 px-2 py-0.5 text-[11px] text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                            >
                              {chip.label}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>

                {error ? (
                  <p role="alert" className="mt-4 text-xs text-danger">
                    {error}
                  </p>
                ) : null}
              </div>

              {/* Right Inspector Rail: Execution Settings */}
              <aside className="w-full shrink-0 space-y-5 border-t border-edge-subtle bg-surface-grouped/45 px-5 py-5 md:w-[292px] md:overflow-y-auto md:border-l md:border-t-0">
                {/* Mode */}
                <div>
                  <span className="mb-2 block text-xs font-medium text-fg">
                    {zh ? '运行模式' : 'Mode'}
                  </span>
                  <div className="grid grid-cols-2 rounded-lg bg-surface-grouped p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setScheduleMode('watch')}
                      className={cn(
                        'rounded-md py-1.5 font-medium transition-colors',
                        isWatch
                          ? 'bg-surface-panel text-fg shadow-xs'
                          : 'text-fg-muted hover:text-fg',
                      )}
                    >
                      {zh ? '跟进' : 'Sidecar Watch'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setScheduleMode('direct')}
                      className={cn(
                        'rounded-md py-1.5 font-medium transition-colors',
                        !isWatch
                          ? 'bg-surface-panel text-fg shadow-xs'
                          : 'text-fg-muted hover:text-fg',
                      )}
                    >
                      {zh ? '定时直发' : 'Direct Send'}
                    </button>
                  </div>
                  <p className="mt-1.5 text-[11px] text-fg-subtle">
                    {isWatch
                      ? (zh ? '有变化时才通知当前对话' : 'Messages chat only on changes')
                      : (zh ? '到点直接发送给当前对话' : 'Sends directly on each tick')}
                  </p>
                </div>

                {/* Cadence */}
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-fg">
                      {zh ? '检查频率' : 'Cadence'}
                    </span>
                    <div className="inline-flex rounded-md bg-surface-grouped p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setCadenceMode('interval')}
                        className={cn(
                          'rounded px-2 py-0.5 transition-colors',
                          cadenceMode === 'interval' ? 'bg-surface-panel font-medium text-fg' : 'text-fg-muted hover:text-fg',
                        )}
                      >
                        {zh ? '间隔' : 'Interval'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCadenceMode('cron')}
                        className={cn(
                          'rounded px-2 py-0.5 transition-colors',
                          cadenceMode === 'cron' ? 'bg-surface-panel font-medium text-fg' : 'text-fg-muted hover:text-fg',
                        )}
                      >
                        Cron
                      </button>
                    </div>
                  </div>

                  {cadenceMode === 'interval' ? (
                    <div className="space-y-2">
                      <div className="grid grid-cols-5 gap-1">
                        {INTERVAL_PRESETS.map((mins) => {
                          const selected = activeMinutes === mins;
                          return (
                            <button
                              key={mins}
                              type="button"
                              onClick={() => {
                                setIntervalUnit('minutes');
                                setIntervalValue(String(mins));
                              }}
                              className={cn(
                                'h-7 rounded-lg border text-xs transition-colors',
                                selected
                                  ? 'border-accent bg-accent-soft font-medium text-accent-fg'
                                  : 'border-edge bg-surface-panel text-fg-muted hover:bg-surface-hover hover:text-fg',
                              )}
                            >
                              {mins === 60 ? '1h' : `${mins}m`}
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          max={intervalUnit === 'hours' ? 168 : 10080}
                          value={intervalValue}
                          onChange={(e) => setIntervalValue(e.target.value)}
                          aria-label={zh ? '自定义间隔数值' : 'Custom interval value'}
                          className="h-9 min-w-0 flex-1 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs text-fg focus:border-accent focus:outline-none"
                        />
                        <div className="w-24 shrink-0">
                          <Select
                            value={intervalUnit}
                            onChange={(e) => setIntervalUnit(e.target.value as 'minutes' | 'hours')}
                            aria-label={zh ? '时间单位' : 'Interval unit'}
                          >
                            <SelectOption value="minutes">{zh ? '分钟' : 'min'}</SelectOption>
                            <SelectOption value="hours">{zh ? '小时' : 'hr'}</SelectOption>
                          </Select>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <input
                      type="text"
                      value={cronExpr}
                      onChange={(e) => setCronExpr(e.target.value)}
                      placeholder="*/15 * * * *"
                      className="h-9 w-full rounded-lg border border-edge bg-surface-panel px-3 font-mono text-xs text-fg focus:border-accent focus:outline-none"
                    />
                  )}
                </div>

                {/* Advanced Settings Disclosure (Watcher Agent/Model + Guardrails) */}
                <div className="border-t border-edge-subtle pt-4">
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="flex w-full items-center justify-between text-xs text-fg-muted hover:text-fg"
                  >
                    <span className="inline-flex items-center gap-1 font-medium text-fg">
                      {showAdvanced ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                      {zh ? '高级设置' : 'Advanced'}
                    </span>
                  </button>
                  <p className="mt-1 pl-4 text-[11px] text-fg-subtle">
                    {zh
                      ? `${busyPolicy === 'queue' ? '忙碌排队' : '忙碌跳过'} · ${maxRuns || '不限'} 次 · ${expiresHours ? `${expiresHours}h` : '不过期'}`
                      : `${busyPolicy === 'queue' ? 'Queue busy' : 'Skip busy'} · ${maxRuns || '∞'}× · ${expiresHours ? `${expiresHours}h` : 'No TTL'}`}
                  </p>
                  {showAdvanced ? (
                    <div className="mt-3 space-y-3 pl-1">
                      <div>
                        <span className="mb-1 block text-[11px] text-fg-subtle">
                          {zh ? '对话忙碌时' : 'When chat is busy'}
                        </span>
                        <div className="grid grid-cols-2 rounded-lg bg-surface-grouped p-0.5 text-xs">
                          <button
                            type="button"
                            onClick={() => setBusyPolicy('skip')}
                            className={cn(
                              'rounded-md py-1 font-medium transition-colors',
                              busyPolicy === 'skip'
                                ? 'bg-surface-panel text-fg shadow-xs'
                                : 'text-fg-muted hover:text-fg',
                            )}
                          >
                            {zh ? '跳过本轮' : 'Skip'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setBusyPolicy('queue')}
                            className={cn(
                              'rounded-md py-1 font-medium transition-colors',
                              busyPolicy === 'queue'
                                ? 'bg-surface-panel text-fg shadow-xs'
                                : 'text-fg-muted hover:text-fg',
                            )}
                          >
                            {zh ? '排队等待' : 'Queue'}
                          </button>
                        </div>
                      </div>
                      {isWatch ? (
                        <div className="space-y-2.5">
                          <div>
                            <span className="mb-1 block text-[11px] text-fg-subtle">
                              {zh ? '检查助手' : 'Watcher Agent'}
                            </span>
                            {agentsLoading && nativeAgents.length === 0 ? (
                              <Skeleton className="h-9 w-full rounded-lg" />
                            ) : (
                              <Select
                                value={watcherAgentId}
                                onChange={(e) => setWatcherAgentId(e.target.value)}
                                aria-label={zh ? '检查助手' : 'Watcher Agent'}
                              >
                                <SelectOption value="">{zh ? '默认' : 'Default'}</SelectOption>
                                {nativeAgents.map((agent) => (
                                  <SelectOption key={agent.id} value={agent.id}>
                                    {agentListDisplayName(agent, agentsMessages)}
                                  </SelectOption>
                                ))}
                              </Select>
                            )}
                          </div>
                          <div>
                            <span className="mb-1 block text-[11px] text-fg-subtle">
                              {zh ? '检查模型' : 'Watcher Model'}
                            </span>
                            {modelsLoading && (!modelsList || modelsList.length === 0) ? (
                              <Skeleton className="h-9 w-full rounded-lg" />
                            ) : (
                              <Select
                                value={watcherModel}
                                onChange={(e) => setWatcherModel(e.target.value)}
                                aria-label={zh ? '检查模型' : 'Watcher Model'}
                              >
                                <SelectOption value="">{zh ? '默认后台模型' : 'Default background'}</SelectOption>
                                {(modelsList ?? []).map((model) => {
                                  const ref = model.id.includes('/') ? model.id : `${model.provider}/${model.id}`;
                                  const label = modelDisplayName(model, language) || model.id;
                                  return (
                                    <SelectOption key={ref} value={ref}>
                                      {label}
                                    </SelectOption>
                                  );
                                })}
                              </Select>
                            )}
                          </div>
                        </div>
                      ) : null}
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="mb-1 block text-[11px] text-fg-subtle">
                            {zh ? '最多执行次数' : 'Max runs'}
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={1000}
                            value={maxRuns}
                            onChange={(e) => setMaxRuns(e.target.value)}
                            placeholder={zh ? '不限' : 'Unlimited'}
                            className="h-8 w-full rounded-lg border border-edge bg-surface-panel px-2.5 text-xs text-fg focus:border-accent focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] text-fg-subtle">
                            {zh ? '有效期（小时）' : 'Expires (h)'}
                          </label>
                          <input
                            type="number"
                            min={0.25}
                            step="any"
                            max={720}
                            value={expiresHours}
                            onChange={(e) => {
                              setExpiresHours(e.target.value);
                              setExpiresDirty(true);
                            }}
                            placeholder={zh ? '不过期' : 'Never'}
                            className="h-8 w-full rounded-lg border border-edge bg-surface-panel px-2.5 text-xs text-fg focus:border-accent focus:outline-none"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-fg-subtle">
                          {zh ? '连续失败暂停' : 'Pause after failures'}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={20}
                          value={maxFailures}
                          onChange={(e) => setMaxFailures(e.target.value)}
                          className="h-8 w-full rounded-lg border border-edge bg-surface-panel px-2.5 text-xs text-fg focus:border-accent focus:outline-none"
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              </aside>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              <div className="space-y-3">
                {schedule ? (
                  <div className="rounded-xl bg-surface-grouped px-3.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-fg">
                        {schedule.mode === 'watch' ? (zh ? '跟进' : 'Sidecar Watch') : (zh ? '定时直发' : 'Direct')}
                        {' · '}
                        {formatScheduleCadence(schedule.schedule, language)}
                      </span>
                      <span className="text-fg-subtle">
                        {zh
                          ? `${schedule.runCount} 次检查 · ${schedule.skipCount} 次跳过`
                          : `${schedule.runCount} checks · ${schedule.skipCount} skipped`}
                      </span>
                    </div>
                    {schedule.watcherState ? (
                      <p className="mt-2 truncate border-t border-edge-subtle pt-2 text-[11px] text-fg-muted" title={schedule.watcherState}>
                        {formatWatcherStateSummary(schedule.watcherState)}
                      </p>
                    ) : null}
                    {schedule.stoppedReason ? (
                      <p className="mt-1.5 text-[11px] text-fg-muted">
                        {schedule.stoppedReason}
                        {schedule.stoppedEvidence ? ` · ${schedule.stoppedEvidence}` : ''}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {selectedRuns.length === 0 ? (
                  <div className="py-16 text-center text-xs text-fg-subtle">
                    {zh ? '暂无记录' : 'No checks yet'}
                  </div>
                ) : (
                  <ul className="space-y-1.5">
                    {selectedRuns.map((run) => (
                      <li
                        key={run.id}
                        className="rounded-xl bg-surface-grouped px-3 py-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            {run.status === 'succeeded' ? (
                              <CheckCircle2 className="size-3.5 text-emerald-500" aria-hidden />
                            ) : run.status === 'noop' ? (
                              <MinusCircle className="size-3.5 text-fg-subtle" aria-hidden />
                            ) : run.status === 'skipped' ? (
                              <SkipForward className="size-3.5 text-amber-500" aria-hidden />
                            ) : run.status === 'failed' ? (
                              <AlertCircle className="size-3.5 text-danger" aria-hidden />
                            ) : (
                              <Clock className="size-3.5 text-accent-fg" aria-hidden />
                            )}
                            <span className="font-medium text-fg">#{run.roundNumber}</span>
                            <span className="rounded bg-surface-panel px-1.5 py-0.5 text-[10px] text-fg-muted">
                              {run.status === 'noop'
                                ? (zh ? '无变化' : 'No change')
                                : run.status === 'skipped'
                                  ? (zh ? '忙碌跳过' : 'Skipped')
                                  : run.status === 'succeeded'
                                    ? (run.decision === 'stop'
                                      ? (zh ? '已停止' : 'Stopped')
                                      : (zh ? '已派发' : 'Dispatched'))
                                    : run.status === 'running'
                                      ? (zh ? '执行中' : 'Running')
                                      : run.status === 'cancelled'
                                        ? (zh ? '已取消' : 'Cancelled')
                                        : (zh ? '失败' : 'Failed')}
                            </span>
                          </div>
                          <span className="text-[11px] text-fg-subtle">
                            {formatScheduleTimeShort(run.triggeredAtMs, language)}
                          </span>
                        </div>
                        {run.watcherSummary ? (
                          <p className="mt-1 text-[11px] text-fg-muted">{run.watcherSummary}</p>
                        ) : null}
                        {run.status === 'skipped' ? (
                          <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                            {formatSkipReason(run.skipReason, language)}
                          </p>
                        ) : null}
                        {run.stopReason ? (
                          <p className="mt-1 text-[11px] text-fg-muted">
                            {run.stopReason}
                            {run.stopEvidence ? ` · ${run.stopEvidence}` : ''}
                          </p>
                        ) : null}
                        {run.error ? (
                          <p className="mt-1 text-[11px] text-danger">{run.error}</p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {/* Minimal Fixed Footer */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-edge-subtle px-6 py-3.5">
            <div className="flex items-center gap-1.5">
              {schedule ? (
                <>
                  <Button
                    variant="ghost"
                    className="h-8 gap-1 px-2 text-xs text-danger hover:bg-danger/10 hover:text-danger"
                    disabled={deleting || saving}
                    onClick={() => void handleDelete()}
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                    {zh ? '删除' : 'Delete'}
                  </Button>
                  {schedule.status === 'active' || schedule.status === 'paused' ? (
                    <Button
                      variant="ghost"
                      className="h-8 gap-1 px-2 text-xs"
                      disabled={saving || deleting}
                      onClick={() => void handleTogglePause()}
                    >
                      {schedule.status === 'active'
                        ? <><Pause className="size-3.5" aria-hidden />{zh ? '暂停' : 'Pause'}</>
                        : <><Play className="size-3.5" aria-hidden />{zh ? '继续' : 'Resume'}</>}
                    </Button>
                  ) : null}
                </>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" className="h-8 px-3 text-xs" onClick={() => onOpenChange(false)}>
                {zh ? '取消' : 'Cancel'}
              </Button>
              {tab === 'config' ? (
                <Button
                  variant="primary"
                  className="h-8 px-3.5 text-xs"
                  disabled={saving || deleting}
                  onClick={() => void handleSave()}
                >
                  {saving
                    ? (zh ? '保存中…' : 'Saving…')
                    : schedule && (schedule.status === 'active' || schedule.status === 'paused')
                      ? (zh ? '保存' : 'Save')
                      : (zh ? '开启' : 'Enable')}
                </Button>
              ) : null}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
