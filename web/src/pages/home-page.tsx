import * as Dialog from '@radix-ui/react-dialog';
import type {
  HomeAction,
  HomeCapabilityPreflight,
  HomeDelivery,
  HomeOpportunity,
  HomeOpportunityActionRequest,
  HomeOpportunityFeedbackRequest,
  HomeWorkbenchItem,
} from '@xopcai/gateway-contract';
import { ArrowRight, CalendarClock, Check, ChevronRight, CircleAlert, CirclePause, Inbox, ListTodo, MessageSquare, PanelsTopLeft, Plus, Search, Sparkles, X } from 'lucide-react';
import {
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';


import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { TodayAgendaCard } from '@/features/calendar/today-agenda-card';
import { HomeSpaceGlances } from '@/features/local-apps/home-space-glances';
import { HomeStarterCapsules } from '@/features/disclosure/home-starter-capsules';
import { MAX_CHAT_ATTACHMENTS } from '@/features/chat/attachments/attachment-utils';
import { collectClipboardFiles } from '@/features/chat/composer/composer-clipboard';
import { appendTranscriptToDraft } from '@/features/chat/composer/append-transcript-to-draft';
import { createComposerPayloadHandoff } from '@/features/chat/composer/composer-payload-handoff';
import { useComposerAttachments } from '@/features/chat/composer/use-composer-attachments';
import { useRealtimeVoice } from '@/features/voice/realtime/use-realtime-voice';
import { ChatAgentSelector } from '@/features/chat/agent-selection/chat-agent-selector';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import {
  readNewSessionPreferences,
  rememberSelectedAgent,
} from '@/features/chat/session/new-session-preferences';
import { newChatAutoSendHref } from '@/features/chat/session/composer-handoff-params';
import { probeExternalAgentRuntime } from '@/features/settings/agents-admin-api';
import {
  useExternalRuntimesFast,
  useQuickConnectExternalRuntime,
} from '@/features/settings/agents/use-external-runtimes-discovery';
import type { ExternalAgentKind } from '@/features/settings/types/agent-gateway';
import { useGatewayStore } from '@/stores/gateway-store';
import {
  acknowledgeWorkAttention,
  actOnHomeOpportunity,
  refreshHomeAdvisor,
  respondToWorkDecision,
  retryWorkAttention,
  submitHomeOpportunityFeedback,
  undoHomeOpportunityFeedback,
  type TaskDetail,
} from '@/features/tasks/home-api';
import { ProactiveInboxCard } from '@/features/proactive/proactive-inbox-card';
import { useProactiveInbox } from '@/features/proactive/use-proactive-inbox';
import { useHomeSnapshot } from '@/features/tasks/use-home-snapshot';
import { HomeQuickComposer } from '@/features/tasks/home-quick-composer';
import { HomeAdvisorCard, type HomeAdvisorReceipt } from '@/features/tasks/home-advisor-card';
import { HomeObservationCard } from '@/features/tasks/home-observation-card';
import { HomeAdvisorHistoryDialog } from '@/features/tasks/home-advisor-history-dialog';
import { HomeAdvisorStatusControl, type HomeAdvisorStatusCopy } from '@/features/tasks/home-advisor-status-control';
import { modalizeTaskDetailHref, WORK_TASK_REVIEW_PARAM } from '@/features/tasks/task-detail-route';
import { HomeDeliveriesDialog, HomeDeliveryRow } from '@/features/tasks/home-deliveries';
import { currentTaskReceipt } from '@/features/tasks/task-detail-summary';
import { HomeTaskReview } from '@/features/tasks/home-task-review';
import { HomeWorkbenchLayout, type WorkbenchCard } from '@/features/tasks/home-workbench-layout';
import { EveningDelegationCard } from '@/features/tasks/evening-delegation-card';
import { OutboxBatchBar } from '@/features/tasks/outbox-batch-bar';
import {
  OvernightDeliveriesStrip,
  OvernightDeliveryPackDialog,
} from '@/features/tasks/overnight-delivery-pack-dialog';
import { WorkbenchDialog } from '@/features/tasks/workbench-dialog';
import { retryHomeTask, taskRetryMessage } from '@/features/tasks/home-task-actions';
import { taskCopy } from '@/features/tasks/task-copy';
import { taskTextForDisplay } from '@/features/tasks/task-result-presentation';
import {
  type VoiceInputShortcutTarget,
  VOICE_INPUT_CANCEL_EVENT,
  VOICE_INPUT_TOGGLE_EVENT,
} from '@/features/voice/voice-input-shortcut-events';
import { messages } from '@/i18n/messages';
import { formatMediumDateTime } from '@/lib/date-formatters';
import { WORK_PATH } from '@/navigation/product-navigation';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

function interpolate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values[key] ?? ''));
}

const READ_DELIVERIES_KEY = 'xopc-home-read-deliveries';
const workPanel = 'min-w-0 rounded-xl bg-surface-panel';
const sectionTitle = 'text-base font-semibold tracking-tight text-fg';
const workColumns = '@min-[54rem]/workbench:grid-cols-[minmax(0,1fr)_minmax(19rem,0.57fr)]';

function loadReadDeliveries(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(READ_DELIVERIES_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string').slice(0, 300) : [];
  } catch {
    return [];
  }
}

function HomeSkeleton() {
  return (
    <div className={`grid items-start gap-6 ${workColumns}`} aria-busy>
      <div className="space-y-6">
        <Skeleton className="h-56 rounded-xl" />
        <div className="space-y-3">
          <Skeleton className="h-5 w-28 rounded-md" />
          <Skeleton className="h-24 rounded-xl" />
        </div>
      </div>
      <Skeleton className="h-44 rounded-xl" />
    </div>
  );
}

type HomeActionRunner = (action: HomeAction, itemId: string) => Promise<boolean>;
type OpenTaskReview = (taskId: string, trigger: HTMLButtonElement) => void;

