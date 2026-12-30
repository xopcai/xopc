import { create } from 'zustand';

import type { MessageAttachment } from '@/features/chat/messages/messages.types';
import { disposeWorkspaceTerminal } from '@/features/chat/terminal/workspace-terminal-registry';
import { useUiSurfaceStore } from '@/features/chat/ui-surface/ui-surface-store';
import type { FileReferencePreview } from '@/features/workspace/file-reference-preview';
import { useGatewayStore } from '@/stores/gateway-store';

const STORAGE_KEY = 'xopc:right-workspace:v1';
const PANEL_OPEN_STORAGE_KEY = 'xopc-web-workspace-panel-open';
const PANEL_WIDTH_STORAGE_KEY = 'xopc-web-workspace-panel-width-px';
export const EMPTY_WORKSPACE_SCOPE = 'new';
export const WORKSPACE_PANEL_WIDTH_MIN = 200;
export const WORKSPACE_PANEL_WIDTH_MAX = 520;
export const WORKSPACE_PANEL_WIDTH_DEFAULT = 320;

export type WorkspacePreviewState = {
  path: string | null;
  resultRevision?: number;
  line: number | null;
  projectId: string | null;
  conversationId: string | null;
};

export const EMPTY_WORKSPACE_PREVIEW: WorkspacePreviewState = {
  path: null,
  line: null,
  projectId: null,
  conversationId: null,
};

export function clampWorkspacePanelWidthPx(px: number): number {
  return Math.min(
    WORKSPACE_PANEL_WIDTH_MAX,
    Math.max(WORKSPACE_PANEL_WIDTH_MIN, Math.round(px)),
  );
}

