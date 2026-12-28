import { PanelRight, Globe, FileText, Folders, FolderOpen, ListTodo, Maximize2, MessageSquare, Minimize2, Play, Plus, SquareTerminal, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';

import { FileIcon } from '@/features/file-tree/file-icon';
import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { useBrowserEvents } from '@/features/browser/use-browser-events';
import { closeEmbeddedBrowser, useEmbeddedBrowserStore } from '@/features/browser/browser-store';
import { WorkspaceColumn } from '@/components/shell/workspace-column';
import { beginAssistantAvatarFlight, completePendingAssistantAvatarFlight } from '@/features/assistant/assistant-avatar-flight';
import { detectPreviewFileType } from '@/features/preview-runtime/detect-preview-file';

const SideChatColumn = lazy(() =>
  import('@/features/side-chat/side-chat-column').then((m) => ({ default: m.SideChatColumn })),
);

const BrowserPreviewPanel = lazy(() =>
  import('@/features/browser/browser-preview-panel').then((m) => ({ default: m.BrowserPreviewPanel })),
);
const UiSurfaceSidepaneHost = lazy(() =>
  import('@/features/chat/ui-surface/ui-surface-sidepane-host').then((m) => ({ default: m.UiSurfaceSidepaneHost })),
);
const BrowserTabView = lazy(() =>
  import('@/features/browser/browser-tab').then((m) => ({ default: m.BrowserTabView })),
);
const AttachmentPreviewDialog = lazy(() =>
  import('@/features/chat/attachments/attachment-preview-dialog').then((m) => ({ default: m.AttachmentPreviewDialog })),
);
const AssistantTaskPanel = lazy(() =>
  import('@/features/assistant/assistant-task-panel').then((m) => ({ default: m.AssistantTaskPanel })),
);
const WorkspaceFilePreviewPanel = lazy(() =>
  import('@/features/workspace/workspace-file-preview-dialog').then((m) => ({ default: m.WorkspaceFilePreviewPanel })),
);
const FileReferencePreviewPanel = lazy(() =>
  import('@/features/workspace/file-reference-preview').then((m) => ({ default: m.FileReferencePreviewPanel })),
);
import { LazyWorkspaceTerminalTab } from '@/features/chat/terminal/lazy-workspace-terminal-tab';
import { formatTerminalCwd } from '@/features/chat/terminal/workspace-terminal-registry';
import { cn } from '@/lib/cn';
import {
  APP_CLOSE_ACTIVE_EVENT,
  focusPrimaryChatComposer,
  getLastActiveRegion,
  isRightWorkspaceInteractionActive,
  setLastActiveRegion,
  type CloseActiveRequestDetail,
} from '@/lib/close-active-shortcut';
import { isElectron } from '@/lib/electron-env';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { SideChatLimitRecovery } from '@/features/side-chat/side-chat-limit-recovery';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { EMPTY_WORKSPACE_PANE, useRightWorkspaceStore, type FileTab, type TerminalTab } from '@/stores/right-workspace-store';
import { useSideChatStore } from '@/stores/side-chat-store';
import { useWorkspaceNavigation } from './workspace-navigation';
import { useWorkspaceMotion } from './use-workspace-motion';
import { useWorkspaceTabDrag } from './use-workspace-tab-drag';
import { useWorkspaceTreeInset } from './use-workspace-tree-inset';
import { WorkspaceStartPage } from './workspace-start-page';
import { canCloseFile } from './file-close-guards';
import { WorkspaceFileTargetsContext, WorkspaceOwnerContext, WorkspaceTreeControlContext } from './workspace-context';

const buttonClass = 'inline-flex size-9 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

function BrowserTabStatusIcon({ tabId }: { tabId: string }) {
  const activeAgent = useEmbeddedBrowserStore(
    (s) => s.tabs[tabId]?.managed?.status === 'running' || s.tabs[tabId]?.control?.status === 'active',
  );
  return activeAgent
    ? <Play className="size-3 shrink-0 fill-current text-fg" aria-hidden />
    : <Globe className="size-4 shrink-0" aria-hidden />;
}

export function RightWorkspace({ scope, enabled = true, elevated = false, onDockedWidthChange }: { scope: string; enabled?: boolean; elevated?: boolean; onDockedWidthChange?: (width: number) => void }) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const panes = useRightWorkspaceStore((s) => s.panes);
  const pane = panes[scope] ?? EMPTY_WORKSPACE_PANE;
  const active = pane.tabs.find((tab) => tab.id === pane.activeId);
  const width = useRightWorkspaceStore((s) => s.width);
  const personalTasksWidth = useRightWorkspaceStore((s) => s.personalTasksWidth);
  const personalPreviewChatWidth = useRightWorkspaceStore((s) => s.personalPreviewChatWidth);
  const treeWidth = useRightWorkspaceStore((s) => s.treeWidth);
  const fileTreeOpen = useRightWorkspaceStore((s) => s.fileTreeOpen);
  const sideTreeOpen = useRightWorkspaceStore((s) => s.sideTreeOpen);
  const notice = useRightWorkspaceStore((s) => s.notices[scope]);
  const noticeCode = useRightWorkspaceStore((s) => s.noticeCodes[scope]);
  const localDraft = useChatSessionStore((s) => scope !== 'new' && s.sessions[scope]?.localDraft === true);
  const canCreateSideChat = scope !== 'new' && !localDraft;
  const fileStatus = useRightWorkspaceStore((s) => s.fileStatus);
  const newChatTerminal = useRightWorkspaceStore((s) => s.newChatTerminal);
  const sideTabs = useSideChatStore((s) => s.tabs);
  const sidePanes = useSideChatStore((s) => s.panes);
  const pending = useSideChatStore((s) => s.pendingCreate);
  const creating = useSideChatStore((s) => s.creatingRequests[scope]);
  const creatingSideChat = Boolean(creating || pending?.parentConversationId === scope);
  const token = useGatewayStore((s) => s.conversationId);
  const { pathname, search } = useLocation();
  const panelRef = useRef<HTMLElement>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(1200);
  const dragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanup.current?.(), []);
  const [resizing, setResizing] = useState(false);
  const [treeOverlay, setTreeOverlay] = useState(false);
  const treeOverlayInset = useWorkspaceTreeInset(panelRef, treeOverlay, pane.activeId);
  const [browserTreeOpen, setBrowserTreeOpen] = useState(false);
  const [terminalTreeOpen, setTerminalTreeOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [closing, setClosing] = useState<string | null>(null);
  const [browserError, setBrowserError] = useState('');
  const [saveFailed, setSaveFailed] = useState<string | null>(null);
  const [discardRequested, setDiscardRequested] = useState(false);
  const store = useRightWorkspaceStore.getState();
  const visible = enabled && pane.open;
  const assistantWorkspace = pathname === '/assistant' && !elevated;
  const personalTasks = assistantWorkspace && active?.kind === 'personal-tasks';
  const hasPersonalTasks = assistantWorkspace && pane.tabs.some(tab => tab.kind === 'personal-tasks');
  const personalPreview = assistantWorkspace && (active?.kind === 'file' || active?.kind === 'browser' || active?.kind === 'browser-preview');
  const assistantBrowserModal = visible && assistantWorkspace && (active?.kind === 'browser' || active?.kind === 'browser-preview');
  const floatingPersonalTasks = visible && personalPreview && !assistantBrowserModal && pane.assistantDetailsOpen === true;
  const workspaceTabs = personalPreview ? pane.tabs.filter(tab => tab.kind !== 'personal-tasks') : pane.tabs;
  const tabDrag = useWorkspaceTabDrag({
    containerRef: tabListRef,
    tabCount: workspaceTabs.length,
    onReorder: (draggedId, targetId, position) => store.reorderTabs(draggedId, targetId, position, scope),
  });
  const singleFileHeader = personalPreview && active?.kind === 'file' && !active.reference && workspaceTabs.length === 1;
  const showWorkspaceTabs = !singleFileHeader && (!personalTasks || workspaceTabs.length > 1);
  const taskDock = useRef<HTMLDivElement>(null);
  const taskOverlay = useRef<HTMLDivElement>(null);
  const taskOverlayClose = useRef<HTMLButtonElement>(null);
  const taskScrollPositions = useRef(new WeakMap<HTMLElement, number>());
  const [taskPanelHost] = useState(() => {
    const host = document.createElement('div');
    host.className = 'flex min-h-0 flex-1 flex-col';
    return host;
  });
  useLayoutEffect(() => {
    const rememberScroll = (event: Event) => {
      const panel = event.target;
      if (panel instanceof HTMLElement && panel.matches('[role="tabpanel"]') && panel.getClientRects().length) {
        taskScrollPositions.current.set(panel, panel.scrollTop);
      }
    };
    taskPanelHost.addEventListener('scroll', rememberScroll, true);
    return () => taskPanelHost.removeEventListener('scroll', rememberScroll, true);
  }, [taskPanelHost]);
  // Moving the host retains React state, but the browser may reset its scroll containers.
  useLayoutEffect(() => {
    const target = floatingPersonalTasks ? taskOverlay.current : taskDock.current;
    if (!target) return;
    if (taskPanelHost.parentElement !== target) target.appendChild(taskPanelHost);
    if (!personalTasks && !floatingPersonalTasks) return;
    completePendingAssistantAvatarFlight('panel', taskPanelHost.querySelector<HTMLElement>('[data-assistant-avatar-anchor="panel"]'));
    taskPanelHost.querySelectorAll<HTMLElement>('[role="tabpanel"]:not([hidden])').forEach(panel => {
      panel.scrollTop = taskScrollPositions.current.get(panel) ?? 0;
    });
  }, [floatingPersonalTasks, hasPersonalTasks, personalTasks, taskPanelHost, visible]);
  useLayoutEffect(() => {
    if (floatingPersonalTasks) taskOverlayClose.current?.focus({ preventScroll: true });
  }, [floatingPersonalTasks]);
  const motionContextKey = enabled ? `${assistantWorkspace ? 'assistant' : 'workspace'}:${scope}` : '';
  const present = useWorkspaceMotion(panelRef, visible, personalTasks ? 'personal' : 'default', motionContextKey);
  const exitingPersonalTasks = present && !visible && assistantWorkspace && (personalTasks || !active);
  useLayoutEffect(() => {
    if (!visible && panelRef.current?.contains(document.activeElement)) {
      const selector = personalTasks ? '[data-personal-tasks-trigger]' : '[data-workspace-trigger]';
      const trigger = document.querySelector<HTMLElement>(selector);
      if (trigger) trigger.focus();
      else {
        const frame = requestAnimationFrame(() => {
          if (document.activeElement === document.body || panelRef.current?.contains(document.activeElement)) {
            document.querySelector<HTMLElement>(selector)?.focus();
          }
        });
        return () => cancelAnimationFrame(frame);
      }
    }
  }, [personalTasks, visible]);
  const workspaceExpanded = expanded && !personalTasks;
  const defaultPreviewChatWidth = Math.min(420, Math.round(available * 0.3));
  const minPanelWidth = personalTasks ? 300
    : personalPreview ? Math.max(460, Math.round(available * 0.4)) : 460;
  const chatMinimum = personalPreview ? 280 : 380;
  const maxPanelWidth = Math.max(minPanelWidth, available - chatMinimum);
  const single = available < (personalTasks ? 760 : 840);
  const taskDrawer = personalTasks && single;
  const treePreference = active?.kind === 'browser' ? browserTreeOpen : active?.kind === 'terminal' ? terminalTreeOpen : active?.kind === 'sidechat' ? sideTreeOpen : fileTreeOpen;
  const clampPanelWidth = (value: number) => Math.max(minPanelWidth, Math.min(maxPanelWidth, value));
  const preferredWidth = personalTasks ? personalTasksWidth || 396
    : personalPreview ? available - (personalPreviewChatWidth || defaultPreviewChatWidth)
      : width || available * 0.6;
  const panelWidth = active ? clampPanelWidth(preferredWidth) : 320;
  const setPanelWidth = personalTasks ? store.setPersonalTasksWidth
    : personalPreview ? (value: number) => store.setPersonalPreviewChatWidth(value === 0 ? 0 : available - value)
      : store.setWidth;
  useLayoutEffect(() => {
    onDockedWidthChange?.(visible && !single && !workspaceExpanded && !assistantBrowserModal ? panelWidth : 0);
  }, [assistantBrowserModal, onDockedWidthChange, panelWidth, single, visible, workspaceExpanded]);
  useLayoutEffect(() => {
    if (visible && present && personalTasks) {
      const target = taskDrawer && showWorkspaceTabs ? '[role="tab"][aria-selected="true"]' : '[data-personal-task-close]';
      panelRef.current?.querySelector<HTMLElement>(target)?.focus();
    }
  }, [personalTasks, present, showWorkspaceTabs, taskDrawer, visible]);
  const treeHome = active?.kind === 'files';
  const fileLayout = treeHome || active?.kind === 'file';
  const contentWidth = single || workspaceExpanded ? available : panelWidth;
  const minimumPreviewWidth = fileLayout ? 240 : 460;
  const inlineTreeWidth = Math.min(treeWidth, Math.max(200, contentWidth - minimumPreviewWidth - 8));
  const canSplitTree = contentWidth >= minimumPreviewWidth + inlineTreeWidth + 8;
  const treeVisible = treeHome || ((active?.kind === 'file' || active?.kind === 'sidechat' || active?.kind === 'browser' || active?.kind === 'terminal') && treePreference && canSplitTree);
  const treeOnly = treeHome && !canSplitTree;
  const treeShown = treeVisible || treeOverlay;
  const file = active?.kind === 'file' ? active : undefined;
  const treeScope = useMemo(() => ({
    conversationId: file?.path ? file.conversationId : scope !== 'new' ? scope : undefined,
    projectId: file?.path ? file.projectId : new URLSearchParams(search).get('projectId') ?? undefined,
    agentId: file?.agentId,
  }), [file?.agentId, file?.conversationId, file?.path, file?.projectId, scope, search]);
  const treeKey = JSON.stringify(treeScope);
  const [trees, setTrees] = useState<Record<string, typeof treeScope>>({});
  useLayoutEffect(() => {
    store.setScope(scope);
  }, [scope, store]);
  useEffect(() => {
    if (visible) setTrees((current) => current[treeKey] ? current : { ...current, [treeKey]: treeScope });
  }, [treeKey, treeScope, visible]);
  useLayoutEffect(() => {
    const parent = panelRef.current?.parentElement;
    if (!parent) return;
    const update = () => setAvailable(parent.clientWidth || window.innerWidth);
    update();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(parent);
    window.addEventListener('resize', update);
    return () => { observer?.disconnect(); window.removeEventListener('resize', update); };
  }, []);
  useEffect(() => {
    for (const tab of sideTabs) {
      if (!useRightWorkspaceStore.getState().panes[tab.parentConversationId]?.tabs.some((t) => t.id === `side:${tab.id}`)) {
        store.addSideChat(tab.id, tab.title, tab.parentConversationId, false);
      }
    }
  }, [sideTabs, store]);
  useEffect(() => { setTreeOverlay(false); }, [pane.activeId, scope]);
  useEffect(() => { if (canSplitTree) setTreeOverlay(false); }, [canSplitTree]);
  useEffect(() => { setSaveFailed(null); setDiscardRequested(false); setBrowserError(''); }, [scope]);
  useEffect(() => { if (!visible || personalTasks) setExpanded(false); }, [personalTasks, visible]);
  useEffect(() => {
    if (!visible && getLastActiveRegion() === 'right-workspace') {
      setLastActiveRegion('main');
    }
  }, [visible]);
  useEffect(() => {
    const node = tabListRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    node?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [available, expanded, pane.activeId]);
  useEffect(() => {
    useRightWorkspaceStore.getState().syncPreview({
      path: file?.path ?? null,
      projectId: file?.projectId ?? null,
      conversationId: file?.conversationId ?? null,
      line: file?.line ?? null,
      resultRevision: file?.resultRevision,
    });
  }, [file]);
  useEffect(() => {
    const closeMenu = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (discardRequested) { event.preventDefault(); setDiscardRequested(false); return; }
      if (floatingPersonalTasks && taskOverlay.current?.contains(document.activeElement)) {
        event.preventDefault();
        closeFloatingTasks(true);
        return;
      }
      if (workspaceExpanded || treeOverlay) { event.preventDefault(); setExpanded(false); setTreeOverlay(false); return; }
      if (visible && personalTasks && panelRef.current?.contains(document.activeElement)) {
        event.preventDefault();
        beginAssistantAvatarFlight('panel', 'header');
        store.setOpen(false, scope);
      }
    };
    window.addEventListener('keydown', closeMenu);
    return () => window.removeEventListener('keydown', closeMenu);
  }, [discardRequested, floatingPersonalTasks, personalTasks, scope, store, treeOverlay, visible, workspaceExpanded]);

  const closeActiveStateRef = useRef({
    active,
    closeBrowser,
    closeFile,
    closeTerminal,
    closeFloatingTasks,
    closeAssistantTasksPanel,
    floatingPersonalTasks,
    personalTasks,
    scope,
    select,
    single,
    store,
    visible,
    workspaceExpanded,
    workspaceTabs,
  });
  closeActiveStateRef.current = {
    active,
    closeBrowser,
    closeFile,
    closeTerminal,
    closeFloatingTasks,
    closeAssistantTasksPanel,
    floatingPersonalTasks,
    personalTasks,
    scope,
    select,
    single,
    store,
    visible,
    workspaceExpanded,
    workspaceTabs,
  };

  useEffect(() => {
    const onCloseActive = (event: Event) => {
      if (event.defaultPrevented) return;
      const current = closeActiveStateRef.current;
      const detail = (event as CustomEvent<CloseActiveRequestDetail>).detail;
      const activeElement = document.activeElement;
      if (
        current.floatingPersonalTasks
        && activeElement
        && (taskOverlay.current?.contains(activeElement) || activeElement.closest('[data-personal-preview-details]'))
      ) {
        event.preventDefault();
        current.closeFloatingTasks(true);
        return;
      }
      if (!current.visible || !current.active) return;
      if (!isRightWorkspaceInteractionActive({
        panelEl: panelRef.current,
        overlayEl: taskOverlay.current,
        embeddedBrowserFocused: detail?.embeddedBrowserFocused,
        coveringViewport: current.single || current.workspaceExpanded,
      })) {
        return;
      }
      event.preventDefault();
      const tab = current.active;
      const hasRemainingTabs = current.workspaceTabs.length > 1;
      if (tab.kind === 'file') void current.closeFile(tab.id);
      else if (tab.kind === 'browser') void current.closeBrowser(tab.id);
      else if (tab.kind === 'terminal') current.closeTerminal(tab.id);
      else if (tab.kind === 'sidechat') {
        window.dispatchEvent(new CustomEvent('workspace-close-sidechat', { detail: tab.sideChatId }));
      } else if (tab.kind === 'personal-tasks' && current.personalTasks) {
        current.closeAssistantTasksPanel();
      } else {
        current.store.remove(tab.id, current.scope);
      }
      setLastActiveRegion(hasRemainingTabs ? 'right-workspace' : 'main');
      if (!hasRemainingTabs && tab.kind === 'terminal') {
        requestAnimationFrame(() => { focusPrimaryChatComposer(); });
      }
    };
    window.addEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
    return () => window.removeEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
  }, []);

  useEffect(() => {
    if (!visible) return;
    const isMac = window.electronAPI?.platform
      ? window.electronAPI.platform === 'darwin'
      : /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      const current = closeActiveStateRef.current;
      const isPrevTab =
        (isMac && event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey
          && (event.code === 'BracketLeft' || event.key === '[' || event.key === '{'))
        || (!isMac && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key === 'PageUp');
      const isNextTab =
        (isMac && event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey
          && (event.code === 'BracketRight' || event.key === ']' || event.key === '}'))
        || (!isMac && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key === 'PageDown');
      if ((isPrevTab || isNextTab) && current.workspaceTabs.length > 1) {
        const index = current.workspaceTabs.findIndex((tab) => tab.id === current.active?.id);
        if (index >= 0) {
          event.preventDefault();
          const delta = isPrevTab ? -1 : 1;
          const next = current.workspaceTabs[(index + delta + current.workspaceTabs.length) % current.workspaceTabs.length];
          if (next) current.select(next.id);
        }
        return;
      }
      const isNewWorkspaceTab =
        !event.altKey && !event.shiftKey && event.key.toLowerCase() === 't'
        && (isMac ? (event.metaKey && !event.ctrlKey) : (isElectron() && event.ctrlKey && !event.metaKey));
      if (
        isNewWorkspaceTab
        && !current.personalTasks
        && isRightWorkspaceInteractionActive({
          panelEl: panelRef.current,
          overlayEl: taskOverlay.current,
          coveringViewport: current.single || current.workspaceExpanded,
        })
      ) {
        event.preventDefault();
        current.store.openTools(current.scope);
        setLastActiveRegion('right-workspace');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible]);

  useWorkspaceNavigation(scope, pane, enabled && !elevated);
  useBrowserEvents();

  async function closeBrowser(id: string) {
    if (closing) return;
    setClosing(id);
    setBrowserError('');
    try { if (await closeEmbeddedBrowser(id)) store.remove(id, scope); }
    catch (error) { setBrowserError(error instanceof Error ? error.message : String(error)); }
    finally { setClosing(null); }
  }
  async function closeFile(id: string, discard = false) {
    if (closing) return;
    setClosing(id);
    try {
      if (!discard && !await canCloseFile(id)) { setSaveFailed(id); return; }
      store.remove(id, scope);
      setSaveFailed(null);
      setDiscardRequested(false);
    } finally { setClosing(null); }
  }
  function closeTerminal(id: string) {
    store.remove(id, scope);
  }
  function tabTitle(tab: (typeof pane.tabs)[number]) {
    if (tab.kind === 'home') return zh ? '新标签页' : 'New tab';
    if (tab.kind === 'browser-preview') return zh ? '浏览器预览' : tab.title;
    if (tab.kind === 'browser' && tab.title === 'Browser') return zh ? '浏览器' : 'Browser';
    if (tab.kind === 'terminal') return tab.title === 'Terminal' ? (zh ? '终端' : 'Terminal') : tab.title;
    if (tab.kind === 'files') return zh ? '文件' : 'Files';
    if (tab.kind === 'personal-tasks') return zh ? '任务' : 'Tasks';
    return tab.title === 'Side chat' ? (zh ? '侧聊' : 'Side chat') : tab.title;
  }
  function select(id: string) {
    store.activate(id, scope);
  }
  function closeFloatingTasks(restoreFocus: boolean) {
    if (floatingPersonalTasks) beginAssistantAvatarFlight('panel', 'header');
    store.closeAssistantTasks(scope);
    if (restoreFocus) requestAnimationFrame(() => {
      const target = panelRef.current?.querySelector<HTMLElement>('[data-personal-preview-tasks]')
        ?? document.querySelector<HTMLElement>('[data-personal-tasks-trigger]');
      target?.focus({ preventScroll: true });
    });
  }
  function closeAssistantTasksPanel() {
    if (personalTasks) beginAssistantAvatarFlight('panel', 'header');
    store.setOpen(false, scope);
  }
  function toggleTree() {
    if (!active) return;
    if (treeOverlay) setTreeOverlay(false);
    else if (!treeVisible && !canSplitTree) setTreeOverlay(true);
    else if (active.kind === 'browser') setBrowserTreeOpen(!browserTreeOpen);
    else if (active.kind === 'terminal') setTerminalTreeOpen(!terminalTreeOpen);
    else store.setTreeOpen(active.kind === 'sidechat' ? 'sidechat' : 'file', !treePreference);
  }
  const treeControl = active && !treeHome && active.kind !== 'home' && active.kind !== 'ui-surface' && !personalTasks ? (
    <button
      type="button"
      className={cn(
        buttonClass,
        singleFileHeader && 'rounded-full border border-edge-subtle',
        treeShown && 'bg-accent-soft text-accent-fg',
        singleFileHeader && treeShown && 'border-accent/20',
      )}
      title={zh ? (treeShown ? '隐藏文件树' : '显示文件树') : (treeShown ? 'Hide file tree' : 'Show file tree')}
      aria-label={zh ? '切换文件树' : 'Toggle file tree'}
      aria-pressed={treeShown}
      onClick={toggleTree}
    >
      <Folders className="size-4" strokeWidth={1.75} aria-hidden />
    </button>
  ) : null;
  function drag(event: ReactPointerEvent<HTMLDivElement>, tree = false) {
    if (event.button !== 0 || dragCleanup.current) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = tree ? inlineTreeWidth : panelWidth;
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    setResizing(true);
    let committed = startWidth;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      const value = startWidth + startX - e.clientX;
      committed = tree ? Math.max(200, Math.min(320, contentWidth - minimumPreviewWidth - 8, value)) : clampPanelWidth(value);
      const node = tree ? panelRef.current?.querySelector<HTMLElement>('[data-workspace-tree]') : panelRef.current;
      if (node) node.style.width = `${committed}px`;
      if (!tree && floatingPersonalTasks && taskOverlay.current?.parentElement) {
        taskOverlay.current.parentElement.style.right = `${committed + 8}px`;
      }
    };
    const stop = (e?: PointerEvent) => {
      if (e && e.pointerId !== event.pointerId) return;
      if (tree) store.setTreeWidth(committed); else setPanelWidth(committed);
      dragCleanup.current = null;
      setResizing(false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    dragCleanup.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  }
  const openSideParents = Object.entries(sidePanes).filter(([, p]) => p.open).map(([id]) => id);
  const sideParents = [...new Set([
    ...sideTabs.map((t) => t.parentConversationId),
    ...openSideParents,
    ...(pending ? [pending.parentConversationId] : []),
    ...((active?.kind === 'sidechat' || creatingSideChat) && scope !== 'new' ? [scope] : []),
  ])];
  const allFiles = Object.entries(panes).flatMap(([owner, p]) => p.tabs.filter((t): t is FileTab => t.kind === 'file').map((tab) => ({ owner, tab })));
  const allTerminals = Object.entries(panes).flatMap(([owner, p]) => p.tabs.filter((t): t is TerminalTab => t.kind === 'terminal').map((tab) => ({ owner, tab })));

  const retainedFiles = new Set([...allFiles].sort((a, b) => b.tab.visitedAt - a.tab.visitedAt).slice(0, 8).map(({ tab }) => tab.id));
  const personalPreviewTasksButton = personalPreview && (single || workspaceExpanded) ? (
    <button type="button" data-personal-preview-tasks className={cn(buttonClass, !singleFileHeader && 'mr-auto', 'w-auto gap-1 px-2 text-sm')}
      aria-expanded={floatingPersonalTasks} aria-controls="personal-preview-details"
      onClick={() => floatingPersonalTasks ? closeFloatingTasks(true) : store.openAssistantTasks(scope)}>
      <ListTodo className="size-4" aria-hidden />{zh ? '智能体详情' : 'Agent details'}
    </button>
  ) : null;
  const singleFileExpand = singleFileHeader && !single
    ? { expanded: workspaceExpanded, onToggle: () => setExpanded((value) => !value) }
    : undefined;

  return <>{visible && taskDrawer ? <button type="button" tabIndex={-1} aria-hidden className="absolute inset-0 z-[39] bg-scrim" onClick={closeAssistantTasksPanel} /> : null}
    {assistantBrowserModal ? <button type="button" tabIndex={-1} aria-label={zh ? '关闭浏览器弹窗' : 'Close browser modal'} className="fixed inset-0 z-[59] bg-scrim" onClick={() => store.setOpen(false, scope)} /> : null}
    {floatingPersonalTasks ? <aside id="personal-preview-details" aria-label={zh ? '智能体详情' : 'Agent details'}
      data-personal-preview-details className={cn('personal-floating-details-enter file-preview-surface absolute inset-y-2 left-2 z-[45] flex min-w-0 flex-col overflow-hidden rounded-2xl shadow-popover', (single || workspaceExpanded) && 'w-[min(92%,24rem)]')}
      style={single || workspaceExpanded ? undefined : { right: panelWidth + 8 }}
      onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); closeFloatingTasks(true); } }}>
      <button ref={taskOverlayClose} type="button" aria-label={zh ? '收起智能体详情' : 'Close agent details'}
        className={cn(buttonClass, 'mr-2 mt-2 self-end transition-[background-color,transform] duration-150 active:scale-90 motion-reduce:active:scale-100')} onClick={() => closeFloatingTasks(true)}><X className="size-5" aria-hidden /></button>
      <div ref={taskOverlay} className="flex min-h-0 flex-1 flex-col" />
    </aside> : null}
    <aside id="app-workspace-panel" ref={panelRef} aria-label={assistantBrowserModal ? (zh ? '浏览器' : 'Browser') : personalTasks ? (zh ? '派发的任务' : 'Delegated tasks') : (zh ? '文件与侧聊工作区' : 'Files and side chats')}
      role={taskDrawer || assistantBrowserModal ? 'dialog' : undefined} aria-modal={taskDrawer || assistantBrowserModal || undefined} data-right-workspace data-browser-modal={assistantBrowserModal ? 'true' : undefined} aria-hidden={!visible} inert={!visible}
      onKeyDown={event => {
        if (assistantBrowserModal && event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          store.setOpen(false, scope);
          return;
        }
        if (!taskDrawer || event.key !== 'Tab') return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]'))
          .filter(control => control.tabIndex >= 0 && control.getClientRects().length > 0);
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}
    className={cn('relative min-h-0 shrink-0 flex-col overflow-hidden bg-surface-base', present ? 'flex' : 'hidden',
      assistantBrowserModal
        ? (workspaceExpanded
          ? 'fixed inset-3 z-[60] rounded-2xl border border-edge shadow-popover'
          : 'fixed left-1/2 top-1/2 z-[60] h-[min(86dvh,54rem)] w-[min(92vw,76rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-edge shadow-popover')
        : cn(
          present && (single || workspaceExpanded) && (taskDrawer ? 'absolute inset-y-0 right-0 w-[min(92%,24rem)] shadow-popover' : 'absolute inset-0'),
          exitingPersonalTasks && !single && !workspaceExpanded && 'absolute inset-y-0 right-0 shadow-popover',
          elevated ? 'z-[110]' : 'z-40',
        ))}
    style={{ width: assistantBrowserModal || single || workspaceExpanded ? undefined : panelWidth }}>
    {!assistantBrowserModal && !single && !workspaceExpanded && active ? <div role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label={personalTasks ? (zh ? '调整任务栏宽度' : 'Resize task panel') : (zh ? '调整工作区宽度' : 'Resize workspace')}
      aria-valuemin={minPanelWidth} aria-valuemax={maxPanelWidth} aria-valuenow={Math.round(panelWidth)}
      className={cn('absolute left-0 top-0 z-20 h-full cursor-col-resize touch-none focus-visible:bg-accent/30', personalTasks ? 'w-3' : 'w-2 -translate-x-1/2')}
      onPointerDown={drag}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          setPanelWidth(clampPanelWidth(panelWidth + (e.key === 'ArrowLeft' ? 20 : -20)));
        } else if (e.key === 'Home') {
          e.preventDefault();
          setPanelWidth(0);
        }
      }} /> : null}
    {resizing || tabDrag.draggedId ? <div data-browser-occluder className={cn('fixed inset-0 z-[120]', resizing ? 'cursor-col-resize' : 'cursor-grabbing')} /> : null}
    {!singleFileHeader ? <div data-workspace-tab-bar className={cn('flex shrink-0 items-center justify-end gap-1 bg-surface-base px-2', personalTasks ? 'h-12 px-3' : 'h-14')}>
      {personalPreviewTasksButton}
      {showWorkspaceTabs ? <SlidingTabList ref={tabListRef} role="tablist" aria-label={zh ? '工作区标签' : 'Workspace tabs'} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onKeyDown={(event) => {
          const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
          const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
          if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && index >= 0 && workspaceTabs.length > 1) {
            const targetIndex = event.key === 'ArrowLeft' ? index - 1 : index + 1;
            if (targetIndex < 0 || targetIndex >= workspaceTabs.length) return;
            event.preventDefault();
            const currentTab = workspaceTabs[index];
            const neighborTab = workspaceTabs[targetIndex];
            store.reorderTabs(currentTab.id, neighborTab.id, event.key === 'ArrowLeft' ? 'before' : 'after', scope);
            requestAnimationFrame(() => {
              document.getElementById(`workspace-tab-${currentTab.id}`)?.focus({ preventScroll: true });
            });
            return;
          }
          const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
          if (next >= 0) { event.preventDefault(); tabs[next]?.focus(); }
        }} indicatorClassName={cn('rounded-md bg-surface-panel', tabDrag.draggedId === pane.activeId && 'opacity-0')}>
        {workspaceTabs.map((tab) => {
          const side = tab.kind === 'sidechat' ? sideTabs.find((t) => t.id === tab.sideChatId) : undefined;
          const title = tabTitle(tab);
          const stateLabel = side?.waiting ? (zh ? '待处理' : 'Needs attention') : side?.disconnected ? (zh ? '连接中断' : 'Disconnected') : side?.ended ? (zh ? '已结束' : 'Ended') : side?.runId ? (zh ? '运行中' : 'Running') : side?.unread ? (zh ? '未读' : 'Unread') : fileStatus[tab.id] ? (zh ? '未保存' : 'Unsaved') : '';
          const dragging = tabDrag.draggedId === tab.id;
          const dropBefore = tabDrag.dropTarget?.id === tab.id && tabDrag.dropTarget.position === 'before';
          const dropAfter = tabDrag.dropTarget?.id === tab.id && tabDrag.dropTarget.position === 'after';
          const canDrag = workspaceTabs.length > 1;
          return <div key={tab.id} data-workspace-tab-id={tab.id} data-sliding-active={tab.id === pane.activeId} data-tab-dragging={dragging ? 'true' : undefined}
            draggable={false}
            onPointerDown={(event) => tabDrag.handleTabPointerDown(tab.id, event)}
            style={dragging ? { transform: `translate3d(${tabDrag.dragOffsetX}px, 0, 0)`, zIndex: 20 } : undefined}
            className={cn(
              'group relative flex h-9 shrink-0 items-center rounded-md transition-colors',
              tab.id === pane.activeId ? 'bg-surface-panel text-fg' : 'text-fg-muted hover:bg-surface-hover',
              canDrag && 'select-none cursor-grab',
              dragging && 'cursor-grabbing border border-edge bg-surface-panel text-fg opacity-95 shadow-popover',
            )}>
            {dropBefore ? <span data-tab-drop-indicator="before" aria-hidden className="pointer-events-none absolute -left-0.5 top-1/2 z-30 h-5 w-0.5 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_0_2px_var(--color-surface-base)]" /> : null}
            <button role="tab" id={`workspace-tab-${tab.id}`} aria-controls="workspace-content" aria-selected={tab.id === pane.activeId} tabIndex={tab.id === pane.activeId ? 0 : -1}
              draggable={false}
              title={tab.kind === 'file' ? tab.path || title : tab.kind === 'terminal' && tab.cwd ? formatTerminalCwd(tab.cwd) : title} className={cn('flex max-w-56 items-center gap-1.5 rounded-md px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent', canDrag && (dragging ? 'cursor-grabbing' : 'cursor-grab'))} onClick={() => select(tab.id)} onDoubleClick={() => { if (tab.kind === 'file') store.keepFileOpen(tab.id); }}>
              {tab.kind === 'browser' ? (
                <BrowserTabStatusIcon tabId={tab.id} />
              ) : tab.kind === 'browser-preview' ? <Globe className="size-4 shrink-0" aria-hidden /> : tab.kind === 'terminal' ? <SquareTerminal className="size-4 shrink-0" aria-hidden /> : tab.kind === 'sidechat' ? <MessageSquare className="size-4 shrink-0" aria-hidden /> : tab.kind === 'files' ? <FolderOpen className="size-4 shrink-0" aria-hidden /> : tab.kind === 'personal-tasks' ? <ListTodo className="size-4 shrink-0" aria-hidden /> : <FileIcon name={tab.title} />}
              <span className={cn("truncate", tab.kind === 'file' && tab.preview && "italic")}>{title}</span>{stateLabel ? <span className="shrink-0 text-xs text-fg-muted">{stateLabel}</span> : null}
            </button>
            <button data-tab-close draggable={false} className={cn(buttonClass, 'size-7')} tabIndex={tab.id === pane.activeId ? 0 : -1} aria-label={`${zh ? '关闭' : 'Close'} ${title}`} disabled={closing === tab.id} onClick={() => {
              if (tab.kind === 'file') void closeFile(tab.id);
              else if (tab.kind === 'browser') void closeBrowser(tab.id);
              else if (tab.kind === 'terminal') closeTerminal(tab.id);
              else if (tab.kind !== 'sidechat') store.remove(tab.id, scope);
              else window.dispatchEvent(new CustomEvent('workspace-close-sidechat', { detail: tab.sideChatId }));
            }}><X className="size-3.5" aria-hidden /></button>
            {dropAfter ? <span data-tab-drop-indicator="after" aria-hidden className="pointer-events-none absolute -right-0.5 top-1/2 z-30 h-5 w-0.5 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_0_2px_var(--color-surface-base)]" /> : null}
          </div>;
        })}
      </SlidingTabList> : null}
      {!personalTasks ? <button className={buttonClass} aria-label={zh ? '新建标签' : 'New tab'} title={zh ? '新建标签' : 'New tab'} onClick={() => store.openTools(scope)}><Plus className="size-5" aria-hidden /></button> : null}
      {treeControl}
      {!personalTasks ? <button className={buttonClass} aria-label={expanded ? (zh ? '还原工作区' : 'Restore workspace') : (zh ? '放大工作区' : 'Expand workspace')} onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize2 className="size-4" aria-hidden /> : <Maximize2 className="size-4" aria-hidden />}</button> : null}
      <button className={cn(buttonClass, (personalTasks || assistantBrowserModal) && 'transition-[background-color,transform] duration-150 active:scale-90 motion-reduce:active:scale-100')} data-personal-task-close={personalTasks || undefined}
        title={assistantBrowserModal ? (zh ? '关闭浏览器' : 'Close browser') : personalTasks ? (zh ? '收起任务' : 'Close tasks') : (zh ? `收起工作区 · ${pane.tabs.length} 个标签` : `Collapse workspace · ${pane.tabs.length} tabs`)}
        aria-label={assistantBrowserModal ? (zh ? '关闭浏览器' : 'Close browser') : personalTasks ? (zh ? '收起任务' : 'Close tasks') : single ? (zh ? '返回聊天' : 'Back to chat') : (zh ? '收起工作区' : 'Collapse workspace')}
        onClick={personalTasks ? closeAssistantTasksPanel : () => store.setOpen(false, scope)}>{personalTasks || assistantBrowserModal ? <X className="size-5" aria-hidden /> : <PanelRight className="size-5" aria-hidden />}</button>
    </div> : null}
    {notice ? <div role="alert" className="shrink-0 border-b border-edge px-3 py-2 text-sm text-fg-muted">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <span>{notice}</span>{' '}
          <button type="button" className="text-accent hover:underline" onClick={() => useSideChatStore.getState().requestCreate(scope)}>{zh ? '重试新建侧聊' : 'Retry new side chat'}</button>
        </div>
        <button type="button" className="inline-flex size-6 shrink-0 items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-fg" aria-label={zh ? '关闭提示' : 'Dismiss'} onClick={() => store.setNotice(scope, '')}><X className="size-3.5" aria-hidden /></button>
      </div>
      {noticeCode === 'LIMIT_REACHED' ? <SideChatLimitRecovery currentScope={scope} zh={zh} onRetry={() => useSideChatStore.getState().requestCreate(scope)} /> : null}
    </div> : null}
    {browserError ? <div role="alert" className="shrink-0 border-b border-edge px-3 py-2 text-sm text-fg-muted">{browserError} <button className="text-accent" onClick={() => setBrowserError('')}>{zh ? '关闭提示' : 'Dismiss'}</button></div> : null}
    {creating ? <div role="status" className="h-1 shrink-0 animate-pulse bg-surface-active" aria-label={zh ? '正在创建侧聊' : 'Creating side chat'} /> : null}
    {saveFailed ? <div role="alert" className="shrink-0 border-b border-edge p-3 text-sm">
      <p>{zh ? '文件未保存，可能已被外部修改。编辑内容已保留。' : 'File could not be saved; it may have changed externally. Your edits are retained.'}</p>
      <button className="mr-3 text-accent" onClick={() => void closeFile(saveFailed)}>{zh ? '重试保存并关闭' : 'Retry save and close'}</button>
      <button className="mr-3" onClick={() => { setSaveFailed(null); setDiscardRequested(false); }}>{zh ? '继续编辑' : 'Keep editing'}</button>
      <button className="text-red-600" onClick={() => setDiscardRequested(true)}>{zh ? '放弃修改' : 'Discard edits'}</button>
      {discardRequested ? <div role="alertdialog" aria-label={zh ? '确认放弃修改' : 'Confirm discard edits'} className="mt-3 rounded-lg border border-edge bg-surface-base p-3">
        <p>{zh ? '放弃此文件未保存的修改？' : 'Discard unsaved edits to this file?'}</p>
        <div className="mt-2 flex gap-3"><button className="text-accent" onClick={() => setDiscardRequested(false)}>{zh ? '保留草稿' : 'Keep draft'}</button><button onClick={() => void closeFile(saveFailed, true)}>{zh ? '确认放弃' : 'Confirm discard'}</button></div>
      </div> : null}
    </div> : null}
    <WorkspaceTreeControlContext.Provider value={singleFileHeader && treeControl ? { button: treeControl, label: zh ? (treeShown ? '隐藏文件树' : '显示文件树') : (treeShown ? 'Hide file tree' : 'Show file tree'), active: treeShown, onToggle: toggleTree } : null}>
    <div id="workspace-content" role={showWorkspaceTabs ? 'tabpanel' : undefined} aria-labelledby={showWorkspaceTabs && active ? `workspace-tab-${active.id}` : undefined} className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className={cn('min-h-0 min-w-0 flex-1 flex-col overflow-hidden', !treeOnly ? 'flex' : 'hidden')}>
        {(visible || present) && hasPersonalTasks ? <div ref={taskDock} hidden={!personalTasks} className={cn(personalTasks && 'flex', 'min-h-0 flex-1 flex-col')}>
          {createPortal(<Suspense fallback={null}><AssistantTaskPanel key={scope} scope={scope} zh={zh}
            closeOnNavigate={taskDrawer} visible={visible && (personalTasks || floatingPersonalTasks)}
            flightReady={visible && (floatingPersonalTasks || present)}
            onNavigate={floatingPersonalTasks ? () => closeFloatingTasks(false) : undefined} /></Suspense>, taskPanelHost)}
        </div> : null}
        {visible && active?.kind === 'browser-preview' ? <Suspense fallback={null}><BrowserPreviewPanel key={active.id} conversationId={scope} mode={active.mode} /></Suspense> : null}
        {visible && active?.kind === 'ui-surface' ? <Suspense fallback={null}><UiSurfaceSidepaneHost key={active.id} tab={active} scope={scope} zh={zh} onClose={() => store.remove(active.id, scope)} /></Suspense> : null}
        {treeHome && !treeOnly ? <div data-workspace-file-placeholder className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <FileText className="size-9 text-fg-muted" strokeWidth={1.25} aria-hidden />
          <p className="text-sm font-medium text-fg">{zh ? '选择文件预览' : 'Select a file to preview'}</p>
          <p className="max-w-64 text-sm text-fg-muted">{zh ? '从右侧文件列表打开文件，在这里查看内容。' : 'Open a file from the list on the right to view its contents here.'}</p>
        </div> : null}
        {active?.kind === 'home' && !creatingSideChat ? <WorkspaceStartPage tabs={pane.tabs} canCreateSideChat={canCreateSideChat} creating={Boolean(creating)}
          canCreateTerminal={scope !== 'new' || newChatTerminal.available}
          creatingTerminal={scope === 'new' && newChatTerminal.preparing}
          onBrowser={window.electronAPI?.browser ? () => store.openBrowser(undefined, scope) : undefined}
          onFiles={() => store.openFiles(scope)} onSideChat={() => useSideChatStore.getState().requestCreate(scope)} onActivate={select}
          onTerminal={window.electronAPI?.terminal ? () => {
            if (scope !== 'new') store.openTerminal(scope);
            else window.dispatchEvent(new Event('workspace-open-terminal'));
          } : undefined} /> : null}
        <Suspense fallback={null}>
          {Object.entries(panes).flatMap(([owner, p]) => p.tabs.filter(t => t.kind === 'browser').map(tab => <BrowserTabView key={tab.id} tab={tab} scope={owner} active={visible && owner === scope && active?.id === tab.id} />))}
        </Suspense>
        {allTerminals.length > 0 && window.electronAPI?.terminal ? (
          <Suspense fallback={null}>
            {allTerminals.map(({ owner, tab }) => (
              <LazyWorkspaceTerminalTab
                key={tab.id}
                tab={tab}
                conversationId={owner}
                visible={present && owner === scope && active?.id === tab.id}
                active={present && visible && owner === scope && active?.id === tab.id}
                resizing={resizing}
                onCwdResolved={store.updateTerminalCwd}
              />
            ))}
          </Suspense>
        ) : null}
        <WorkspaceFileTargetsContext.Provider value={[
          { id: scope, label: zh ? '引用到主聊天' : 'Reference in main chat' },
          ...(file?.returnTo?.startsWith('side:') ? [{ id: file.returnTo.slice(5), label: zh ? '引用到来源侧聊' : 'Reference in source side chat' }] : []),
        ]}>
        <Suspense fallback={null}>
        {allFiles.map(({ owner, tab }) => {
          const isActive = present && owner === scope && active?.id === tab.id;
          if (tab.reference) return isActive ? <FileReferencePreviewPanel key={tab.id} resolution={tab.reference}
            conversationId={tab.conversationId} onClose={() => void closeFile(tab.id)} /> : null;
          if (tab.attachment) return isActive ? <AttachmentPreviewDialog key={tab.id} tabId={tab.id} embedded showEmbeddedClose={singleFileHeader} embeddedExpand={singleFileExpand} embeddedHeaderLeading={singleFileHeader ? personalPreviewTasksButton : undefined} open attachment={tab.attachment} images={tab.images} onAttachmentChange={(attachment) => store.openFile({ attachment, images: tab.images, conversationId: tab.conversationId }, owner)} authToken={token} conversationId={tab.conversationId} onClose={() => void closeFile(tab.id)} /> : null;
          const textual = ['code', 'text', 'markdown', 'html'].includes(detectPreviewFileType(tab.title));
          if (!isActive && (!textual || (!retainedFiles.has(tab.id) && !fileStatus[tab.id]))) return null;
          return <WorkspaceFilePreviewPanel key={tab.id} tabId={tab.id} active={isActive} showEmbeddedClose={singleFileHeader} embeddedExpand={singleFileExpand} embeddedHeaderLeading={singleFileHeader ? personalPreviewTasksButton : undefined} filePath={tab.path ?? null} projectId={tab.projectId} conversationId={tab.conversationId} agentId={tab.agentId} targetLine={tab.line} resultRevision={tab.resultRevision} resolvedFile={tab.resolvedFile} onClose={() => void closeFile(tab.id)} />;
        })}
        </Suspense>
        </WorkspaceFileTargetsContext.Provider>
        {sideParents.length > 0 ? <Suspense fallback={null}>
          {sideParents.map((parent) => <WorkspaceOwnerContext.Provider key={parent} value={parent}><SideChatColumn parentConversationId={parent} embedded visible={present && scope === parent && (active?.kind === 'sidechat' || ((!active || active.kind === 'home') && creatingSideChat))} /></WorkspaceOwnerContext.Provider>)}
        </Suspense> : null}
      </div>
      {treeVisible && !treeOnly && !treeOverlay ? <div role="separator" aria-orientation="vertical" tabIndex={0} aria-label={zh ? '调整文件树宽度' : 'Resize file tree'} aria-valuemin={200} aria-valuemax={Math.min(320, contentWidth - minimumPreviewWidth - 8)} aria-valuenow={inlineTreeWidth}
        className="z-10 w-2 shrink-0 cursor-col-resize touch-none bg-surface-base transition-colors duration-150 hover:bg-accent/20 focus-visible:bg-accent/30" onPointerDown={(event) => drag(event, true)}
        onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); store.setTreeWidth(Math.min(contentWidth - minimumPreviewWidth - 8, inlineTreeWidth + (e.key === 'ArrowLeft' ? 20 : -20))); } }} /> : null}
      {treeOverlay ? <button data-browser-occluder style={{ top: treeOverlayInset }} className="absolute inset-0 z-20 bg-scrim" aria-label={zh ? '关闭文件树' : 'Close file tree'} onClick={() => setTreeOverlay(false)} /> : null}
      <div data-workspace-tree className={cn('min-h-0 min-w-0 flex-col overflow-hidden border-l border-edge-subtle bg-surface-base', treeShown ? 'flex' : 'hidden', treeOnly && 'flex-1', treeOverlay && 'absolute inset-y-0 right-0 z-30 bg-surface-base shadow-popover')} style={!treeOnly ? { width: treeOverlay ? treeWidth : inlineTreeWidth, ...(treeOverlay ? { top: treeOverlayInset } : {}) } : undefined}>
        {Object.entries(trees).map(([key, root]) => <div key={key} className={cn('h-full min-h-0 flex-col', key === treeKey ? 'flex' : 'hidden')}><WorkspaceColumn embedded scope={root} onCloseTree={() => treeOverlay ? setTreeOverlay(false) : !treeHome ? active?.kind === 'browser' ? setBrowserTreeOpen(false) : active?.kind === 'terminal' ? setTerminalTreeOpen(false) : store.setTreeOpen(active?.kind === 'sidechat' ? 'sidechat' : 'file', false) : active && store.remove(active.id, scope)} /></div>)}
      </div>
    </div>
    </WorkspaceTreeControlContext.Provider>
  </aside></>;
}