function workbenchTaskId(item: HomeWorkbenchItem): string | undefined {
  if (item.primaryAction?.type === 'task_review' || item.primaryAction?.type === 'retry_task') {
    return item.primaryAction.taskId;
  }
  const action = item.openAction ?? item.primaryAction;
  const match = action?.type === 'open' ? /^\/tasks\/([^/?#]+)/.exec(action.href) : null;
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function DecisionCard({
  item,
  busy,
  primary,
  dueLabel,
  failureLabel,
  locale,
  onAction,
  onOpenReview,
  actionError,
}: {
  item: HomeWorkbenchItem;
  busy: boolean;
  primary: boolean;
  dueLabel: string;
  failureLabel: string;
  locale: 'en' | 'zh';
  onAction: HomeActionRunner;
  onOpenReview: OpenTaskReview;
  actionError?: string | null;
}) {
  const reviewTaskId = workbenchTaskId(item);
  const [scopeOpen, setScopeOpen] = useState(false);
  const work = messages(locale).projectsPage.home.workbench;
  const authorization = item.primaryAction?.type === 'connector_decision';
  const due = item.dueAt !== undefined ? `${dueLabel} ${formatMediumDateTime(item.dueAt, locale)}` : null;
  const subtitle = [item.projectName, authorization ? item.summary.split('\n')[0] : taskTextForDisplay(item.summary, locale)].filter(Boolean).join(' · ');
  const opensReview = Boolean(reviewTaskId && (item.primaryAction?.type === 'task_review' || item.primaryAction?.type === 'open'));
  const decideAuthorization = async (action: HomeAction) => {
    if (await onAction(action, item.id)) setScopeOpen(false);
  };
  return (
    <article className="px-4 py-3.5 sm:px-5 sm:py-4" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-52">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            {item.openAction ? (
              <button type="button" className="touch-target min-w-0 break-words rounded-sm text-left text-sm font-semibold text-fg hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" onClick={() => onAction(item.openAction!, item.id)}>{item.title}</button>
            ) : <span className="break-words text-sm font-semibold text-fg">{item.title}</span>}
            {item.unreadFollowUp ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-accent-soft px-1.5 py-0.5 text-xs font-medium text-accent-fg">
                <span className="size-1.5 rounded-full bg-accent" aria-hidden />
                {locale === 'zh' ? '约定提醒' : 'Follow-up alert'}
              </span>
            ) : null}
            {due || item.kind === 'failure' ? <span className="rounded-md bg-warning-soft px-1.5 py-0.5 text-xs text-fg-muted">{due ?? failureLabel}</span> : null}
          </div>
          <p className="mt-1 line-clamp-2 break-words text-xs leading-5 text-fg-muted">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {reviewTaskId && item.primaryAction?.type === 'retry_task' ? (
            <Button variant="ghost" className="min-h-9 px-2 text-xs" aria-haspopup="dialog" onClick={(event) => onOpenReview(reviewTaskId, event.currentTarget)}>{locale === 'zh' ? '查看结果与依据' : 'View result and evidence'}</Button>
          ) : null}
          {item.primaryAction ? (
            <Button
              type="button"
              variant={primary ? 'primary' : 'tonal'}
              className="min-h-9 shrink-0 rounded-lg px-3 text-xs sm:shadow-none"
              disabled={busy}
              aria-haspopup={authorization || opensReview ? 'dialog' : undefined}
              onClick={(event) => {
                if (authorization) setScopeOpen(true);
                else if (opensReview && reviewTaskId) onOpenReview(reviewTaskId, event.currentTarget);
                else void onAction(item.primaryAction!, item.id);
              }}
            >
              {authorization ? work.viewScope : item.primaryAction.label}
            </Button>
          ) : null}
        </div>
      </div>
      {authorization ? (
        <WorkbenchDialog
          title={work.viewScope}
          subtitle={item.title}
          open={scopeOpen}
          onOpenChange={setScopeOpen}
          busy={busy}
          size="compact"
          footer={<div className="flex flex-wrap justify-end gap-2">
            {item.secondaryActions.map((action) => <Button key={action.label} disabled={busy} onClick={() => void decideAuthorization(action)}>{action.label}</Button>)}
            <Button variant="primary" disabled={busy} onClick={() => void decideAuthorization(item.primaryAction!)}>{item.primaryAction?.label}</Button>
          </div>}
        >
          <p className="whitespace-pre-wrap break-words text-sm text-fg-muted">{item.summary}</p>
          {actionError ? <p role="alert" className="mt-3 text-sm text-danger">{actionError}</p> : null}
        </WorkbenchDialog>
      ) : null}
      {!authorization && !opensReview && item.secondaryActions.length ? (
        <div className="mt-1 flex flex-wrap gap-1">
          {item.secondaryActions.filter((action) => action.type !== 'open').map((action) => (
            <Button key={action.label} variant="ghost" disabled={busy} onClick={() => void onAction(action, item.id)}>{action.label}</Button>
          ))}
        </div>
      ) : null}
    </article>
  );
}

function BackgroundRow({ item, onAction, language, onOpenReview }: { item: HomeWorkbenchItem; onAction: HomeActionRunner; language: 'zh' | 'en'; onOpenReview: OpenTaskReview }) {
  const taskId = workbenchTaskId(item);
  const icon = item.kind === 'scheduled'
    ? <CalendarClock className="size-4" aria-hidden />
    : item.backgroundState === 'paused' ? <CirclePause className="size-4" aria-hidden />
      : <span className="size-1.5 rounded-full bg-fg-subtle" aria-hidden />;
  return (
    <button
      type="button"
      className="group flex min-h-12 w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left motion-safe:transition-colors enabled:hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
      disabled={!item.openAction}
      aria-haspopup={taskId ? 'dialog' : undefined}
      onClick={(event) => taskId ? onOpenReview(taskId, event.currentTarget) : item.openAction && void onAction(item.openAction, item.id)}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-inset text-fg-muted">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block line-clamp-2 break-words text-sm font-medium text-fg">{item.title}</span>
        {item.kind === 'scheduled' ? <time className="block text-xs text-fg-muted" dateTime={new Date(item.updatedAt).toISOString()}>{formatMediumDateTime(item.updatedAt, language)}</time>
          : <span className="block truncate text-xs text-fg-muted">{taskTextForDisplay(item.summary, language)}</span>}
      </span>
      {item.openAction ? (
        <span className="flex max-w-[35%] shrink-0 items-center gap-1 text-right text-xs leading-4 text-fg-muted group-hover:text-fg">
          <span>{item.openAction.label}</span>
          <ChevronRight className="size-3.5 shrink-0" aria-hidden />
        </span>
      ) : null}
    </button>
  );
}

