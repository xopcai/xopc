import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Phone, Settings2, X } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';

import { Skeleton } from '@/components/ui/skeleton';
import { fetchConfiguredModelsCached } from '@/features/chat/api/registry-api';
import { ChatPage } from '@/features/chat/chat-page';
import {
  resolveAssistantCreationSeed,
  type AssistantCreationHandoff,
} from '@/features/chat/composer/assistant-chat-handoff';
import type { ComposerContextRef } from '@/features/chat/composer/composer.types';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import type { ComposerDraftSeed } from '@/features/chat/composer/use-composer-editor';
import { useVoiceCall } from '@/features/voice/realtime/voice-call-context';
import { isElectron } from '@/lib/electron-env';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { ASSISTANT_TASKS_TAB_ID, useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { AssistantAvatar, type AssistantAppearance, type AssistantAvatarActivity } from './assistant-avatar';
import {
  createAssistant,
  fetchAssistant,
  notifyAssistantUpdated,
  type AssistantRecord,
} from './assistant-api';
import {
  AssistantAvatarFlightOverlay,
  beginAssistantAvatarFlight,
  cancelAssistantAvatarFlight,
  completePendingAssistantAvatarFlight,
  isAssistantAvatarAnchorHidden,
  registerAssistantAvatarAnchor,
  useAssistantAvatarFlightStore,
} from './assistant-avatar-flight';
import { AssistantOnboarding } from './assistant-onboarding';
import { OneShotFollowUpDialog } from '../proactive/one-shot-follow-up';
import { AssistantProfileSettings } from './assistant-profile-settings';
import { AssistantWorkStatusTicker } from './assistant-work-status-ticker';
import { useAssistantWorkOverview, useRefreshAssistantWork, type AssistantWorkStatusItem } from './use-assistant-work';

function PersonalHeaderIdentityButton({
  buttonRef,
  appearance,
  agentId,
  activity,
  title,
  summary,
  statusItems,
  zh,
  taskPanelOpen,
  onOpen,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  appearance: AssistantAppearance;
  agentId: string;
  activity: AssistantAvatarActivity;
  title: string;
  summary: string;
  statusItems: AssistantWorkStatusItem[];
  zh: boolean;
  taskPanelOpen: boolean;
  onOpen: () => void;
}) {
  const avatarAnchorRef = useRef<HTMLSpanElement>(null);
  const avatarHidden = useAssistantAvatarFlightStore(state => isAssistantAvatarAnchorHidden(state, 'header'));
  const pendingToHeaderId = useAssistantAvatarFlightStore(state => state.pending?.to === 'header' ? state.pending.id : null);
  const returningToHeader = useAssistantAvatarFlightStore(state => state.pending?.to === 'header' || state.active?.to === 'header');
  const justLanded = useAssistantAvatarFlightStore(state => state.justLanded?.anchor === 'header' ? state.justLanded.id : null);

  useLayoutEffect(() => {
    const node = avatarAnchorRef.current;
    registerAssistantAvatarAnchor('header', node, () => ({ appearance, agentId, activity }));
    return () => registerAssistantAvatarAnchor('header', null, () => ({ appearance, agentId, activity }));
  }, [activity, agentId, appearance]);

  useLayoutEffect(() => {
    if (pendingToHeaderId === null) return;
    if (completePendingAssistantAvatarFlight('header', avatarAnchorRef.current)) return;
    const frame = window.requestAnimationFrame(() => {
      completePendingAssistantAvatarFlight('header', avatarAnchorRef.current);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pendingToHeaderId]);

  return (
    <button
      ref={buttonRef}
      type="button"
      data-personal-tasks-trigger
      aria-controls="app-workspace-panel"
      aria-expanded={taskPanelOpen}
      aria-describedby={statusItems.length > 0 ? 'personal-work-status' : undefined}
      aria-label={zh ? `${title} 的任务` : `${title}'s tasks`}
      title={statusItems.length > 1 ? statusItems.map(item => item.text).join('\n') : (summary || title)}
      onClick={() => {
        beginAssistantAvatarFlight('header', 'panel', { appearance, agentId, activity });
        onOpen();
      }}
      className="personal-header-identity group/identity flex min-w-0 max-w-full flex-col items-center gap-1 rounded-2xl px-1.5 pb-0.5 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:gap-1.5"
    >
      <span
        ref={avatarAnchorRef}
        data-assistant-avatar-anchor="header"
        data-activity={activity}
        data-avatar-flight-hidden={avatarHidden ? 'true' : undefined}
        data-avatar-landed={justLanded ? 'true' : undefined}
        className={`assistant-header-avatar-ring relative grid size-16 shrink-0 place-items-center rounded-full border border-edge-subtle bg-surface-base sm:size-20 @max-[26rem]/assistant-chat:size-14 ${avatarHidden ? 'opacity-0' : ''}`}
      >
        <AssistantAvatar appearance={appearance} agentId={agentId} activity={activity} lively className="relative z-10 size-full" />
      </span>
      <span className={`personal-identity-label w-fit max-w-[min(16rem,100%)] min-w-0 overflow-hidden rounded-2xl px-3 py-1 transition-[opacity,transform,background-color] duration-300 ease-out motion-reduce:transition-none sm:max-w-[min(18rem,100%)] ${returningToHeader ? 'translate-y-1 opacity-0' : 'translate-y-0 opacity-100'}`}>
        <span className="block truncate text-[0.9375rem] leading-5 font-semibold text-fg sm:text-base">{title}</span>
        {statusItems.length > 0 ? (
          <AssistantWorkStatusTicker
            id="personal-work-status"
            items={statusItems}
            paused={taskPanelOpen}
            className="text-xs leading-4 text-fg-muted"
          />
        ) : null}
      </span>
    </button>
  );
}

export type { AssistantRecord } from './assistant-api';
type ModelOption = { id: string; name: string };
export function AssistantPage() {
  const navigate = useNavigate();
  const routerLocation = useLocation();
  const voiceCall = useVoiceCall();
  const voiceCallRef = useRef(voiceCall);
  voiceCallRef.current = voiceCall;
  const zh = useLocaleStore(state => state.language) === 'zh';
  const setPageHeader = usePageHeaderStore(state => state.setPageHeader);
  const clearPageHeader = usePageHeaderStore(state => state.clearPageHeader);
  const [record, setRecord] = useState<AssistantRecord | null>(null);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [avatarUploadFailed, setAvatarUploadFailed] = useState(false);
  const [initialDraftSeed, setInitialDraftSeed] = useState<ComposerDraftSeed | null>(null);
  const [initialAutoSendSeed, setInitialAutoSendSeed] = useState<{ id: number; text: string } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const settingsButtonRef = useRef<HTMLButtonElement>(null!);
  const headerActionsRef = useRef<HTMLDivElement>(null!);
  const [headerBoundary, setHeaderBoundary] = useState<HTMLElement | null>(null);
  const registerHeaderActions = useCallback((element: HTMLDivElement | null) => {
    headerActionsRef.current = element!;
    setHeaderBoundary(element?.closest<HTMLElement>('[data-app-chat-shell]') ?? null);
  }, []);
  const tasksButtonRef = useRef<HTMLButtonElement>(null);
  const settingsPopoverRef = useRef<HTMLDivElement>(null);
  const conversationId = record?.state === 'ready' ? record.conversationId : undefined;
  const taskPanelOpen = useRightWorkspaceStore(state => {
    const pane = conversationId ? state.panes[conversationId] : undefined;
    const active = pane?.tabs.find(tab => tab.id === pane.activeId);
    return pane?.open === true && (pane.activeId === ASSISTANT_TASKS_TAB_ID
      || (pane.assistantDetailsOpen === true && (active?.kind === 'file' || active?.kind === 'browser')));
  });
  const { avatarState, summary, statusItems, refreshWork, refreshPrompt } = useAssistantWorkOverview(conversationId, zh);
  useRefreshAssistantWork(conversationId, refreshWork, refreshPrompt);
  const openSettings = useCallback(() => navigate('/settings/assistant', {
    state: { settingsBackPath: `${routerLocation.pathname}${routerLocation.search}${routerLocation.hash}` },
  }), [routerLocation.pathname, routerLocation.search, routerLocation.hash, navigate]);

  const setSettingsAnchor = useCallback((element: HTMLDivElement | null) => {
    settingsPopoverRef.current = element;
    voiceCallRef.current.setMiniAnchor(element);
  }, []);
  const closeTasks = useCallback(() => {
    if (conversationId && taskPanelOpen) useRightWorkspaceStore.getState().closeAssistantTasks(conversationId);
  }, [conversationId, taskPanelOpen]);
  const toggleQuickSettings = useCallback(() => {
    voiceCallRef.current.minimize();
    setShowSettings(open => !open);
  }, []);
  const toggleTasks = useCallback(() => {
    if (!conversationId) return;
    voiceCallRef.current.minimize();
    setShowSettings(false);
    if (taskPanelOpen) closeTasks();
    else useRightWorkspaceStore.getState().openAssistantTasks(conversationId);
  }, [closeTasks, conversationId, taskPanelOpen]);

  useEffect(() => {
    if (voiceCall.expanded) setShowSettings(false);
  }, [voiceCall.expanded]);

  const recordRef = useRef(record);
  const avatarStateRef = useRef(avatarState);
  useLayoutEffect(() => {
    recordRef.current = record;
    avatarStateRef.current = avatarState;
  }, [avatarState, record]);

  useEffect(() => {
    if (!conversationId) return;
    const isTaskPanelShown = (pane: { open?: boolean; activeId?: string | null; assistantDetailsOpen?: boolean; tabs?: Array<{ id: string; kind: string }> } | undefined) => {
      const active = pane?.tabs?.find(tab => tab.id === pane.activeId);
      return pane?.open === true && (pane.activeId === ASSISTANT_TASKS_TAB_ID
        || (pane.assistantDetailsOpen === true && (active?.kind === 'file' || active?.kind === 'browser')));
    };
    return useRightWorkspaceStore.subscribe((state, previous) => {
      if (isTaskPanelShown(previous.panes[conversationId]) && !isTaskPanelShown(state.panes[conversationId])) {
        const currentRecord = recordRef.current;
        beginAssistantAvatarFlight('panel', 'header', currentRecord?.state === 'ready' ? {
          appearance: currentRecord.appearance,
          agentId: currentRecord.agentId,
          activity: avatarStateRef.current,
        } : undefined);
      }
    });
  }, [conversationId]);

  useEffect(() => cancelAssistantAvatarFlight, []);

  useEffect(() => {
    const updateProfile = (event: Event) => {
      const next = (event as CustomEvent<AssistantRecord | null>).detail;
      if (next) setRecord(next);
    };
    window.addEventListener('assistant-updated', updateProfile);
    return () => window.removeEventListener('assistant-updated', updateProfile);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [personal, configuredModels] = await Promise.all([
        fetchAssistant(),
        fetchConfiguredModelsCached().catch(() => []),
      ]);
      let nextRecord = personal.payload;
      if (!nextRecord && isElectron() && configuredModels.length > 0) {
        try {
          const created = await createAssistant({ displayName: 'Ada', appearance: 'loopi' });
          nextRecord = created.payload;
        } catch {
          // Fall back to manual onboarding if auto-provisioning fails.
        }
      }
      setRecord(nextRecord);
      notifyAssistantUpdated(nextRecord);
      if (nextRecord) window.dispatchEvent(new Event('session-updated'));
      setModels(configuredModels.map(model => ({ id: `${model.provider}/${model.id}`, name: model.name })));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const queryFollowUpId = new URLSearchParams(routerLocation.search).get('followUp');
  const clearQueryFollowUp = useCallback(() => {
    const params = new URLSearchParams(routerLocation.search);
    params.delete('followUp');
    const nextSearch = params.toString();
    navigate(`${routerLocation.pathname}${nextSearch ? `?${nextSearch}` : ''}`, { replace: true, state: routerLocation.state });
  }, [navigate, routerLocation.pathname, routerLocation.search, routerLocation.state]);

  useEffect(() => {
    if (record?.state !== 'ready') return;
    const state = routerLocation.state as {
      attachTaskContext?: ComposerContextRef;
      assistantHandoff?: AssistantCreationHandoff;
    } | null;
    const handoff = state?.assistantHandoff;
    if (handoff) {
      const seed = resolveAssistantCreationSeed(handoff);
      const seedId = Date.now();
      if (handoff.autoSend && seed.text.trim()) {
        setInitialAutoSendSeed({ id: seedId, text: seed.text });
      } else {
        setInitialDraftSeed({
          id: seedId,
          text: seed.text,
          ...(seed.caretOffset !== undefined ? { caretOffset: seed.caretOffset } : {}),
        });
      }
      const contextRefs = handoff.contextRefs;
      if (contextRefs && contextRefs.length > 0) {
        window.requestAnimationFrame(() => {
          dispatchFillChatComposer(seed.text, undefined, contextRefs, {
            conversationId: record.conversationId,
            replace: true,
            ...(seed.caretOffset !== undefined ? { caretOffset: seed.caretOffset } : {}),
          });
        });
      }
      navigate(`${routerLocation.pathname}${routerLocation.search}${routerLocation.hash}`, { replace: true, state: null });
      return;
    }
    const taskRef = state?.attachTaskContext;
    if (!taskRef || taskRef.kind !== 'task' || !taskRef.sourceId) return;
    const frame = window.requestAnimationFrame(() => {
      dispatchFillChatComposer('', undefined, [taskRef]);
      navigate(`${routerLocation.pathname}${routerLocation.search}${routerLocation.hash}`, { replace: true, state: null });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [navigate, record?.conversationId, record?.state, routerLocation.hash, routerLocation.pathname, routerLocation.search, routerLocation.state]);

  // Clear the shell header only when leaving AssistantPage; clearing inside the
  // update effect transiently resets header state on every status change.
  useLayoutEffect(() => () => clearPageHeader(), [clearPageHeader]);

  useLayoutEffect(() => {
    const ready = record?.state === 'ready';
    const callLabel = zh ? '语音通话' : 'Voice call';
    const callClass = 'touch-target inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-full bg-surface-hover/90 px-3.5 text-sm font-medium text-fg transition-[background-color,transform] duration-150 hover:bg-surface-active active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-surface-active motion-reduce:transition-colors motion-reduce:active:scale-100';
    const openCall = () => {
      setShowSettings(false);
      if (!ready) return;
      if (voiceCallRef.current.expanded) {
        voiceCallRef.current.minimize();
        return;
      }
      const anchor = headerActionsRef.current;
      voiceCallRef.current.open({ conversationId: record.conversationId, name: record.displayName }, anchor ? {
        anchor,
        avatar: <AssistantAvatar appearance={record.appearance} agentId={record.agentId} className="size-full" />,
      } : undefined);
    };
    const avatar = ready ? record.appearance : 'loopi';
    const title = ready ? record.displayName : 'Ada';
    setPageHeader({
      startExtra: null,
      assistantChat: ready ? (taskPanelOpen ? 'controls' : 'identity') : undefined,
      main: <div className="flex min-w-0 justify-center">
        <h1 className="sr-only">{title}</h1>
        {taskPanelOpen ? null : ready ? <PersonalHeaderIdentityButton
          buttonRef={tasksButtonRef}
          appearance={avatar}
          agentId={record.agentId}
          activity={avatarState}
          title={title}
          summary={summary}
          statusItems={statusItems}
          zh={zh}
          taskPanelOpen={taskPanelOpen}
          onOpen={toggleTasks}
        /> : <div className="flex items-center gap-2"><AssistantAvatar appearance={avatar} className="size-8" /><span className="text-sm font-semibold">{title}</span></div>}
      </div>,
      end: ready ? <div ref={registerHeaderActions} className="flex items-center gap-1.5 sm:gap-2">
        <button type="button" aria-haspopup="dialog" aria-expanded={voiceCall.expanded} onClick={openCall} className={callClass} aria-label={callLabel} title={callLabel}><Phone className="size-4" strokeWidth={1.75} aria-hidden /><span className="hidden @min-[32rem]/assistant-header:inline">{zh ? '通话' : 'Call'}</span></button>
        <button ref={settingsButtonRef} type="button" onClick={toggleQuickSettings} aria-haspopup="dialog" aria-expanded={showSettings} className={callClass} aria-label={zh ? `${title} 设置` : `${title} settings`}><Settings2 className="size-4" strokeWidth={1.75} aria-hidden /><span className="hidden @min-[32rem]/assistant-header:inline">{zh ? '设置' : 'Settings'}</span></button>
      </div> : null,
    });
  }, [avatarState, record, registerHeaderActions, setPageHeader, showSettings, statusItems, summary, taskPanelOpen, toggleQuickSettings, toggleTasks, voiceCall.expanded, zh]);

  if (loading) return <div className="mx-auto w-full max-w-2xl space-y-5 px-6 py-12"><Skeleton className="h-20 w-20 rounded-full" /><Skeleton className="h-9 w-72" /><Skeleton className="h-44 w-full rounded-2xl" /></div>;

  if (error && !record) return <div role="alert" className="space-y-3 p-6 text-sm text-danger"><p>{error}</p><button type="button" onClick={() => void refresh()} className="text-accent hover:underline">{zh ? '重试' : 'Retry'}</button></div>;

  if (record?.state === 'ready') return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-surface-panel">
      {avatarUploadFailed && <div role="alert" className="flex shrink-0 items-center justify-between gap-3 border-b border-warning/30 bg-warning/5 px-5 py-3 text-sm text-fg-muted">
        <span>{zh ? '智能体已创建，头像上传未完成。可在资料设置中重新上传。' : 'Your agent is ready. Upload the avatar again in profile settings.'}</span>
        <button type="button" onClick={() => { setAvatarUploadFailed(false); openSettings(); }} className="shrink-0 text-accent hover:underline">{zh ? '打开设置' : 'Open settings'}</button>
      </div>}
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1"><ChatPage embedded personal draftSeed={initialDraftSeed} autoSendSeed={initialAutoSendSeed} personalWelcome={{ name: record.displayName, addressAs: record.userCallName ?? undefined, opening: zh ? '有什么想讨论或推进的事？直接告诉我就好。' : 'What would you like to discuss or move forward? Just tell me what is on your mind.' }} conversationId={record.conversationId} /></div>
      </div>
      <Popover.Root open={showSettings} onOpenChange={setShowSettings}>
        <Popover.Anchor virtualRef={headerActionsRef} />
        <Popover.Portal>
          <Popover.Content ref={setSettingsAnchor} side="bottom" align="end" sideOffset={12} collisionPadding={12} collisionBoundary={headerBoundary ?? undefined}
            aria-label={zh ? `${record.displayName} 快捷设置` : `${record.displayName} quick settings`}
            onInteractOutside={event => {
              if (event.target instanceof Node && (settingsButtonRef.current?.contains(event.target) || tasksButtonRef.current?.contains(event.target) || settingsPopoverRef.current?.contains(event.target) || (event.target instanceof Element && event.target.closest('[data-voice-call-mini]')))) event.preventDefault();
            }}
            className={`xopc-session-context-popover data-[state=closed]:pointer-events-none z-50 flex h-[min(25rem,calc(100dvh-6rem))] ${voiceCall.active ? 'max-h-[min(var(--radix-popover-content-available-height),calc(100dvh-12rem))]' : 'max-h-[var(--radix-popover-content-available-height)]'} min-h-0 w-[min(22rem,calc(100vw-1.5rem))] max-w-[var(--radix-popover-content-available-width)] flex-col overflow-hidden rounded-2xl border border-edge-subtle bg-surface-overlay shadow-float outline-none`}>
            <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-2">
              <h2 className="text-sm font-semibold text-fg">{zh ? '快捷设置' : 'Quick settings'}</h2>
              <Popover.Close className="touch-target -mr-2 rounded-lg p-2 text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" aria-label={zh ? '关闭设置' : 'Close settings'}><X className="size-4" /></Popover.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-3">
              <AssistantProfileSettings zh={zh} onOpenVoiceServices={openSettings} compact />
            </div>
            <div className="shrink-0 border-t border-edge-subtle px-3 py-2">
              <button type="button" onClick={openSettings} className="touch-target w-full rounded-full bg-surface-hover px-4 py-2 text-center text-sm font-medium text-fg hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">{zh ? '更多设置' : 'More settings'}</button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <AssistantAvatarFlightOverlay />
      {queryFollowUpId && (
        <OneShotFollowUpDialog
          followUpId={queryFollowUpId}
          open={Boolean(queryFollowUpId)}
          onOpenChange={open => { if (!open) clearQueryFollowUp(); }}
        />
      )}
    </div>
  );

  return <AssistantOnboarding modelsAvailable={models.length > 0} onCreated={(created, avatarFailed, initialPrompt) => {
    if (initialPrompt) setInitialAutoSendSeed({ id: Date.now(), text: initialPrompt });
    setRecord(created);
    setAvatarUploadFailed(avatarFailed);
    window.dispatchEvent(new CustomEvent('assistant-updated', { detail: created }));
    window.dispatchEvent(new Event('session-updated'));
  }} />;


}