function readPanelOpen(): boolean {
  try {
    return globalThis.localStorage?.getItem(PANEL_OPEN_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writePanelOpen(open: boolean) {
  try {
    globalThis.localStorage?.setItem(PANEL_OPEN_STORAGE_KEY, open ? '1' : '0');
  } catch {
    /* ignore quota / private mode */
  }
}

function readPanelWidthPx(): number {
  try {
    const raw = globalThis.localStorage?.getItem(PANEL_WIDTH_STORAGE_KEY);
    if (raw == null) return WORKSPACE_PANEL_WIDTH_DEFAULT;
    const n = Number.parseInt(raw, 10);
    if (!Number.isFinite(n)) return WORKSPACE_PANEL_WIDTH_DEFAULT;
    return clampWorkspacePanelWidthPx(n);
  } catch {
    return WORKSPACE_PANEL_WIDTH_DEFAULT;
  }
}

function writePanelWidthPx(px: number) {
  try {
    globalThis.localStorage?.setItem(PANEL_WIDTH_STORAGE_KEY, String(px));
  } catch {
    /* ignore quota / private mode */
  }
}
export type FileTab = {
  id: string;
  kind: 'file';
  preview?: boolean;
  title: string;
  resourceId?: string;
  aliases?: string[];
  path?: string;
  projectId?: string;
  conversationId?: string;
  agentId?: string;
  line?: number | null;
  resultRevision?: number;
  attachment?: MessageAttachment;
  images?: MessageAttachment[];
  reference?: FileReferencePreview;
  resolvedFile?: { id: string; mtimeMs?: number };
  returnTo?: string;
  visitedAt: number;
};
export type BrowserTab = { id: string; kind: 'browser'; title: string; initialUrl?: string; visitedAt: number; returnTo?: string };
export const TERMINALS_PER_SESSION_MAX = 8;
export type TerminalTab = {
  id: string;
  kind: 'terminal';
  terminalKey: string;
  title: string;
  cwd?: string;
  visitedAt: number;
  returnTo?: string;
};
export type UiSurfaceTab = {
  id: string;
  kind: 'ui-surface';
  surfaceId: string;
  surfaceKind: 'a2ui_surface' | 'mcp_app' | 'chat_preview' | 'local_app';
  title: string;
  conversationId?: string;
  visitedAt: number;
  returnTo?: string;
};
export const ASSISTANT_TASKS_TAB_ID = 'personal-tasks';
export type WorkspaceTab = BrowserTab | TerminalTab | UiSurfaceTab | { id: string; kind: 'browser-preview'; mode?: 'extension' | 'managed'; title: string; visitedAt: number; returnTo?: string } | { id: string; kind: 'home' | 'files' | 'personal-tasks'; title: string; visitedAt: number; returnTo?: string } | FileTab | { id: string; kind: 'sidechat'; sideChatId: string; title: string; visitedAt: number; returnTo?: string };
export type WorkspacePane = { open: boolean; tabs: WorkspaceTab[]; activeId: string | null; assistantDetailsOpen?: boolean };
export const EMPTY_WORKSPACE_PANE: WorkspacePane = { open: false, tabs: [], activeId: null };

export function isRightBrowserPaneOpenForScope(
  state: { panes: Record<string, WorkspacePane> },
  scope?: string | null,
): boolean {
  if (!scope) return false;
  const pane = state.panes[scope];
  if (!pane?.open) return false;
  const active = pane.tabs.find((t) => t.id === pane.activeId);
  return active?.kind === 'browser-preview' || active?.kind === 'browser';
}

export function isRightManagedPreviewOpenForScope(
  state: { panes: Record<string, WorkspacePane> },
  scope?: string | null,
): boolean {
  if (!scope) return false;
  const pane = state.panes[scope];
  if (!pane?.open) return false;
  const active = pane.tabs.find((t) => t.id === pane.activeId);
  return active?.kind === 'browser-preview' && active.mode !== 'extension';
}

type Stored = { panes: Record<string, WorkspacePane>; width: number; personalTasksWidth: number; personalPreviewChatWidth: number; treeWidth: number; fileTreeOpen: boolean; sideTreeOpen: boolean };
const defaults: Stored = { panes: {}, width: 0, personalTasksWidth: 0, personalPreviewChatWidth: 0, treeWidth: 240, fileTreeOpen: false, sideTreeOpen: false };
function read(): Stored {
  try {
    const raw = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    if (!raw || raw.version !== 1 || typeof raw.panes !== 'object' || !raw.panes || raw.identity !== useGatewayStore.getState().conversationId || raw.gateway !== useGatewayStore.getState().baseUrl) return defaults;
    const panes: Stored['panes'] = {};
    for (const [scope, value] of Object.entries(raw.panes)) {
      const p = value as WorkspacePane;
      if (!p || !Array.isArray(p.tabs)) continue;
      const tabs = p.tabs.filter((t) => t && typeof t.id === 'string' && typeof t.title === 'string'
        && ((t.kind === 'file' && typeof t.path === 'string') || (t.kind === 'sidechat' && typeof t.sideChatId === 'string') || t.kind === 'home' || t.kind === 'files' || t.kind === 'personal-tasks'));
      panes[scope] = { open: p.open === true && tabs.length > 0, tabs, activeId: tabs.some((t) => t.id === p.activeId) ? p.activeId : tabs[0]?.id ?? null };
    }
    return { ...defaults, panes };
  } catch { return defaults; }
}
function layoutRead(key: string, fallback: number): number {
  try { const n = Number(localStorage.getItem(key)); return n > 0 && Number.isFinite(n) ? n : fallback; } catch { return fallback; }
}
function persist(state: Stored) {
  try {
    const panes = Object.fromEntries(Object.entries(state.panes).map(([key, p]) => [key, {
      ...p, tabs: p.tabs.filter((t) => t.kind !== 'browser' && t.kind !== 'browser-preview' && t.kind !== 'terminal' && t.kind !== 'ui-surface' && (t.kind !== 'file' || (!t.attachment && !t.reference))).map((t) => ({ ...t })),
    }]));
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, identity: useGatewayStore.getState().conversationId, gateway: useGatewayStore.getState().baseUrl, panes }));
  } catch { /* Storage can be unavailable or full. */ }
}
const localAttachments = new WeakMap<MessageAttachment, string>();
function attachmentKey(attachment?: MessageAttachment): string {
  if (!attachment) return '';
  if (attachment.sourceFileId) return `source:${attachment.sourceFileId}`;
  if (attachment.id || attachment.uri) return attachment.id || attachment.uri!;
  if (!localAttachments.has(attachment)) localAttachments.set(attachment, crypto.randomUUID());
  return localAttachments.get(attachment)!;
}
function normalizePath(path: string) {
  return path.replace(/\\/g, '/').split('/').filter((part) => part !== '.').join('/');
}
export function fileTabKey(file: Omit<FileTab, 'id' | 'kind' | 'title' | 'visitedAt'>): string {
  const root = file.projectId ? `project:${file.projectId}` : file.conversationId ? `session:${file.conversationId}` : `agent:${file.agentId ?? ''}`;
  return JSON.stringify([root, file.path ? normalizePath(file.path) : attachmentKey(file.attachment)]);
}