export function HomePage() {
  const language = useLocaleStore((state) => state.language);
  const msg = messages(language);
  const t = msg.projectsPage;
  const copy = taskCopy(language);
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const reviewTaskId = searchParams.get(WORK_TASK_REVIEW_PARAM);
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const openTaskReview: OpenTaskReview = (taskId, trigger) => {
    reviewTrigger.current = trigger;
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set(WORK_TASK_REVIEW_PARAM, taskId);
      return next;
    });
  };
  const closeTaskReview = () => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete(WORK_TASK_REVIEW_PARAM);
      return next;
    }, { replace: true });
  };
  const setPageHeader = usePageHeaderStore((state) => state.setPageHeader);
  const clearPageHeader = usePageHeaderStore((state) => state.clearPageHeader);
  const [showAllAttention, setShowAllAttention] = useState(false);
  const [editingLayout, setEditingLayout] = useState(false);
  const { home, loading, loadError, setLoadError, load } = useHomeSnapshot(language, location.key, true);
  const work = t.home.workbench;
  const stageRef = useRef<HTMLDivElement>(null);
  const [deliveryView, setDeliveryView] = useState<HomeDelivery | 'history' | null>(null);
  const [deliveryPackTaskId, setDeliveryPackTaskId] = useState<string | null>(null);
  const [readDeliveries, setReadDeliveries] = useState(loadReadDeliveries);
  const resultTrigger = useRef<HTMLElement | null>(null);
  const [suggestionOpen, setSuggestionOpen] = useState(false);
  const [proactiveInboxOpen, setProactiveInboxOpen] = useState(false);
  const [conversationOpen, setConversationOpen] = useState(false);
  const [intent, setIntent] = useState('');
  const actionPendingRef = useRef(false);
  const [actionReceipt, setActionReceipt] = useState<{ message: string; href?: string; item?: HomeWorkbenchItem; slot?: number }>();
  const [showAllBackground, setShowAllBackground] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [advisorBusy, setAdvisorBusy] = useState(false);
  const [advisorReceipt, setAdvisorReceipt] = useState<HomeAdvisorReceipt>();
  const [advisorHistoryOpen, setAdvisorHistoryOpen] = useState(false);
  const [advisorHistoryRefreshKey, setAdvisorHistoryRefreshKey] = useState(0);
  const [advisorUndo, setAdvisorUndo] = useState<{
    opportunityId: string;
    idempotencyKey: string;
  }>();
  const [advisorPreflight, setAdvisorPreflight] = useState<{
    opportunityId: string;
    value: HomeCapabilityPreflight;
  }>();
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const attachments = useComposerAttachments({ chat: msg.chat });
  const intentInputRef = useRef<HTMLTextAreaElement>(null);
  const voice = useRealtimeVoice({
    disabled: attachmentBusy,
    chat: msg.chat,
    onTranscript: (transcript) => {
      setIntent((current) => appendTranscriptToDraft(current, transcript));
      window.setTimeout(() => intentInputRef.current?.focus(), 0);
    },
  });
  const {
    phase: voicePhase,
    voiceActive,
    startVoiceInput,
    cancelVoiceInput: cancelVoiceCapture,
    confirmVoiceInput,
    retryVoiceInput,
  } = voice;

  useEffect(() => {
    if (!advisorUndo) return;
    const timer = window.setTimeout(() => setAdvisorUndo(undefined), 8_000);
    return () => window.clearTimeout(timer);
  }, [advisorUndo]);

  const processAttachmentFiles = useCallback(async (files: File[]) => {
    if (files.length === 0 || attachmentBusy) return;
    setAttachmentBusy(true);
    try {
      await attachments.processFiles(files);
    } finally {
      setAttachmentBusy(false);
    }
  }, [attachmentBusy, attachments.processFiles]);

  const handleAttachmentPaste = useCallback(async (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const collected = collectClipboardFiles(event.clipboardData);
    if (collected.length === 0) return;
    event.preventDefault();
    await processAttachmentFiles(collected);
  }, [processAttachmentFiles]);

  const handleAttachmentDragOver = useCallback((event: DragEvent<HTMLFormElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    attachments.setIsDragging(true);
  }, [attachments.setIsDragging]);

  const handleAttachmentDragLeave = useCallback((event: DragEvent<HTMLFormElement>) => {
    const nextTarget = event.relatedTarget;
    if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) {
      attachments.setIsDragging(false);
    }
  }, [attachments.setIsDragging]);

  const handleAttachmentDrop = useCallback(async (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    attachments.setIsDragging(false);
    await processAttachmentFiles(Array.from(event.dataTransfer.files));
  }, [attachments.setIsDragging, processAttachmentFiles]);

  const token = useGatewayStore((state) => state.conversationId);
  const { data: chatAgentsData } = useSWR(
    token ? ['gateway-chat-agents', token] : null,
    fetchChatAgents,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const [selectedHomeAgentId, setSelectedHomeAgentId] = useState<string>(
    () => readNewSessionPreferences().selectedAgentId ?? '',
  );
  const homeSelectableAgents = useMemo(() => chatAgentsData?.items ?? [], [chatAgentsData]);
  const resolvedHomeAgentId = useMemo(() => {
    if (selectedHomeAgentId && homeSelectableAgents.some((item) => item.id === selectedHomeAgentId)) {
      return selectedHomeAgentId;
    }
    return chatAgentsData?.defaultId || homeSelectableAgents[0]?.id || '';
  }, [chatAgentsData?.defaultId, homeSelectableAgents, selectedHomeAgentId]);
  const { installedKinds: installedExternalKinds } = useExternalRuntimesFast(Boolean(token) && homeSelectableAgents.length > 0);
  const {
    connectingKind: connectingExternalKind,
    connect: quickConnectExternalRuntime,
  } = useQuickConnectExternalRuntime();
  const connectableExternalKinds = useMemo<ExternalAgentKind[]>(() => {
    const connected = new Set(
      homeSelectableAgents
        .map((item) => item.execution)
        .filter((kind): kind is ExternalAgentKind => Boolean(kind)),
    );
    return installedExternalKinds.filter((kind) => !connected.has(kind));
  }, [homeSelectableAgents, installedExternalKinds]);

  const handleSelectHomeAgent = useCallback((agentId: string) => {
    const normalized = agentId.trim().toLowerCase();
    if (!normalized) return;
    setSelectedHomeAgentId(normalized);
    rememberSelectedAgent(normalized);
  }, []);

  const handleQuickConnectHomeExternal = useCallback(async (kind: ExternalAgentKind) => {
    try {
      const result = await quickConnectExternalRuntime(kind);
      const probe = await probeExternalAgentRuntime({ kind }).catch(() => null);
      if (probe?.status === 'unauthenticated') {
        navigate(`/capabilities/agents/${encodeURIComponent(result.agentId)}`);
        return;
      }
      handleSelectHomeAgent(result.agentId);
    } catch {
      navigate('/capabilities/agents?tab=external');
    }
  }, [handleSelectHomeAgent, navigate, quickConnectExternalRuntime]);

  const startConversation = useCallback((event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const wireAttachments = attachments.wireAttachmentsPayload();
    const attachmentsHandoff = wireAttachments.length > 0
      ? createComposerPayloadHandoff(wireAttachments)
      : undefined;
    const href = newChatAutoSendHref(intent, attachmentsHandoff, { projectScope: 'none' });
    if (!href) return;
    setConversationOpen(false);
    setIntent('');
    attachments.clearAttachments();
    if (resolvedHomeAgentId) rememberSelectedAgent(resolvedHomeAgentId);
    navigate(href, resolvedHomeAgentId ? { state: { agentId: resolvedHomeAgentId, forceNewChat: true } } : undefined);
  }, [attachments.clearAttachments, attachments.wireAttachmentsPayload, intent, navigate, resolvedHomeAgentId]);

  const startIdeaConversation = useCallback((prompt: string) => {
    const href = newChatAutoSendHref(prompt, undefined, { projectScope: 'none' });
    if (!href) return;
    setConversationOpen(false);
    setIntent('');
    attachments.clearAttachments();
    if (resolvedHomeAgentId) rememberSelectedAgent(resolvedHomeAgentId);
    navigate(href, resolvedHomeAgentId ? { state: { agentId: resolvedHomeAgentId, forceNewChat: true } } : undefined);
  }, [attachments.clearAttachments, navigate, resolvedHomeAgentId]);

  const homeAgentSelectorNode = homeSelectableAgents.length > 0 ? (
    <ChatAgentSelector
      items={homeSelectableAgents}
      value={resolvedHomeAgentId}
      placeholder={msg.chat.agentPlaceholder}
      searchPlaceholder={msg.chat.agentSearchPlaceholder}
      noMatches={msg.chat.agentNoMatches}
      variant="composer"
      contentSide="top"
      contentAlign="start"
      onChange={handleSelectHomeAgent}
      connectableExternalKinds={connectableExternalKinds}
      connectingExternalKind={connectingExternalKind}
      onQuickConnectExternal={handleQuickConnectHomeExternal}
      onManageExternalRuntimes={() => navigate('/capabilities/agents?tab=external')}
    />
  ) : undefined;

  const attachmentsFull = attachments.attachments.length >= MAX_CHAT_ATTACHMENTS;
  const attachTitle = attachmentsFull
    ? interpolate(msg.chat.maxAttachmentsReached, { max: MAX_CHAT_ATTACHMENTS })
    : `${msg.chat.attachFile} (${attachments.attachments.length}/${MAX_CHAT_ATTACHMENTS})`;
  const quickComposerLabels = {
    attachTitle,
    dropFiles: msg.chat.dropFiles,
    intentLabel: copy.intentLabel,
    intentPlaceholder: copy.intentPlaceholder,
    intentSuggestion: copy.intentSuggestion,
    shortcut: t.home.submitShortcut,
    submit: copy.newWork,
  };
  const advisorStatusCopy = useMemo<HomeAdvisorStatusCopy>(() => ({
    label: t.home.advisorStatusLabel,
    ready: t.home.advisorStatusReady,
    clarification: t.home.advisorStatusClarification,
    refreshing: t.home.advisorStatusRefreshing,
    refreshingDetail: t.home.advisorRefreshing,
    idle: t.home.advisorStatusIdle,
    idleDetail: t.home.advisorUnavailableTitle,
    generationFailed: t.home.advisorStatusGenerationFailed,
    budgetExhausted: t.home.advisorStatusBudgetExhausted,
    modelUnavailable: t.home.advisorStatusModelUnavailable,
    generationFailedDetail: t.home.advisorGenerationFailed,
    budgetExhaustedDetail: t.home.advisorBudgetExhausted,
    modelUnavailableDetail: t.home.advisorModelUnavailable,
    history: t.home.advisorHistory,
    retry: t.home.retry,
    findAnother: t.home.advisorRefresh,
  }), [t.home]);

  const deliveries = (home?.recentDeliveries ?? []).map((item) => readDeliveries.includes(item.id) ? { ...item, read: true } : item);
  const overnightDeliveries = home?.overnightDeliveries ?? [];
  const pendingOutbox = home?.pendingOutbox ?? [];
  const eveningCandidates = home?.eveningCandidates ?? [];
  const now = Date.now();
  const unreadDeliveries = deliveries.filter((item) => !item.read && item.completedAt >= now - 7 * 24 * 60 * 60_000);
  const resumable = home?.resumable ?? [];
  const needsUserCount = (home?.needsUser.length ?? 0)
    + (home?.attentionPolicy?.suppressedAttentionCount ?? 0) + (home?.attentionPolicy?.suppressedDecisionCount ?? 0);
  const nextMidnight = new Date(now);
  nextMidnight.setHours(24, 0, 0, 0);
  const dueToday = home?.needsUser.filter((item) => item.dueAt !== undefined && item.dueAt >= now && item.dueAt < nextMidnight.getTime()).length ?? 0;
  const background = home?.background ?? [];
  const pendingReviewItem = reviewTaskId ? home?.needsUser.find((item) => workbenchTaskId(item) === reviewTaskId) : undefined;
  const reviewItem = pendingReviewItem ?? (reviewTaskId ? background.find((item) => workbenchTaskId(item) === reviewTaskId) : undefined);
  const moving = background.filter((item) => item.kind !== 'scheduled');
  const scheduled = background.filter((item) => item.kind === 'scheduled');
  const advisorVisible = home?.advisor.state === 'ready' || home?.advisor.state === 'clarification' || Boolean(advisorReceipt);
  const proactive = useProactiveInbox();
  const proactiveHasItems = proactive.items.some((item) => item.category !== 'pulse_digest')
    || proactive.bufferedCount > 0
    || proactive.digests.length > 0;
  useEffect(() => {
    if (!advisorReceipt) return;
    const timer = window.setTimeout(() => setAdvisorReceipt(undefined), 8_000);
    return () => window.clearTimeout(timer);
  }, [advisorReceipt]);
  const mode = !home ? undefined : (needsUserCount > 0 || pendingOutbox.length > 0) ? 'attention' : (unreadDeliveries.length > 0 || overnightDeliveries.length > 0) ? 'delivery'
    : resumable.length > 0 || moving.length > 0 || home.runningConversations?.length || advisorVisible || proactiveHasItems ? 'resume' : 'idle';
  const isIdle = mode === 'idle';
  const isLightResume = mode === 'resume'
    && needsUserCount === 0
    && unreadDeliveries.length === 0
    && moving.length === 0
    && scheduled.length === 0
    && !proactiveHasItems
    && !advisorVisible;
  const showInlineComposer = (isIdle || isLightResume) && !conversationOpen;
  const composerVisible = showInlineComposer || conversationOpen;
  const previousMode = useRef(mode);
  const focusAfterWork = useRef(false);

  useLayoutEffect(() => {
    const previous = previousMode.current;
    previousMode.current = mode;
    if (!previous || !mode || mode === previous) return;
    if (focusAfterWork.current) {
      focusAfterWork.current = false;
      if (document.activeElement === document.body) stageRef.current?.focus({ preventScroll: true });
    }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const animation = stageRef.current?.animate?.(
      [{ opacity: 0.7, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }],
      { duration: 180, easing: 'ease-out' },
    );
    return () => animation?.cancel();
  }, [mode]);

  useEffect(() => {
    const syncReadDeliveries = (event: StorageEvent) => {
      if (event.key === READ_DELIVERIES_KEY || event.key === null) setReadDeliveries(loadReadDeliveries());
    };
    window.addEventListener('storage', syncReadDeliveries);
    return () => window.removeEventListener('storage', syncReadDeliveries);
  }, []);

  const rememberDelivery = useCallback((id: string) => {
    setReadDeliveries((current) => [...new Set([id, ...current])].slice(0, 300));
    try {
      localStorage.setItem(READ_DELIVERIES_KEY, JSON.stringify([...new Set([id, ...loadReadDeliveries()])].slice(0, 300)));
    } catch { /* A blocked storage provider still allows this tab to acknowledge results. */ }
  }, []);

  useEffect(() => {
    if (!composerVisible && voiceActive) cancelVoiceCapture();
  }, [cancelVoiceCapture, composerVisible, voiceActive]);

  useEffect(() => {
    const toggleVoiceInput = (event: Event) => {
      const target = (event as CustomEvent<{ target?: VoiceInputShortcutTarget }>).detail?.target;
      if ((target && target !== 'chat') || !composerVisible || attachmentBusy) return;
      event.preventDefault();
      if (voicePhase === 'recording') {
        confirmVoiceInput();
      } else if (voicePhase === 'idle') {
        intentInputRef.current?.focus();
        void startVoiceInput();
      } else if (voicePhase === 'error') {
        retryVoiceInput();
      }
    };
    const handleCancelVoiceInput = (event: Event) => {
      const target = (event as CustomEvent<{ target?: VoiceInputShortcutTarget }>).detail?.target;
      if ((target && target !== 'chat') || !composerVisible || !voiceActive) return;
      event.preventDefault();
      cancelVoiceCapture();
      intentInputRef.current?.focus();
    };

    window.addEventListener(VOICE_INPUT_TOGGLE_EVENT, toggleVoiceInput);
    window.addEventListener(VOICE_INPUT_CANCEL_EVENT, handleCancelVoiceInput);
    return () => {
      window.removeEventListener(VOICE_INPUT_TOGGLE_EVENT, toggleVoiceInput);
      window.removeEventListener(VOICE_INPUT_CANCEL_EVENT, handleCancelVoiceInput);
    };
  }, [
    attachmentBusy,
    cancelVoiceCapture,
    composerVisible,
    confirmVoiceInput,
    retryVoiceInput,
    startVoiceInput,
    voiceActive,
    voicePhase,
  ]);

  const handleConversationOpenChange = useCallback((open: boolean) => {
    if (!open) cancelVoiceCapture();
    setConversationOpen(open);
  }, [cancelVoiceCapture]);

  const runAction = useCallback<HomeActionRunner>(async (action, itemId) => {
    if (action.type === 'open') {
      navigate(modalizeTaskDetailHref(WORK_PATH, action.href));
      return true;
    }
    if (action.type === 'task_review' || actionPendingRef.current) return false;
    actionPendingRef.current = true;
    setBusyItemId(itemId);
    const slot = home?.needsUser.findIndex((item) => item.id === itemId) ?? -1;
    const resolved = slot < 0 ? undefined : { item: home?.needsUser[slot], slot };
    setActionReceipt(undefined);
    setLoadError(null);
    try {
      if (action.type === 'retry_task') {
        const result = await retryHomeTask(action.taskId, language);
        setActionReceipt({ ...resolved, message: taskRetryMessage(result, language),
          href: result.status === 'waiting_connection' && result.connectionConversationId
            ? `/chat/${encodeURIComponent(result.connectionConversationId)}`
            : modalizeTaskDetailHref(WORK_PATH, `/tasks/${encodeURIComponent(action.taskId)}`) });
      } else if (action.type === 'connector_decision') {
        await respondToWorkDecision({ kind: 'connector_approval', approvalId: action.approvalId }, action.decision);
        setActionReceipt({ ...resolved, message: language === 'zh' ? (action.decision === 'approve' ? '已批准授权，任务状态将自动更新。' : '已拒绝授权。') : (action.decision === 'approve' ? 'Permission approved. Task status will update.' : 'Permission denied.') });
      } else if (action.type === 'retry_run') {
        const result = await retryWorkAttention({ kind: action.subjectKind, runId: action.runId });
        setActionReceipt({ ...resolved, message: language === 'zh' ? '已发起重试，可查看新的执行结果。' : 'Retry started. Follow the new execution.', href: result.conversationId ? `/chat/${encodeURIComponent(result.conversationId)}` : `/automations?run=${encodeURIComponent(result.runId)}` });
      } else if (action.type === 'acknowledge_run') {
        await acknowledgeWorkAttention({ kind: action.subjectKind, runId: action.runId });
        setActionReceipt({ ...resolved, message: language === 'zh' ? '已确认此异常，已从待处理事项移除。' : 'Issue acknowledged and removed from pending items.' });
      }
      focusAfterWork.current = true;
      await load();
      return true;
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      actionPendingRef.current = false;
      setBusyItemId(null);
    }
  }, [home, language, load, navigate]);

  const onTaskUpdated = useCallback((detail: TaskDetail, item?: HomeWorkbenchItem) => {
    const result = detail.task.phase === 'closed' && detail.task.resolution === 'done' ? currentTaskReceipt(detail) : undefined;
    if (result) rememberDelivery(`task:${result.runId}`);
    focusAfterWork.current = true;
    const slot = item ? home?.needsUser.findIndex((entry) => entry.id === item.id) : undefined;
    setActionReceipt({
      item, slot,
      message: language === 'zh'
        ? (detail.task.phase === 'closed' ? '任务已验收完成。' : '操作已保存，任务状态已更新。')
        : (detail.task.phase === 'closed' ? 'Task accepted.' : 'Action saved. Task status updated.'),
      href: modalizeTaskDetailHref(WORK_PATH, `/tasks/${encodeURIComponent(detail.task.id)}`),
    });
    void load();
  }, [home, language, load, rememberDelivery]);

  const refreshAdvisor = useCallback(() => {
    setAdvisorBusy(true);
    setAdvisorReceipt(undefined);
    setAdvisorPreflight(undefined);
    setLoadError(null);
    void refreshHomeAdvisor(language)
      .then(() => load())
      .catch((error) => setLoadError(error instanceof Error ? error.message : String(error)))
      .finally(() => setAdvisorBusy(false));
  }, [language, load]);

  const actOnAdvisor = useCallback((opportunity: HomeOpportunity, mode: HomeOpportunityActionRequest['mode']) => {
    setAdvisorBusy(true);
    setLoadError(null);
    void actOnHomeOpportunity(opportunity, mode)
      .then(async (result) => {
        if (result.outcome === 'needs_setup') {
          setAdvisorPreflight({ opportunityId: opportunity.id, value: result.preflight });
          return;
        }
        setAdvisorPreflight(undefined);
        setAdvisorHistoryRefreshKey((value) => value + 1);
        if (result.outcome === 'task') {
          setSuggestionOpen(false);
          setAdvisorReceipt({
            title: t.home.advisorStartedTitle,
            detail: interpolate(t.home.advisorStartedDetail, { title: opportunity.title }),
            href: modalizeTaskDetailHref(WORK_PATH, result.href),
          });
          await load();
          return;
        }
        navigate(result.href);
      })
      .catch((error) => setLoadError(error instanceof Error ? error.message : String(error)))
      .finally(() => setAdvisorBusy(false));
  }, [load, navigate, t.home.advisorStartedDetail, t.home.advisorStartedTitle]);

  const sendAdvisorFeedback = useCallback((
    opportunity: HomeOpportunity,
    kind: HomeOpportunityFeedbackRequest['kind'],
  ) => {
    setAdvisorBusy(true);
    setAdvisorReceipt(undefined);
    setAdvisorPreflight(undefined);
    setLoadError(null);
    const snoozedUntil = kind === 'too_early' ? Date.now() + 3 * 24 * 60 * 60_000 : undefined;
    void submitHomeOpportunityFeedback(opportunity, { kind, snoozedUntil })
      .then(({ idempotencyKey }) => {
        setSuggestionOpen(false);
        setAdvisorUndo({ opportunityId: opportunity.id, idempotencyKey });
        setAdvisorHistoryRefreshKey((value) => value + 1);
        return load();
      })
      .catch((error) => setLoadError(error instanceof Error ? error.message : String(error)))
      .finally(() => setAdvisorBusy(false));
  }, [load]);

  const undoAdvisorFeedback = useCallback(() => {
    if (!advisorUndo) return;
    const pending = advisorUndo;
    setAdvisorUndo(undefined);
    setAdvisorBusy(true);
    setLoadError(null);
    void undoHomeOpportunityFeedback(pending.opportunityId, pending.idempotencyKey)
      .then(() => {
        setAdvisorHistoryRefreshKey((value) => value + 1);
        return load();
      })
      .catch((error) => {
        setAdvisorUndo(pending);
        setLoadError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => setAdvisorBusy(false));
  }, [advisorUndo, load]);

  const discussClarification = useCallback((question: string, answer: string) => {
    navigate(`/chat/new?${new URLSearchParams({ draft: `${question}\n\n${answer}` }).toString()}`);
  }, [navigate]);

  const openDelivery = (view: HomeDelivery | 'history') => {
    resultTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDeliveryView(view);
  };
  const finishDelivery = (item: HomeDelivery) => {
    rememberDelivery(item.id);
    setDeliveryView(null);
    setActionReceipt({ message: work.deliverySaved });
    void load();
  };
  const visibleAttention = home?.needsUser.slice(0, 2) ?? [];
  const remainingAttention = needsUserCount - visibleAttention.length;
  const actionStatus = actionReceipt ? (
    <div className="mb-3 flex w-full flex-wrap items-center justify-between gap-2 rounded-lg bg-success-soft px-3 py-1.5 text-xs text-fg">
      <span>{actionReceipt.message}</span>
      {actionReceipt.href ? <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => navigate(actionReceipt.href!)}>{language === 'zh' ? '查看进展与结果' : 'View progress and result'}</Button> : null}
    </div>
  ) : null;
  const handled = actionReceipt?.item && !home?.needsUser.some((item) => item.id === actionReceipt.item?.id)
    && (actionReceipt.slot ?? Infinity) < 2 ? actionReceipt.item : undefined;
  const attentionRows = [...visibleAttention];
  if (handled) attentionRows.splice(actionReceipt?.slot ?? 0, 0, handled);
  const runningChats = (home?.runningConversations ?? []).map<HomeWorkbenchItem>((run) => ({
    id: run.runId, kind: 'running', title: run.title ?? (language === 'zh' ? '对话正在执行' : 'Conversation in progress'),
    summary: work.inProgress, updatedAt: run.updatedAt, secondaryActions: [],
    openAction: { type: 'open', label: work.inProgress, href: `/chat/${encodeURIComponent(run.conversationId)}` },
  }));
  const liveBackground = [...moving, ...runningChats].sort((a, b) => b.updatedAt - a.updatedAt);
  const advisorCompact = mode === 'attention' && !advisorReceipt;
  const advisorTitle = home?.advisor.state === 'ready' ? home.advisor.primary.title
    : home?.advisor.state === 'clarification' ? home.advisor.question.question : undefined;

  const deliverySection = unreadDeliveries.length > 0 ? (
    <section className="space-y-2" aria-labelledby="home-delivery-title">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-3 pl-1">
        <h2 id="home-delivery-title" className={sectionTitle}>{work.progress}</h2>
        <Button variant="ghost" className="rounded-lg px-2 text-xs" onClick={() => openDelivery('history')}>
          {work.deliveryHistory}<ArrowRight className="size-3.5" aria-hidden />
        </Button>
      </div>
      <div className={`${workPanel} space-y-1`} data-workbench-fill data-workbench-panel>
        {unreadDeliveries.slice(0, mode === 'attention' ? 1 : 3).map((item, index) => (
          <HomeDeliveryRow key={item.id} item={item} language={language} showNew primary={mode === 'delivery' && index === 0} onOpen={() => openDelivery(item)} />
        ))}
      </div>
    </section>
  ) : null;
  const backgroundGroups = [
    { title: work.inProgress, items: liveBackground.filter((item) => !item.backgroundState && !item.statusLabel) },
    { title: work.waiting, items: liveBackground.filter((item) => item.backgroundState === 'waiting' || (!item.backgroundState && item.statusLabel)) },
    { title: work.paused, items: liveBackground.filter((item) => item.backgroundState === 'paused') },
    { title: work.scheduled, items: scheduled },
  ].filter((group) => group.items.length > 0);
  const backgroundLimit = mode === 'attention' ? 1 : 3;
  const renderBackgroundGroups = (limit?: number) => backgroundGroups.map(({ title, items }) => (
    <div key={title} className="pt-3">
      <h3 className="mb-1 px-2 text-xs font-medium text-fg-muted">{title}</h3>
      <div className="space-y-1">
        {(limit === undefined ? items : items.slice(0, limit)).map((item) => (
          <BackgroundRow key={item.id} item={item} language={language} onAction={runAction} onOpenReview={openTaskReview} />
        ))}
      </div>
    </div>
  ));
  const backgroundSection = backgroundGroups.length ? (
    <section className={workPanel} aria-labelledby="home-background-title" data-workbench-panel>
      <div className="flex items-center gap-3 px-4 pb-1 pt-4">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-inset text-fg-muted">
          <ListTodo className="size-4" aria-hidden />
        </span>
        <h2 id="home-background-title" className={sectionTitle}>{work.background}</h2>
      </div>
      <div className="px-3 pb-3">
        {renderBackgroundGroups(backgroundLimit)}
        {backgroundGroups.some(({ items }) => items.length > backgroundLimit) ? (
          <WorkbenchDialog
            title={work.background}
            open={showAllBackground}
            onOpenChange={setShowAllBackground}
            trigger={<Button variant="ghost" className="mt-2 w-full justify-start rounded-lg px-2 text-xs">
              {language === 'zh' ? `查看全部 ${liveBackground.length + scheduled.length} 项` : `View all ${liveBackground.length + scheduled.length} items`}
              <ChevronRight className="size-3.5" aria-hidden />
            </Button>}
          >
            {renderBackgroundGroups()}
          </WorkbenchDialog>
        ) : null}
      </div>
    </section>
  ) : null;
  const hasObservationActivity = Boolean(
    home?.observation && (
      home.observation.status !== 'disabled'
      || home.observation.topics.length > 0
      || (home.observation.followUps?.length ?? 0) > 0
      || (home.observation.followUpCandidates?.length ?? 0) > 0
    ),
  );
  const hasHomeWork = needsUserCount > 0
    || deliveries.length > 0
    || resumable.length > 0
    || background.length > 0
    || (home?.runningConversations?.length ?? 0) > 0
    || advisorVisible
    || proactiveHasItems;
  const showObservationCard = Boolean(
    home?.observation && (
      hasObservationActivity
      || (home.observation.hasWorkHistory ?? hasHomeWork)
    ),
  );
  const hasAdvisor = !showObservationCard && advisorVisible;
  const renderDecision = (item: HomeWorkbenchItem, primary: boolean) => (
    <DecisionCard
      key={item.id}
      item={item}
      primary={primary}
      busy={busyItemId !== null}
      dueLabel={t.home.dueLabel}
      failureLabel={copy.runAttention}
      locale={language}
      onAction={runAction}
      onOpenReview={openTaskReview}
      actionError={taskTextForDisplay(loadError ?? undefined, language)}
    />
  );
  const attentionSection = needsUserCount > 0 ? (
    <section className={workPanel} aria-labelledby="home-needs-user-title" data-workbench-panel>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 px-4 pb-1 pt-4 sm:px-5">
        <span className="mr-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-warning-soft text-fg">
          <CircleAlert className="size-[18px]" aria-hidden />
        </span>
        <h2 id="home-needs-user-title" className="text-lg font-semibold tracking-tight text-fg sm:text-xl">{work.attention}</h2>
        <span className="rounded-full bg-surface-inset px-2 py-0.5 text-xs font-semibold tabular-nums text-fg-muted" aria-live="polite" aria-label={interpolate(t.home.attentionTitle, { count: needsUserCount })}>{needsUserCount}</span>
        {dueToday > 0 ? <span className="ml-auto rounded-md bg-warning-soft px-2 py-1 text-xs text-fg-muted">{interpolate(work.dueToday, { count: dueToday })}</span> : null}
      </div>
      <div className="space-y-1 pb-2">
        {attentionRows.map((item, index) => item === handled ? (
          <div key={item.id} className="flex min-h-16 items-center justify-between gap-3 px-4 py-3 text-sm text-fg-muted">
            <span>{item.title}</span><Check className="size-4 shrink-0 text-success" aria-label={language === 'zh' ? '已处理' : 'Handled'} />
          </div>
        ) : renderDecision(item, index === 0 || (index === 1 && attentionRows[0] === handled)))}
        {remainingAttention > 0 ? (
          <div className="px-2 py-1.5 sm:px-3">
            <WorkbenchDialog
              title={work.attention}
              open={showAllAttention}
              onOpenChange={setShowAllAttention}
              trigger={<Button variant="ghost" className="w-full justify-start rounded-lg px-2 text-xs">
                {interpolate(work.remaining, { count: remainingAttention })}
                <ChevronRight className="size-3.5" aria-hidden />
              </Button>}
            >
              {loadError ? <p role="alert" className="mb-3 text-sm text-danger">{taskTextForDisplay(loadError, language)}</p> : null}
              <div role="status">{actionStatus}</div>
              {home?.needsUser.map((item, index) => renderDecision(item, index === 0))}
            </WorkbenchDialog>
          </div>
        ) : null}
      </div>
    </section>
  ) : null;
  const advisorCard = hasAdvisor && home ? (
    <HomeAdvisorCard
      advisor={home.advisor}
      busy={advisorBusy}
      copy={{
        aiLabel: t.home.advisorAiLabel,
        why: t.home.advisorWhy,
        evidence: t.home.advisorEvidence,
        needsSetup: t.home.advisorNeedsSetup,
        start: t.home.advisorStart,
        discuss: t.home.advisorDiscuss,
        refresh: t.home.advisorRefresh,
        refreshing: t.home.advisorRefreshing,
        history: t.home.advisorHistory,
        viewProgress: t.home.advisorViewProgress,
        alternatives: t.home.advisorAlternatives,
        more: work.moreSuggestionActions,
        feedback: t.home.advisorFeedback,
        alreadyDone: t.home.advisorAlreadyDone,
        irrelevant: t.home.advisorIrrelevant,
        later: t.home.advisorLater,
        lessLikeThis: t.home.advisorLessLikeThis,
        sourceIncorrect: t.home.advisorSourceIncorrect,
        minutes: t.home.advisorMinutes,
        setupTitle: t.home.advisorSetupTitle,
        setupHint: t.home.advisorSetupHint,
        configure: t.home.advisorConfigure,
        degradedStart: t.home.advisorDegradedStart,
        automationHint: t.home.advisorAutomationHint,
        automationAction: t.home.advisorAutomationAction,
      }}
      onRefresh={() => { setSuggestionOpen(false); refreshAdvisor(); }}
      onAction={actOnAdvisor}
      onFeedback={sendAdvisorFeedback}
      onClarification={discussClarification}
      onOpenHistory={() => { setSuggestionOpen(false); setAdvisorHistoryOpen(true); }}
      preflight={advisorPreflight}
      receipt={advisorReceipt}
      inDialog={advisorCompact}
    />
  ) : null;
  const resumeSection = home && (resumable.length > 0 || hasAdvisor) ? (
    <section className="space-y-2" aria-labelledby="home-resume-title">
      <h2 id="home-resume-title" className={`flex min-h-9 items-center pl-1 ${sectionTitle}`}>{work.resume}</h2>
      {resumable.length > 0 ? (
        <div className={`${workPanel} space-y-1 p-2`} data-workbench-fill data-workbench-panel>
          {resumable.slice(0, mode === 'attention' ? 1 : 3).map((item) => (
            <Link
              key={`${item.kind}:${item.id}`}
              className="group flex w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-lg p-2 text-left motion-safe:transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
              to={modalizeTaskDetailHref(WORK_PATH, item.href)}
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-inset text-fg-muted">
                {item.kind === 'task' ? <ListTodo className="size-4" aria-hidden /> : <MessageSquare className="size-4" aria-hidden />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block break-words text-sm font-semibold text-fg">{item.title}</span>
                <span className="mt-0.5 block truncate text-xs text-fg-muted">{[item.projectName, item.summary || interpolate(work.lastActive, { time: formatMediumDateTime(item.updatedAt, language) })].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="flex max-w-[35%] shrink-0 items-center gap-1 text-right text-xs leading-4 text-fg-muted group-hover:text-fg">
                {item.kind === 'task' ? work.continueTask : work.continueChat}<ChevronRight className="size-3.5 shrink-0" aria-hidden />
              </span>
            </Link>
          ))}
        </div>
      ) : null}
      {advisorCard && advisorCompact && advisorTitle ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-inset px-3 py-1">
          <p className="flex min-w-0 flex-1 items-center gap-2 text-xs text-fg-muted"><Sparkles className="size-4 shrink-0 text-accent" aria-hidden /><span className="truncate">{t.home.advisorStatusLabel} · {advisorTitle}</span></p>
          <WorkbenchDialog title={work.viewSuggestion} open={suggestionOpen} onOpenChange={setSuggestionOpen} trigger={<Button variant="ghost">{work.viewSuggestion}</Button>}>
            {advisorCard}
            {loadError ? <p role="alert" className="mt-3 text-sm text-danger">{taskTextForDisplay(loadError, language)}</p> : null}
          </WorkbenchDialog>
        </div>
      ) : advisorCard}
    </section>
  ) : null;
  const proactiveActionableItems = proactive.items.filter((item) => item.category !== 'pulse_digest');
  const proactiveLeadText = proactiveActionableItems[0]?.title
    ?? proactive.digests[0]?.title
    ?? (proactive.bufferedCount > 0
      ? (language === 'zh' ? `${proactive.bufferedCount} 项低打扰外部动态待聚合` : `${proactive.bufferedCount} external updates buffered for digest`)
      : '');
  const proactiveBadgeCount = proactiveActionableItems.length + proactive.digests.length;
  const proactiveCompactStrip = proactiveHasItems ? (
    <div
      data-proactive-inbox-strip
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge bg-surface-panel px-3.5 py-2"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-fg-muted">
        <Inbox className="size-4 shrink-0 text-accent" aria-hidden />
        <span className="shrink-0 font-medium text-fg">
          {language === 'zh' ? '外部信号收件箱' : 'External Signal Inbox'}
        </span>
        {proactiveBadgeCount > 0 ? (
          <span className="rounded-full bg-surface-inset px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-fg-muted">
            {proactiveBadgeCount}
          </span>
        ) : null}
        {proactiveLeadText ? (
          <span className="truncate text-fg-muted">· {proactiveLeadText}</span>
        ) : null}
      </div>
      <WorkbenchDialog
        title={language === 'zh' ? '外部信号收件箱' : 'External Signal Inbox'}
        subtitle={language === 'zh' ? '连接器、本地目录与日程信号的草稿审阅及脉冲简报' : 'Connector, local folder, and calendar drafts & Pulse digests'}
        size="wide"
        open={proactiveInboxOpen}
        onOpenChange={setProactiveInboxOpen}
        trigger={(
          <Button variant="ghost" className="h-8 gap-1 rounded-lg px-2.5 text-xs">
            {language === 'zh' ? '查看收件箱' : 'Open inbox'}
            <ChevronRight className="size-3.5" aria-hidden />
          </Button>
        )}
      >
        <div className="min-h-0 flex-1 overflow-y-auto p-1">
          <ProactiveInboxCard
            items={proactive.items}
            digests={proactive.digests}
            bufferedCount={proactive.bufferedCount}
            metrics={proactive.metrics}
            loading={proactive.loading}
            language={language}
            onReload={proactive.reload}
          />
        </div>
      </WorkbenchDialog>
    </div>
  ) : null;
  const cards: WorkbenchCard[] = [
    { id: 'attention', label: work.attention, lane: 'left', content: attentionSection },
    { id: 'delivery', label: work.progress, lane: 'left', content: deliverySection },
    { id: 'resume', label: work.resume, lane: 'left', content: resumeSection },
    { id: 'background', label: work.background, lane: 'right', content: backgroundSection },
    {
      id: 'observation',
      label: language === 'zh' ? '交给我' : 'Let me handle it',
      lane: 'right',
      content: showObservationCard && home?.observation ? (
        <HomeObservationCard observation={home.observation} advisor={home.advisor} language={language} emphasizeStart={mode === 'resume'} onUpdated={() => void load()} />
      ) : null,
    },
  ];
  const visibleCards = cards.filter((card) => card.content);
  const canEditLayout = visibleCards.length >= 2;
  const layoutLabel = language === 'zh' ? '布局' : 'Layout';
  const doneLabel = language === 'zh' ? '完成布局' : 'Done';
  const headerEnd = useMemo(() => (
    <div className="flex items-center gap-1">
      {home && !isIdle && !isLightResume ? (
        <HomeAdvisorStatusControl
          advisor={home.advisor}
          busy={advisorBusy}
          copy={advisorStatusCopy}
          onOpenHistory={() => setAdvisorHistoryOpen(true)}
          onRefresh={refreshAdvisor}
        />
      ) : null}
      {canEditLayout ? (
        <Button
          type="button"
          variant="ghost"
          className={editingLayout ? 'h-9 w-9 gap-1.5 rounded-lg bg-accent-soft p-0 text-accent-fg sm:w-auto sm:px-2.5' : 'size-9 rounded-lg p-0'}
          aria-label={editingLayout ? doneLabel : layoutLabel}
          title={editingLayout ? doneLabel : layoutLabel}
          onClick={() => setEditingLayout((value) => !value)}
        >
          {editingLayout ? <Check className="size-4 shrink-0" aria-hidden /> : <PanelsTopLeft className="size-4" aria-hidden />}
          {editingLayout ? <span className="hidden whitespace-nowrap sm:inline">{doneLabel}</span> : null}
        </Button>
      ) : null}
      {!showInlineComposer ? (
        <Button type="button" variant="primary" className="ml-1 h-9 gap-1.5 whitespace-nowrap rounded-lg px-2.5 sm:shadow-none" onClick={() => setConversationOpen(true)}>
          <Plus className="size-4 shrink-0" aria-hidden />
          {copy.newWork}
        </Button>
      ) : null}
    </div>
  ), [advisorBusy, advisorStatusCopy, canEditLayout, copy.newWork, doneLabel, editingLayout, home, isIdle, isLightResume, layoutLabel, refreshAdvisor, showInlineComposer]);

  useLayoutEffect(() => {
    setPageHeader({
      startExtra: null,
      main: <h1 className="truncate text-base font-semibold tracking-tight text-fg">{t.title}</h1>,
      end: headerEnd,
    });
    return () => clearPageHeader();
  }, [clearPageHeader, headerEnd, setPageHeader, t.title]);


  return (
    <div className="@container/workbench mx-auto flex w-full min-w-0 max-w-7xl flex-1 flex-col px-4 pb-8 pt-5 sm:px-6 sm:pt-7 lg:px-8">
      <input
        ref={attachments.fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = event.target.files;
          if (files) void processAttachmentFiles(Array.from(files));
          event.target.value = '';
        }}
      />
      <Dialog.Root
        open={conversationOpen}
        onOpenChange={handleConversationOpenChange}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(31rem,calc(100dvh-1.5rem))] w-[min(36rem,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
            <div className="flex shrink-0 items-start gap-4 border-b border-edge px-5 py-4">
              <div className="min-w-0 flex-1">
                <Dialog.Title className="text-base font-semibold text-fg">{copy.dialogTitle}</Dialog.Title>
                <Dialog.Description className="mt-1 text-sm leading-5 text-fg-muted">{copy.dialogDescription}</Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <Button type="button" variant="ghost" className="-mr-2 -mt-1 size-8 shrink-0 rounded-lg p-0" title={t.cancel} aria-label={t.cancel}>
                  <X className="size-4" aria-hidden />
                </Button>
              </Dialog.Close>
            </div>
            <HomeQuickComposer
              variant="dialog"
              inputId="new-conversation-intent"
              inputRef={intentInputRef}
              intent={intent}
              labels={{ ...quickComposerLabels, submit: copy.submit }}
              attachments={attachments.attachments}
              isDragging={attachments.isDragging}
              attachmentBusy={attachmentBusy}
              attachmentsFull={attachmentsFull}
              voice={voice}
              chat={msg.chat}
              agentSelector={homeAgentSelectorNode}
              cancelAction={(
                <Dialog.Close asChild>
                  <Button type="button" variant="ghost">{t.cancel}</Button>
                </Dialog.Close>
              )}
              onIntentChange={setIntent}
              onPickFiles={() => attachments.fileInputRef.current?.click()}
              onRemoveAttachment={attachments.removeAttachment}
              onPaste={(event) => void handleAttachmentPaste(event)}
              onDragOver={handleAttachmentDragOver}
              onDragLeave={handleAttachmentDragLeave}
              onDrop={(event) => void handleAttachmentDrop(event)}
              onSubmit={startConversation}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <HomeAdvisorHistoryDialog
        open={advisorHistoryOpen}
        refreshKey={advisorHistoryRefreshKey}
        onOpenChange={setAdvisorHistoryOpen}
        onReevaluate={refreshAdvisor}
      />

      {loadError ? (
        <div role="alert" className="mb-6 flex items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger">
          <span>{taskTextForDisplay(loadError, language)}</span>
          <Button type="button" variant="ghost" className="h-8 px-2" onClick={() => void load()}>{t.home.retry}</Button>
        </div>
      ) : null}

      <HomeDeliveriesDialog
        view={deliveryView}
        items={deliveries}
        language={language}
        onSelect={setDeliveryView}
        onClose={() => setDeliveryView(null)}
        onRead={finishDelivery}
        onOpenFull={(item) => { setDeliveryView(null); navigate(modalizeTaskDetailHref(WORK_PATH, item.href)); }}
        onRestoreFocus={() => {
          const target = resultTrigger.current?.isConnected ? resultTrigger.current : stageRef.current;
          target?.focus({ preventScroll: true });
        }}
      />

      <OvernightDeliveryPackDialog
        taskId={deliveryPackTaskId}
        language={language}
        onClose={() => setDeliveryPackTaskId(null)}
        onOpenTask={(taskId) => {
          setDeliveryPackTaskId(null);
          navigate(modalizeTaskDetailHref(WORK_PATH, `/tasks/${encodeURIComponent(taskId)}`));
        }}
        onChanged={() => void load()}
      />

      <div role="status">{actionStatus}</div>

      {loading ? <HomeSkeleton /> : home ? (
        <div ref={stageRef} tabIndex={-1} className="flex min-h-0 w-full flex-1 flex-col gap-4 outline-none">
          {needsUserCount === 0 && pendingOutbox.length === 0 && !isIdle ? <p className="text-xs font-medium text-fg-muted" aria-live="polite">{work.noAttention}</p> : null}
          {showInlineComposer ? (
            <section
              className={isIdle
                ? 'mx-auto flex w-full max-w-[640px] flex-1 flex-col justify-center pb-12 pt-10 text-center sm:pb-20 sm:pt-16'
                : 'mx-auto flex w-full max-w-[680px] flex-col pb-2 pt-2 text-left'}
            >
              {isIdle ? (
                <>
                  <h2 className="text-2xl font-semibold tracking-tight text-fg sm:text-3xl">{work.startTitle}</h2>
                  <p className="mt-2 text-sm leading-6 text-fg-muted">{work.startHint}</p>
                </>
              ) : null}
              <HomeQuickComposer
                variant="inline"
                inputId="home-conversation-intent"
                inputRef={intentInputRef}
                intent={intent}
                labels={{ ...quickComposerLabels, intentPlaceholder: work.startExample }}
                attachments={attachments.attachments}
                isDragging={attachments.isDragging}
                attachmentBusy={attachmentBusy}
                attachmentsFull={attachmentsFull}
                voice={voice}
                chat={msg.chat}
                agentSelector={homeAgentSelectorNode}
                onIntentChange={setIntent}
                onPickFiles={() => attachments.fileInputRef.current?.click()}
                onRemoveAttachment={attachments.removeAttachment}
                onPaste={(event) => void handleAttachmentPaste(event)}
                onDragOver={handleAttachmentDragOver}
                onDragLeave={handleAttachmentDragLeave}
                onDrop={(event) => void handleAttachmentDrop(event)}
                onSubmit={startConversation}
              />
              {isIdle ? (
                <>
                  <HomeStarterCapsules
                    language={language}
                    hidden={Boolean(intent.trim()) || attachments.attachments.length > 0}
                    onSelect={(prompt) => {
                      setIntent(prompt);
                      intentInputRef.current?.focus();
                    }}
                    onStartConversation={startIdeaConversation}
                    onNavigate={(path) => {
                      navigate(path);
                    }}
                  />
                  <div className="mt-3 flex flex-wrap justify-center gap-2">
                    <Button variant="ghost" onClick={() => window.dispatchEvent(new Event('open-command-palette'))}><Search className="size-4" aria-hidden />{work.findWork}</Button>
                    {deliveries.length > 0 ? (
                      <Button variant="ghost" onClick={() => openDelivery('history')}>{work.deliveryHistory}</Button>
                    ) : null}
                  </div>
                </>
              ) : null}
            </section>
          ) : null}

          {proactiveCompactStrip}

          <OutboxBatchBar
            items={pendingOutbox}
            language={language}
            onChanged={() => void load()}
            onOpenTask={setDeliveryPackTaskId}
          />

          <OvernightDeliveriesStrip
            items={overnightDeliveries}
            language={language}
            onOpenPack={setDeliveryPackTaskId}
          />

          <TodayAgendaCard />

          <EveningDelegationCard
            candidates={eveningCandidates}
            language={language}
            onStarted={() => void load()}
          />

          <HomeSpaceGlances language={language} />

          {visibleCards.length > 0 ? (
            <HomeWorkbenchLayout cards={visibleCards} editing={editingLayout} language={language} />
          ) : null}
          {!isIdle && !deliverySection && deliveries.length > 0 ? (
            <Button variant="ghost" className="self-start px-2 text-xs" onClick={() => openDelivery('history')}>{work.deliveryHistory}</Button>
          ) : null}
        </div>
      ) : null}
      {reviewTaskId ? (
        <HomeTaskReview
          key={reviewTaskId}
          taskId={reviewTaskId}
          taskTitle={reviewItem?.title}
          language={language}
          onClose={closeTaskReview}
          onUpdated={(detail) => onTaskUpdated(detail, pendingReviewItem)}
          restoreFocus={() => {
            const trigger = reviewTrigger.current;
            (trigger?.isConnected ? trigger : stageRef.current)?.focus({ preventScroll: true });
          }}
        />
      ) : null}

      {advisorUndo ? (
        <div role="status" className="fixed bottom-5 left-1/2 z-[100] flex -translate-x-1/2 items-center gap-4 rounded-lg border border-edge bg-surface-overlay px-4 py-3 text-sm text-fg shadow-float">
          <span>{t.home.advisorFeedbackSaved}</span>
          <button type="button" className="font-medium text-accent-fg hover:underline" onClick={undoAdvisorFeedback}>
            {t.home.advisorUndo}
          </button>
        </div>
      ) : null}
    </div>
  );
}