type State = Stored & {
  notices: Record<string, string>;
  noticeCodes: Record<string, string>;
  setNotice: (scope: string, message: string, code?: string) => void;
  fileStatus: Record<string, string>;
  setFileStatus: (id: string, status: string | null) => void;
  keepFileOpen: (id: string) => void;
  scope: string;
  migrateScope: (from: string, to: string) => void;
  openTools: (scope?: string) => string;
  openFiles: (scope?: string) => void;
  openAssistantTasks: (scope: string) => void;
  closeAssistantTasks: (scope: string) => void;
  openBrowserPreview: (scope: string, mode?: 'extension' | 'managed') => void;
  openUiSurface: (input: { surfaceId: string; surfaceKind: UiSurfaceTab['surfaceKind']; title: string; conversationId?: string }, scope?: string) => string;
  closeUiSurface: (surfaceId: string, scope?: string) => void;
  openManagedBrowserTab: (workspaceTabId: string, scope: string, title?: string, initialUrl?: string, focus?: boolean) => void;
  openBrowser: (url?: string, scope?: string, returnTo?: string) => string;
  updateBrowserTitle: (id: string, title: string) => void;
  openTerminal: (scope?: string, returnTo?: string) => string;
  toggleTerminal: (scope?: string) => void;
  updateTerminalCwd: (id: string, cwd: string) => void;
  newChatTerminal: { available: boolean; preparing: boolean };
  setNewChatTerminal: (next: { available: boolean; preparing: boolean }) => void;
  setScope: (scope: string) => void;
  setOpen: (open: boolean, scope?: string) => void;
  activate: (id: string | null, scope?: string) => void;
  openFile: (file: Omit<FileTab, 'id' | 'kind' | 'title' | 'visitedAt'>, scope?: string) => string;
  /** Refresh any open preview tab that shares `attachment.sourceFileId` with a newer published revision. */
  syncDeliverableAttachment: (scope: string, attachment: MessageAttachment, resultRevision?: number) => void;
  finishFileReference: (id: string, scope: string, request: FileReferencePreview, file: Pick<FileTab, 'path' | 'line' | 'projectId' | 'conversationId' | 'agentId' | 'reference' | 'resolvedFile'>) => boolean;
  addSideChat: (sideChatId: string, title: string, scope: string, activate?: boolean) => void;
  resolveFileIdentity: (id: string, resourceId: string) => void;
  replaceSideChat: (oldId: string, id: string, scope: string) => void;
  reorderTabs: (draggedId: string, targetId: string, position: 'before' | 'after', scope?: string) => void;
  remove: (id: string, scope?: string) => void;
  setWidth: (width: number) => void;
  setPersonalTasksWidth: (width: number) => void;
  setPersonalPreviewChatWidth: (width: number) => void;
  setTreeWidth: (width: number) => void;
  setTreeOpen: (kind: 'file' | 'sidechat', open: boolean) => void;
  /** Chat-selected agent id for resolving the active managed file space (empty outside chat). */
  editorAgentId: string;
  setEditorAgentId: (agentId: string) => void;
  preview: WorkspacePreviewState;
  setPreviewPath: (
    path: string | null,
    line?: number | null,
    projectId?: string | null,
    conversationId?: string | null,
    resultRevision?: number,
    pending?: {
      id: string;
      scope: string;
      reference: FileReferencePreview;
      defaultWorkspace?: boolean;
      resolvedFile?: FileTab['resolvedFile'];
    },
  ) => void;
  syncPreview: (next: WorkspacePreviewState) => void;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  togglePanelOpen: () => void;
  conversationIdOverride: string | null;
  setConversationIdOverride: (conversationId: string | null) => void;
  openPanelForSession: (conversationId: string) => void;
  panelWidthPx: number;
  setPanelWidthPx: (px: number) => void;
  reset: () => void;
};

export const useRightWorkspaceStore = create<State>((set, get) => {
  const commit = (scope: string, update: (pane: WorkspacePane) => WorkspacePane) => {
    set((state) => ({ panes: { ...state.panes, [scope]: update(state.panes[scope] ?? EMPTY_WORKSPACE_PANE) } }));
    persist(get());
  };
  return {
    ...read(), width: layoutRead('xopc:workspace-width', 0), personalTasksWidth: layoutRead('xopc:personal-tasks-width', 0),
    personalPreviewChatWidth: layoutRead('xopc:personal-preview-chat-width', 0),
    treeWidth: layoutRead('xopc:workspace-tree-width', 240),
    notices: {},
    noticeCodes: {},
    setNotice: (scope, message, code) => set((s) => ({
      notices: { ...s.notices, [scope]: message },
      noticeCodes: { ...s.noticeCodes, [scope]: message ? (code ?? '') : '' },
    })),
    fileStatus: {},
    setFileStatus: (id, status) => {
      if (status) get().keepFileOpen(id);
      set((s) => ({ fileStatus: { ...s.fileStatus, [id]: status ?? '' } }));
    },
    keepFileOpen: (id) => {
      for (const [scope, pane] of Object.entries(get().panes)) {
        if (pane.tabs.some((t) => t.id === id && t.kind === 'file' && t.preview)) {
          commit(scope, (p) => ({ ...p, tabs: p.tabs.map((t) => t.id === id ? { ...t, preview: false } : t) }));
        }
      }
    },
    scope: EMPTY_WORKSPACE_SCOPE,
    newChatTerminal: { available: false, preparing: false },
    setNewChatTerminal: (next) => set((state) => (
      state.newChatTerminal.available === next.available && state.newChatTerminal.preparing === next.preparing
        ? state
        : { newChatTerminal: next }
    )),
    setScope: (scope) => set({ scope }),
    migrateScope: (from, to) => {
      const source = get().panes[from];
      if (!source || from === to) return;
      const target = get().panes[to] ?? EMPTY_WORKSPACE_PANE;
      const panes = { ...get().panes, [to]: { open: source.open || target.open, tabs: [...target.tabs, ...source.tabs.filter((t) => !target.tabs.some((other) => other.id === t.id))], activeId: source.activeId ?? target.activeId } };
      delete panes[from];
      set({ panes, scope: get().scope === from ? to : get().scope });
      persist(get());
    },
    openTools: (scope = get().scope) => {
      const id = crypto.randomUUID();
      commit(scope, (p) => {
        const tabs = [...p.tabs];
        tabs.splice(Math.max(0, tabs.findIndex((t) => t.id === p.activeId) + 1), 0, {
          id,
          kind: 'home',
          title: 'New tab',
          visitedAt: Date.now(),
          returnTo: p.activeId ?? undefined,
        });
        return { open: true, tabs, activeId: id };
      });
      return id;
    },
    openBrowserPreview: (scope, mode) => {
      const id = `browser-preview:${scope}`;
      commit(scope, pane => ({ ...pane, open: true, activeId: id,
        tabs: pane.tabs.some(tab => tab.id === id)
          ? pane.tabs.map(tab => tab.id === id && tab.kind === 'browser-preview' ? { ...tab, ...(mode ? { mode } : {}) } : tab)
          : [...pane.tabs, { id, kind: 'browser-preview', ...(mode ? { mode } : {}), title: 'Browser preview', visitedAt: Date.now() }],
      }));
    },
    openUiSurface: ({ surfaceId, surfaceKind, title, conversationId }, scope = get().scope) => {
      const id = `ui-surface:${surfaceId}`;
      const tab: UiSurfaceTab = {
        id,
        kind: 'ui-surface',
        surfaceId,
        surfaceKind,
        title: title.slice(0, 120),
        ...(conversationId ? { conversationId } : {}),
        visitedAt: Date.now(),
      };
      commit(scope, pane => ({
        ...pane,
        open: true,
        activeId: id,
        tabs: pane.tabs.some(existing => existing.id === id)
          ? pane.tabs.map(existing => existing.id === id ? { ...tab, returnTo: existing.returnTo } : existing)
          : [...pane.tabs, { ...tab, returnTo: pane.activeId ?? undefined }],
        ...(pane.open && pane.activeId === ASSISTANT_TASKS_TAB_ID ? { assistantDetailsOpen: true } : {}),
      }));
      return id;
    },
    closeUiSurface: (surfaceId, scope = get().scope) => {
      const id = `ui-surface:${surfaceId}`;
      const pane = get().panes[scope];
      if (!pane || !pane.tabs.some(tab => tab.id === id)) return;
      get().remove(id, scope);
    },
    openManagedBrowserTab: (workspaceTabId, scope, title = 'Browser', initialUrl, focus = true) => {
      const safeInitialUrl = initialUrl && /^https?:\/\//i.test(initialUrl.trim()) ? initialUrl.trim() : undefined;
      commit(scope, (pane) => {
        const filtered = focus ? pane.tabs.filter((tab) => tab.id !== `browser-preview:${scope}`) : pane.tabs;
        const exists = filtered.some((tab) => tab.id === workspaceTabId);
        const tabs = exists
          ? filtered.map((tab) => (tab.id === workspaceTabId && tab.kind === 'browser'
              ? { ...tab, title: title || tab.title, ...(safeInitialUrl && !tab.initialUrl ? { initialUrl: safeInitialUrl } : {}), visitedAt: Date.now() }
              : tab))
          : [...filtered, { id: workspaceTabId, kind: 'browser' as const, title, ...(safeInitialUrl ? { initialUrl: safeInitialUrl } : {}), visitedAt: Date.now() }];
        return {
          ...pane,
          open: focus || pane.open,
          activeId: focus ? workspaceTabId : pane.activeId,
          tabs,
          ...(focus && pane.open && pane.activeId === ASSISTANT_TASKS_TAB_ID ? { assistantDetailsOpen: true } : {}),
        };
      });
    },
    openBrowser: (initialUrl, scope = get().scope, returnTo) => {
      const safeInitialUrl = initialUrl && /^https?:\/\//i.test(initialUrl.trim()) ? initialUrl.trim() : undefined;
      const pane = get().panes[scope] ?? EMPTY_WORKSPACE_PANE;
      const home = pane.tabs.find(t => t.id === pane.activeId && t.kind === 'home');
      const id = home?.id ?? crypto.randomUUID();
      const tab: BrowserTab = { id, kind: 'browser', title: 'Browser', ...(safeInitialUrl ? { initialUrl: safeInitialUrl } : {}), visitedAt: Date.now(), returnTo: returnTo ?? pane.activeId ?? undefined };
      commit(scope, p => {
        const tabs = [...p.tabs];
        const at = tabs.findIndex(t => t.id === id);
        if (at >= 0) tabs[at] = tab;
        else tabs.splice(Math.max(0, tabs.findIndex(t => t.id === p.activeId) + 1), 0, tab);
        return { ...p, open: true, activeId: id, tabs,
          ...(p.open && p.activeId === ASSISTANT_TASKS_TAB_ID ? { assistantDetailsOpen: true } : {}) };
      });
      return id;
    },
    updateBrowserTitle: (id, title) => {
      for (const [scope, pane] of Object.entries(get().panes)) {
        if (pane.tabs.some(t => t.id === id && t.kind === 'browser' && t.title !== title)) commit(scope, p => ({ ...p, tabs: p.tabs.map(t => t.id === id ? { ...t, title: title.slice(0, 200) } : t) }));
      }
    },
    openTerminal: (scope = get().scope, returnTo) => {
      const pane = get().panes[scope] ?? EMPTY_WORKSPACE_PANE;
      const existingTerminals = pane.tabs.filter((t): t is TerminalTab => t.kind === 'terminal');
      if (existingTerminals.length >= TERMINALS_PER_SESSION_MAX) {
        const latest = [...existingTerminals].sort((a, b) => b.visitedAt - a.visitedAt)[0];
        if (latest) {
          get().activate(latest.id, scope);
          return latest.id;
        }
      }
      const home = pane.tabs.find((t) => t.id === pane.activeId && t.kind === 'home');
      const terminalKey = crypto.randomUUID();
      const id = `terminal:${terminalKey}`;
      const tab: TerminalTab = {
        id,
        kind: 'terminal',
        terminalKey,
        title: 'Terminal',
        visitedAt: Date.now(),
        returnTo: returnTo ?? (home ? home.returnTo : pane.activeId ?? undefined),
      };
      commit(scope, (p) => {
        const tabs = [...p.tabs];
        const homeIndex = home ? tabs.findIndex((t) => t.id === home.id) : -1;
        if (homeIndex >= 0) tabs[homeIndex] = tab;
        else tabs.splice(Math.max(0, tabs.findIndex((t) => t.id === p.activeId) + 1), 0, tab);
        return { ...p, open: true, activeId: id, tabs };
      });
      return id;
    },
    toggleTerminal: (scope = get().scope) => {
      const pane = get().panes[scope] ?? EMPTY_WORKSPACE_PANE;
      const active = pane.tabs.find((t) => t.id === pane.activeId);
      if (pane.open && active?.kind === 'terminal') {
        get().setOpen(false, scope);
        return;
      }
      const existingTerminals = pane.tabs.filter((t): t is TerminalTab => t.kind === 'terminal');
      if (existingTerminals.length > 0) {
        const latest = [...existingTerminals].sort((a, b) => b.visitedAt - a.visitedAt)[0];
        if (latest) {
          get().activate(latest.id, scope);
          return;
        }
      }
      get().openTerminal(scope);
    },
    updateTerminalCwd: (id, cwd) => {
      const normalized = cwd.replace(/[\\/]+$/, '');
      const baseTitle = normalized ? (normalized.split(/[\\/]/).at(-1) || normalized) : 'Terminal';
      for (const [scope, pane] of Object.entries(get().panes)) {
        if (pane.tabs.some((t) => t.id === id && t.kind === 'terminal' && (t.cwd !== cwd || t.title !== baseTitle))) {
          commit(scope, (p) => ({
            ...p,
            tabs: p.tabs.map((t) => (t.id === id && t.kind === 'terminal'
              ? { ...t, cwd, title: baseTitle.slice(0, 200) }
              : t)),
          }));
        }
      }
    },
    openFiles: (scope = get().scope) => {
      const p = get().panes[scope] ?? EMPTY_WORKSPACE_PANE;
      const existing = p.tabs.find((t) => t.kind === 'files');
      if (existing) { get().activate(existing.id, scope); return; }
      const home = p.tabs.find((t) => t.id === p.activeId && t.kind === 'home');
      const id = home?.id ?? crypto.randomUUID();
      commit(scope, (pane) => ({ open: true, activeId: id,
        tabs: home ? pane.tabs.map((t) => t.id === id ? { ...t, kind: 'files', title: 'Files' } : t)
          : [...pane.tabs, { id, kind: 'files', title: 'Files', visitedAt: Date.now() }],
      }));
    },
    openAssistantTasks: (scope) => commit(scope, (pane) => {
      const active = pane.tabs.find(tab => tab.id === pane.activeId);
      const alongsidePreview = pane.open && (active?.kind === 'file' || active?.kind === 'browser');
      return {
        open: true,
        activeId: alongsidePreview ? pane.activeId : ASSISTANT_TASKS_TAB_ID,
        ...(alongsidePreview ? { assistantDetailsOpen: true } : {}),
        tabs: pane.tabs.some(tab => tab.id === ASSISTANT_TASKS_TAB_ID)
          ? pane.tabs.map(tab => tab.id === ASSISTANT_TASKS_TAB_ID ? { ...tab, visitedAt: Date.now() } : tab)
          : [...pane.tabs, { id: ASSISTANT_TASKS_TAB_ID, kind: 'personal-tasks', title: 'Tasks', visitedAt: Date.now() }],
      };
    }),
    closeAssistantTasks: (scope) => commit(scope, ({ assistantDetailsOpen: _assistantDetailsOpen, ...pane }) =>
      pane.activeId === ASSISTANT_TASKS_TAB_ID ? { ...pane, open: false } : pane),
    setOpen: (open, scope = get().scope) => {
      if (open && !get().panes[scope]?.tabs.length) { get().openTools(scope); return; }
      commit(scope, ({ assistantDetailsOpen, ...p }) => ({ ...p, open, activeId: p.activeId ?? p.tabs[0]?.id ?? null,
        ...(open && assistantDetailsOpen ? { assistantDetailsOpen } : {}) }));
    },
    activate: (id, scope = get().scope) => {
      const tab = get().panes[scope]?.tabs.find(t => t.id === id);
      commit(scope, ({ assistantDetailsOpen, ...p }) => ({
        ...p, open: Boolean(tab), activeId: tab?.id ?? p.activeId,
        tabs: p.tabs.map((t) => t.id === id ? { ...t, visitedAt: Date.now() } : t),
        ...((tab?.kind === 'file' || tab?.kind === 'browser') && p.open
          && (assistantDetailsOpen || p.activeId === ASSISTANT_TASKS_TAB_ID) ? { assistantDetailsOpen: true } : {}),
      }));
    },
    openFile: (file, scope = get().scope) => {
      const pane = get().panes[scope] ?? EMPTY_WORKSPACE_PANE;
      const existing = pane.tabs.find((t) => t.kind === 'file' && Boolean(t.reference) === Boolean(file.reference)
        && (fileTabKey(t) === fileTabKey(file) || t.aliases?.includes(fileTabKey(file))));
      const preview = !existing && file.preview !== false ? pane.tabs.find((t) => t.kind === 'file' && t.preview && !get().fileStatus[t.id]) : undefined;
      const id = existing?.id ?? crypto.randomUUID();
      const tab: FileTab = { ...(existing?.kind === 'file' ? existing : {}), ...file, preview: existing?.kind === 'file' ? existing.preview === true : file.preview !== false, id, kind: 'file', title: file.path?.replace(/\\/g, '/').split('/').pop() || file.attachment?.name || 'File', visitedAt: Date.now(), returnTo: existing?.returnTo ?? (preview ? preview.returnTo : pane.activeId ?? undefined) };
      commit(scope, (p) => {
        const tabs = [...p.tabs];
        const index = tabs.findIndex((t) => t.id === id);
        if (index >= 0) tabs[index] = tab;
        else if (preview) tabs[tabs.findIndex((t) => t.id === preview.id)] = tab;
        else tabs.splice(Math.max(0, tabs.findIndex((t) => t.id === p.activeId) + 1), 0, tab);
        return { ...p, open: true, tabs, activeId: id,
          ...(p.open && p.activeId === ASSISTANT_TASKS_TAB_ID ? { assistantDetailsOpen: true } : {}) };
      });
      return id;
    },
    syncDeliverableAttachment: (scope, attachment, resultRevision) => {
      if (!attachment.sourceFileId || !attachment.uri) return;
      const pane = get().panes[scope];
      if (!pane) return;
      const hasMatch = pane.tabs.some(
        (t) =>
          t.kind === 'file'
          && t.attachment?.sourceFileId === attachment.sourceFileId
          && (t.attachment?.uri !== attachment.uri || (resultRevision !== undefined && t.resultRevision !== resultRevision)),
      );
      if (!hasMatch) return;
      commit(scope, (p) => ({
        ...p,
        tabs: p.tabs.map((t) =>
          t.kind === 'file' && t.attachment?.sourceFileId === attachment.sourceFileId
            ? {
              ...t,
              title: attachment.name || t.title,
              attachment: { ...t.attachment, ...attachment },
              ...(resultRevision !== undefined ? { resultRevision } : {}),
            }
            : t,
        ),
      }));
    },
    finishFileReference: (id, scope, request, file) => {
      const pane = get().panes[scope];
      const pending = pane?.tabs.find((tab) => tab.id === id);
      if (pending?.kind !== 'file' || pending.reference !== request) return false;
      const duplicate = file.reference ? undefined : pane.tabs.find(tab => tab.kind === 'file' && !tab.reference
        && (fileTabKey(tab) === fileTabKey(file) || tab.aliases?.includes(fileTabKey(file))));
      commit(scope, p => duplicate
        ? { ...p, tabs: p.tabs.filter(tab => tab.id !== id), activeId: p.activeId === id ? duplicate.id : p.activeId }
        : { ...p, tabs: p.tabs.map(tab => tab.id === id ? { ...pending, ...file, reference: file.reference } : tab) });
      return true;
    },
    addSideChat: (sideChatId, title, scope, activate = true) => commit(scope, (p) => {
      const id = `side:${sideChatId}`;
      if (p.tabs.some((t) => t.id === id)) return activate ? { ...p, open: true, activeId: id } : p;
      const homeIndex = activate ? p.tabs.findIndex((t) => t.id === p.activeId && t.kind === 'home') : -1;
      const tabs = [...p.tabs];
      if (homeIndex >= 0) tabs.splice(homeIndex, 1);
      tabs.splice(homeIndex >= 0 ? homeIndex : Math.max(0, tabs.findIndex((t) => t.id === p.activeId) + 1), 0, { id, kind: 'sidechat', sideChatId, title, visitedAt: Date.now() });
      return { tabs, activeId: activate ? id : p.activeId, open: activate || p.open };
    }),
    resolveFileIdentity: (id, resourceId) => {
      for (const [scope, pane] of Object.entries(get().panes)) {
        const tab = pane.tabs.find((t): t is FileTab => t.kind === 'file' && t.id === id);
        if (!tab || tab.resourceId === resourceId) continue;
        const duplicate = pane.tabs.find((t): t is FileTab => t.kind === 'file' && t.id !== id && t.resourceId === resourceId);
        commit(scope, (p) => {
          if (!duplicate || get().fileStatus[id]) return { ...p, tabs: p.tabs.map((t) => t.id === id ? { ...t, resourceId } : t) };
          return { ...p, activeId: p.activeId === id ? duplicate.id : p.activeId,
            tabs: p.tabs.filter((t) => t.id !== id).map((t) => t.id === duplicate.id ? { ...duplicate, preview: duplicate.preview === true && tab.preview === true, aliases: [...new Set([...(duplicate.aliases ?? []), fileTabKey(tab)])], line: tab.line ?? duplicate.line } : t) };
        });
      }
    },
    replaceSideChat: (oldId, id, scope) => commit(scope, (p) => ({ ...p,
      activeId: p.activeId === `side:${oldId}` ? `side:${id}` : p.activeId,
      tabs: p.tabs.map((t) => t.id === `side:${oldId}` ? { ...t, id: `side:${id}`, kind: 'sidechat', sideChatId: id } : t),
    })),
    reorderTabs: (draggedId, targetId, position, scope = get().scope) => {
      if (!draggedId || !targetId || draggedId === targetId) return;
      const pane = get().panes[scope];
      if (!pane) return;
      const fromIndex = pane.tabs.findIndex((t) => t.id === draggedId);
      const targetIndex = pane.tabs.findIndex((t) => t.id === targetId);
      if (fromIndex < 0 || targetIndex < 0) return;
      const tabs = [...pane.tabs];
      const [moved] = tabs.splice(fromIndex, 1);
      const nextTargetIndex = tabs.findIndex((t) => t.id === targetId);
      const insertIndex = position === 'before' ? nextTargetIndex : nextTargetIndex + 1;
      if (insertIndex === fromIndex) return;
      tabs.splice(insertIndex, 0, moved);
      commit(scope, (p) => ({ ...p, tabs }));
    },
    remove: (id, scope = get().scope) => {
      const removed = get().panes[scope]?.tabs.find((t) => t.id === id);
      commit(scope, (p) => {
        const tabs = p.tabs.filter((t) => t.id !== id);
        if (p.activeId === id && (removed?.kind === 'file' || removed?.kind === 'browser') && tabs.some(t => t.id === ASSISTANT_TASKS_TAB_ID)) {
          const previewTabs = tabs.filter(t => t.id !== ASSISTANT_TASKS_TAB_ID);
          const next = previewTabs.find(t => t.id === removed.returnTo) ?? [...previewTabs].sort((a, b) => b.visitedAt - a.visitedAt)[0];
          return { tabs, open: p.open && Boolean(next || p.assistantDetailsOpen), activeId: next?.id ?? ASSISTANT_TASKS_TAB_ID,
            ...(next && p.assistantDetailsOpen ? { assistantDetailsOpen: true } : {}) };
        }
        const next = tabs.find((t) => t.id === removed?.returnTo) ?? [...tabs].sort((a, b) => b.visitedAt - a.visitedAt)[0];
        return { ...p, open: p.open && tabs.length > 0, tabs, activeId: p.activeId === id ? next?.id ?? null : p.activeId };
      });
      if (removed?.kind === 'ui-surface') {
        useUiSurfaceStore.getState().setDisplayMode(removed.surfaceId, 'inline');
      } else if (removed?.kind === 'terminal') {
        disposeWorkspaceTerminal(removed.terminalKey);
      }
    },
    setWidth: (width) => { set({ width }); try { localStorage.setItem('xopc:workspace-width', String(width)); } catch { /* Optional preference. */ } },
    setPersonalTasksWidth: (personalTasksWidth) => { set({ personalTasksWidth }); try { localStorage.setItem('xopc:personal-tasks-width', String(personalTasksWidth)); } catch { /* Optional preference. */ } },
    setPersonalPreviewChatWidth: (personalPreviewChatWidth) => { set({ personalPreviewChatWidth }); try { localStorage.setItem('xopc:personal-preview-chat-width', String(personalPreviewChatWidth)); } catch { /* Optional preference. */ } },
    setTreeWidth: (treeWidth) => { set({ treeWidth: Math.max(200, Math.min(320, treeWidth)) }); try { localStorage.setItem('xopc:workspace-tree-width', String(get().treeWidth)); } catch { /* Optional preference. */ } },
    setTreeOpen: (kind, open) => set(kind === 'file' ? { fileTreeOpen: open } : { sideTreeOpen: open }),
    editorAgentId: '',
    setEditorAgentId: (editorAgentId) => set({ editorAgentId }),
    preview: EMPTY_WORKSPACE_PREVIEW,
    setPreviewPath: (path, line, projectId, conversationId, resultRevision, pending) => {
      if (path) {
        const workspace = get();
        const owner = pending?.scope ?? workspace.scope;
        const file = {
          path,
          line,
          projectId: projectId || undefined,
          conversationId: conversationId || (!pending?.defaultWorkspace && owner !== 'new' ? owner : undefined),
          agentId: !pending?.defaultWorkspace ? workspace.editorAgentId || undefined : undefined,
          resultRevision,
          resolvedFile: pending?.resolvedFile,
        };
        if (pending) {
          if (!workspace.finishFileReference(pending.id, owner, pending.reference, file) || owner !== get().scope) return;
        } else {
          workspace.openFile(file);
        }
      }
      set({
        preview: {
          path,
          resultRevision: path ? resultRevision : undefined,
          line: path && typeof line === 'number' && Number.isFinite(line) && line > 0 ? Math.floor(line) : null,
          projectId: path ? projectId?.trim() || null : null,
          conversationId: path ? conversationId?.trim() || null : null,
        },
      });
    },
    syncPreview: (preview) => set((state) => (
      state.preview.path === preview.path
      && state.preview.line === preview.line
      && state.preview.projectId === preview.projectId
      && state.preview.conversationId === preview.conversationId
      && state.preview.resultRevision === preview.resultRevision
        ? state
        : { preview }
    )),
    panelOpen: readPanelOpen(),
    setPanelOpen: (panelOpen) => {
      get().setOpen(panelOpen);
      set(panelOpen ? { panelOpen } : { panelOpen, conversationIdOverride: null });
      queueMicrotask(() => writePanelOpen(panelOpen));
    },
    togglePanelOpen: () => {
      get().setPanelOpen(!get().panelOpen);
    },
    conversationIdOverride: null,
    setConversationIdOverride: (conversationIdOverride) => set({ conversationIdOverride }),
    openPanelForSession: (conversationId) => {
      const normalizedConversationId = conversationId.trim();
      const scope = normalizedConversationId || 'new';
      get().setScope(scope);
      get().setOpen(true, scope);
      set({ panelOpen: true, conversationIdOverride: normalizedConversationId || null });
      queueMicrotask(() => writePanelOpen(true));
    },
    panelWidthPx: readPanelWidthPx(),
    setPanelWidthPx: (px) => {
      const panelWidthPx = clampWorkspacePanelWidthPx(px);
      if (get().panelWidthPx === panelWidthPx) return;
      set({ panelWidthPx });
      queueMicrotask(() => writePanelWidthPx(panelWidthPx));
    },
    reset: () => {
      for (const pane of Object.values(get().panes)) {
        for (const tab of pane.tabs) {
          if (tab.kind === 'terminal') disposeWorkspaceTerminal(tab.terminalKey);
        }
      }
      set({
        panes: {},
        fileStatus: {},
        notices: {},
        noticeCodes: {},
        scope: EMPTY_WORKSPACE_SCOPE,
        newChatTerminal: { available: false, preparing: false },
        preview: EMPTY_WORKSPACE_PREVIEW,
        conversationIdOverride: null,
      });
      persist(get());
    },
  };
});

useGatewayStore.subscribe?.((state, previous) => {
  if (state.baseUrl !== previous.baseUrl || (previous.conversationId !== undefined && state.conversationId !== previous.conversationId)) useRightWorkspaceStore.getState().reset();
  else if (state.conversationId && !previous.conversationId) useRightWorkspaceStore.setState({ panes: read().panes });
});
