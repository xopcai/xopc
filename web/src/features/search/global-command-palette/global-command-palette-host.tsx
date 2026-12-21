import * as Dialog from '@radix-ui/react-dialog';
import {
  AppWindow,
  Bot,
  Cable,
  Calendar,
  CheckSquare,
  Clock,
  File,
  FolderKanban,
  FolderOpen,
  Loader2,
  Puzzle,
  Search,
  Settings,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';

import { buildAutomationActionHits } from '@/features/search/global-command-palette/actions-provider';
import { buildDesktopMenuActionHits } from '@/features/search/global-command-palette/desktop-menu-provider';
import {
  agentGroupLabel,
  automationGroupLabel,
  calendarGroupLabel,
  commandPaletteGroupCaps,
  commandPaletteGroupSortKey,
  localAppGroupLabel,
  noteGroupLabel,
  recentGroupLabel,
  taskGroupLabel,
} from '@/features/search/global-command-palette/command-palette-groups';
import {
  getConnectorPaletteIndex,
  type ConnectorPaletteIndex,
} from '@/features/search/global-command-palette/connector-palette-api';
import { buildConnectorHits } from '@/features/search/global-command-palette/connectors-provider';
import {
  getFrecencyBoost,
  getRecentHitIds,
  recordPaletteUsage,
} from '@/features/search/global-command-palette/frecency';
import type { GlobalHit, GlobalHitKind } from '@/features/search/global-command-palette/types';
import { computeMatchIndices, hitRank, sortHits } from '@/features/search/global-command-palette/rank';
import { buildRouteSeeds } from '@/features/search/global-command-palette/routes-provider';
import {
  searchGlobal,
  type GlobalSearchHit,
  type GlobalSearchHitKind,
} from '@/features/search/global-command-palette/search-api';
import { buildQuickSettingHits } from '@/features/search/global-command-palette/settings-provider';
import { buildSettingsFieldHits } from '@/features/search/global-command-palette/settings-fields-provider';
import { fetchCommandsCached, getSkillsCached } from '@/features/chat/palette/command-palette-api';
import type { CommandEntry } from '@/features/chat/palette/command-palette.types';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { wireTextForSlashCommandEntry } from '@/features/chat/palette/slash-command-wire-text';
import { rememberSelectedAgent } from '@/features/chat/session/new-session-preferences';
import { searchWorkspaceEntries, type AtMentionFileItem } from '@/features/chat/palette/at-mention-api';
import { clearWorkspaceSpaceCache } from '@/features/workspace/workspace-api';
import { APP_CLOSE_ACTIVE_EVENT } from '@/lib/close-active-shortcut';
import { productReferenceDeepLink } from '@xopcai/gateway-contract';
import { useAppLinkOpener } from '@/lib/use-app-link-opener';
import { listSessions } from '@/features/sessions/session-api';
import { fetchGatewayAgents } from '@/features/settings/agents-admin-api';
import { agentListDisplayName } from '@/features/settings/agents/agent-display-names';
import { fetchGlobalDefaults, updateGlobalDefaults } from '@/features/settings/global-defaults-api';
import { useUiExtensions } from '@/features/extensions/extension-provider';
import { revalidateGatewayConfig } from '@/features/gateway/gateway-config-swr';
import { dispatchConfigReload } from '@/features/gateway/dispatch-config-reload';
import { isSkillCatalogConfigReload } from '@/features/gateway/config-reload-event';
import { fetchJson } from '@/lib/fetch';
import { useAsyncResource } from '@/lib/use-async-resource';
import { apiUrl } from '@/lib/url';
import { messages } from '@/i18n/messages';
import type { StoredLanguage } from '@/lib/storage';
import { useLocaleStore } from '@/stores/locale-store';
import { useWorkspacePreviewStore } from '@/stores/workspace-preview-store';
import { useWorkspaceEditorAgentStore } from '@/stores/workspace-editor-agent-store';

const REMOTE_SEARCH_DEBOUNCE_MS = 60;

type PaletteScope = 'all' | 'content' | 'files' | 'apps' | 'nav' | 'commands';

const PALETTE_SCOPES: readonly PaletteScope[] = ['all', 'content', 'files', 'apps', 'nav', 'commands'];

function scopeLabel(scope: PaletteScope, language: StoredLanguage): string {
  const zh = language === 'zh';
  switch (scope) {
    case 'all': return zh ? '全部' : 'All';
    case 'content': return zh ? '内容' : 'Content';
    case 'files': return zh ? '文件' : 'Files';
    case 'apps': return zh ? '智能体与应用' : 'Apps & Agents';
    case 'nav': return zh ? '导航与设置' : 'Navigate';
    case 'commands': return zh ? '命令与技能' : 'Commands';
  }
}

function kindMatchesScope(kind: GlobalHitKind, scope: PaletteScope): boolean {
  if (scope === 'all') return true;
  switch (scope) {
    case 'content':
      return kind === 'session' || kind === 'note' || kind === 'task' || kind === 'project' || kind === 'calendar_event';
    case 'files':
      return kind === 'file';
    case 'apps':
      return kind === 'agent' || kind === 'local_app' || kind === 'automation' || kind === 'connector' || kind === 'extension';
    case 'nav':
      return kind === 'route' || kind === 'setting' || kind === 'action';
    case 'commands':
      return kind === 'command' || kind === 'skill';
  }
}

function remoteTypesForScope(scope: PaletteScope): string[] | undefined {
  switch (scope) {
    case 'all':
      return undefined;
    case 'content':
      return ['session', 'project', 'task', 'note', 'calendar_event'];
    case 'apps':
      return ['agent', 'local_app', 'automation'];
    case 'files':
    case 'nav':
    case 'commands':
      return [];
  }
}

function useCurrentChatConversationId(): string | undefined {
  const { pathname } = useLocation();
  const { conversationId: conversationIdParam } = useParams();
  if (!pathname.startsWith('/chat')) return undefined;
  const raw = conversationIdParam ?? pathname.match(/^\/chat\/([^/?#]+)/)?.[1];
  if (!raw || raw === 'task') return undefined;
  const sk = decodeURIComponent(raw);
  return sk && sk !== 'new' ? sk : undefined;
}

function useCurrentProjectId(): string | undefined {
  const { pathname } = useLocation();
  const { projectId: projectIdParam } = useParams();
  if (!pathname.startsWith('/projects/')) return undefined;
  const raw = projectIdParam ?? pathname.match(/^\/projects\/([^/?#]+)/)?.[1];
  if (!raw) return undefined;
  const pid = decodeURIComponent(raw).trim();
  return pid || undefined;
}

type PaletteRow = { id: string; title: string; subtitle?: string };

type PaletteLayer = 'main' | 'models' | 'agents';

type SkillsCatalogPayload = Awaited<ReturnType<typeof getSkillsCached>>;
type SessionListItem = Awaited<ReturnType<typeof listSessions>>['items'][number];

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : Boolean(error && typeof error === 'object' && 'name' in error && (error as { name?: string }).name === 'AbortError');
}

function formatRelativeTime(timestampMs: number | undefined, language: StoredLanguage): string | null {
  if (!timestampMs || !Number.isFinite(timestampMs)) return null;
  const diffSec = Math.round((Date.now() - timestampMs) / 1000);
  const zh = language === 'zh';
  if (diffSec < -60) {
    // Future event (e.g. upcoming calendar event)
    const aheadMin = Math.round(-diffSec / 60);
    if (aheadMin < 60) return zh ? `${aheadMin}分钟后` : `in ${aheadMin}m`;
    const aheadHr = Math.round(aheadMin / 60);
    if (aheadHr < 48) return zh ? `${aheadHr}小时后` : `in ${aheadHr}h`;
    const aheadDays = Math.round(aheadHr / 24);
    return zh ? `${aheadDays}天后` : `in ${aheadDays}d`;
  }
  if (diffSec < 60) return zh ? '刚刚' : 'now';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return zh ? `${mins}分钟前` : `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return zh ? `${hours}小时前` : `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 30) return zh ? `${days}天前` : `${days}d`;
  const months = Math.round(days / 30);
  return zh ? `${months}个月前` : `${months}mo`;
}

function formatStatusLabel(status: string | undefined, language: StoredLanguage): string | null {
  if (!status) return null;
  const zh = language === 'zh';
  switch (status.toLowerCase()) {
    case 'active':
    case 'running':
      return zh ? '进行中' : 'Active';
    case 'ready':
      return zh ? '待办' : 'Ready';
    case 'backlog':
      return zh ? '待规划' : 'Backlog';
    case 'review':
      return zh ? '待验收' : 'Review';
    case 'done':
    case 'completed':
      return zh ? '已完成' : 'Done';
    case 'cancelled':
      return zh ? '已取消' : 'Cancelled';
    case 'enabled':
    case 'installed':
      return zh ? '已启用' : 'Enabled';
    case 'paused':
      return zh ? '已暂停' : 'Paused';
    case 'confirmed':
      return zh ? '已确认' : 'Confirmed';
    case 'tentative':
      return zh ? '待定' : 'Tentative';
    default:
      return null;
  }
}

async function setGlobalDefaultModel(modelRef: string): Promise<void> {
  const { defaults } = await fetchGlobalDefaults();
  await updateGlobalDefaults({
    ...defaults,
    models: {
      ...defaults.models,
      chat: { primary: modelRef, fallbacks: [] },
    },
  });
}

function selectChatAgentFromPalette(
  agentId: string,
  pathname: string,
  navigate: ReturnType<typeof useNavigate>,
  close: () => void,
) {
  const next = agentId.trim().toLowerCase();
  if (!next) return;
  rememberSelectedAgent(next);
  if (pathname.startsWith('/chat')) {
    window.dispatchEvent(new CustomEvent('xopc-set-chat-agent', { detail: { agentId: next } }));
  } else {
    navigate('/chat/new?projectScope=none', { state: { agentId: next } });
  }
  close();
}

function iconFor(hit: GlobalHit) {
  switch (hit.kind) {
    case 'connector':
      return <Cable className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />;
    case 'extension':
      return <Puzzle className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />;
    case 'route':
      return <FolderOpen className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />;
    case 'project':
      return <FolderKanban className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />;
    case 'task':
      return <CheckSquare className="size-3.5 shrink-0 text-accent-fg" aria-hidden />;
    case 'calendar_event':
      return <Calendar className="size-3.5 shrink-0 text-accent-fg" aria-hidden />;
    case 'automation':
      return <Clock className="size-3.5 shrink-0 text-accent-fg" aria-hidden />;
    case 'local_app':
      return <AppWindow className="size-3.5 shrink-0 text-accent-fg" aria-hidden />;
    case 'agent':
      return <Bot className="size-3.5 shrink-0 text-accent-fg" aria-hidden />;
    case 'session':
      return <FolderOpen className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />;
    case 'note':
    case 'file':
      return <File className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />;
    case 'command':
      return <Terminal className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />;
    case 'skill':
      return <Sparkles className="size-3.5 shrink-0 text-accent-fg" aria-hidden />;
    case 'setting':
      return <Settings className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />;
    case 'action':
      return <Zap className="size-3.5 shrink-0 text-accent-fg" aria-hidden />;
    default:
      return null;
  }
}

function HighlightText({ text, query }: { text: string; query: string }) {
  const indices = useMemo(() => computeMatchIndices(text, query), [text, query]);
  if (indices.length === 0) return <>{text}</>;

  // Merge contiguous indices into clean <mark> runs
  const nodes: Array<{ start: number; end: number; mark: boolean }> = [];
  let cursor = 0;
  let i = 0;
  while (i < indices.length) {
    const runStart = indices[i];
    let runEnd = runStart + 1;
    while (i + 1 < indices.length && indices[i + 1] === runEnd) {
      i += 1;
      runEnd += 1;
    }
    if (runStart > cursor) {
      nodes.push({ start: cursor, end: runStart, mark: false });
    }
    nodes.push({ start: runStart, end: runEnd, mark: true });
    cursor = runEnd;
    i += 1;
  }
  if (cursor < text.length) {
    nodes.push({ start: cursor, end: text.length, mark: false });
  }

  return (
    <>
      {nodes.map((node) =>
        node.mark ? (
          <mark
            key={`${node.start}-${node.end}`}
            className="rounded-xs bg-accent/15 font-semibold text-fg"
          >
            {text.slice(node.start, node.end)}
          </mark>
        ) : (
          <span key={`${node.start}-${node.end}`}>{text.slice(node.start, node.end)}</span>
        ),
      )}
    </>
  );
}

function fillChatComposerWithNavigate(
  text: string,
  pathname: string,
  navigate: ReturnType<typeof useNavigate>,
  close: () => void,
) {
  close();
  if (pathname.startsWith('/chat')) {
    dispatchFillChatComposer(text);
    return;
  }

  const skillMatch = text.match(/^\/skill:(\S+)\s*$/);
  const slashMatch = text.match(/^\/(\S+)\s*$/);
  if (skillMatch) {
    navigate(`/chat/new?skill=${encodeURIComponent(skillMatch[1])}`);
  } else if (slashMatch) {
    navigate(`/chat/new?slash=${encodeURIComponent(slashMatch[1])}`);
  } else {
    navigate('/chat/new');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        dispatchFillChatComposer(text);
      });
    });
  }
}

function buildExtensionHits(args: {
  navigate: ReturnType<typeof useNavigate>;
  close: () => void;
  uiExtensions: ReturnType<typeof useUiExtensions>;
  extensionsGroupLabel: string;
}): Array<Omit<GlobalHit, 'rank'>> {
  const hits: Array<Omit<GlobalHit, 'rank'>> = [];
  for (const extension of args.uiExtensions) {
    const list = extension.ui?.contributions?.commands;
    if (!Array.isArray(list)) continue;
    for (const command of list) {
      if (!command || typeof command.id !== 'string' || typeof command.title !== 'string') continue;
      hits.push({
        kind: 'extension',
        id: `ext:${extension.id}:${command.id}`,
        title: command.title,
        subtitle: extension.name,
        groupLabel: args.extensionsGroupLabel,
        keywords: [extension.id, extension.name, command.id],
        run: () => {
          args.close();
          if (command.opensPanel !== undefined && command.opensPanel !== '') {
            args.navigate(`/extensions/${encodeURIComponent(extension.id)}`);
          } else {
            window.dispatchEvent(
              new CustomEvent('extension-command', {
                detail: { extensionId: extension.id, commandId: command.id },
              }),
            );
          }
        },
      });
    }
  }
  return hits;
}

type PaletteUiState = {
  query: string;
  scope: PaletteScope;
  selectedIndex: number;
  paletteLayer: PaletteLayer;
};

type PaletteUiAction =
  | { type: 'setQuery'; value: string }
  | { type: 'setScope'; scope: PaletteScope }
  | { type: 'cycleScope'; delta: 1 | -1 }
  | { type: 'setSelectedIndex'; value: number | ((prev: number) => number) }
  | { type: 'setLayer'; layer: PaletteLayer }
  | { type: 'resetMain' };

function paletteUiReducer(state: PaletteUiState, action: PaletteUiAction): PaletteUiState {
  switch (action.type) {
    case 'setQuery':
      return { ...state, query: action.value, selectedIndex: 0 };
    case 'setScope':
      return { ...state, scope: action.scope, selectedIndex: 0 };
    case 'cycleScope': {
      const idx = PALETTE_SCOPES.indexOf(state.scope);
      const next = PALETTE_SCOPES[(idx + action.delta + PALETTE_SCOPES.length) % PALETTE_SCOPES.length];
      return { ...state, scope: next, selectedIndex: 0 };
    }
    case 'setSelectedIndex': {
      const next =
        typeof action.value === 'function' ? action.value(state.selectedIndex) : action.value;
      return { ...state, selectedIndex: next };
    }
    case 'setLayer':
      return { ...state, paletteLayer: action.layer, query: '', selectedIndex: 0 };
    case 'resetMain':
      return { query: '', scope: 'all', selectedIndex: 0, paletteLayer: 'main' };
  }
}

const initialPaletteUi: PaletteUiState = {
  query: '',
  scope: 'all',
  selectedIndex: 0,
  paletteLayer: 'main',
};

async function fetchModelPaletteRows(): Promise<PaletteRow[]> {
  const data = await fetchJson<{
    payload?: {
      providers?: Array<{ models?: Array<{ ref: string; name: string; available?: boolean }> }>;
    };
  }>(apiUrl('/api/registry'));
  const rows: PaletteRow[] = [];
  for (const p of data.payload?.providers ?? []) {
    for (const m of p.models ?? []) {
      if (m.available === false) continue;
      rows.push({
        id: m.ref,
        title: m.name || m.ref,
        subtitle: m.ref,
      });
    }
  }
  rows.sort((a, b) => a.title.localeCompare(b.title));
  return rows;
}

async function fetchAgentPaletteRows(language: string): Promise<PaletteRow[]> {
  const data = await fetchGatewayAgents();
  const agSettings = messages(language as 'en' | 'zh').agentsSettings;
  return data.agents.map((agent) => ({
    id: agent.id,
    title: agentListDisplayName(agent, agSettings),
    subtitle: agent.id,
  }));
}

function GlobalCommandPalettePanel({ onClose }: { onClose: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const isComposingRef = useRef(false);
  const navigate = useNavigate();
  const openAppLink = useAppLinkOpener();
  const { pathname } = useLocation();
  const language = useLocaleStore((s) => s.language);
  const uiExtensions = useUiExtensions();
  const chatConversationId = useCurrentChatConversationId();
  const currentProjectId = useCurrentProjectId();
  const editorAgentId = useWorkspaceEditorAgentStore((s) => s.agentId);
  const setPreviewPath = useWorkspacePreviewStore((s) => s.setPath);

  const [ui, dispatchUi] = useReducer(paletteUiReducer, initialPaletteUi);
  const [skillsVersion, setSkillsVersion] = useState(0);
  const [connectorsVersion, setConnectorsVersion] = useState(0);
  const [compositionTick, setCompositionTick] = useState(0);
  const { query, scope, selectedIndex, paletteLayer } = ui;

  // Warm static/cached catalogs independently once on open — never tied to query typing.
  const [commands, setCommands] = useState<CommandEntry[]>([]);
  const [skillsPayload, setSkillsPayload] = useState<SkillsCatalogPayload>({ catalog: [] } as unknown as SkillsCatalogPayload);
  const [connectorIndex, setConnectorIndex] = useState<ConnectorPaletteIndex>({ catalog: [], instances: [] });
  const [desktopMenuActionHits, setDesktopMenuActionHits] = useState<Array<Omit<GlobalHit, 'rank'>>>([]);
  const [recentSessions, setRecentSessions] = useState<SessionListItem[]>([]);

  // Remote search results update independently as soon as each endpoint resolves (no Promise.all stalling).
  const [remoteContentHits, setRemoteContentHits] = useState<GlobalSearchHit[]>([]);
  const [remoteFileEntries, setRemoteFileEntries] = useState<AtMentionFileItem[]>([]);
  const [remoteLoading, setRemoteLoading] = useState(false);

  const routeSeeds = useMemo(() => buildRouteSeeds(language), [language]);

  useEffect(() => {
    const onConfigReload = (event: Event) => {
      if (isSkillCatalogConfigReload((event as CustomEvent<unknown>).detail)) {
        setSkillsVersion((v) => v + 1);
      }
      clearWorkspaceSpaceCache();
      setConnectorsVersion((version) => version + 1);
    };
    window.addEventListener('config-reload', onConfigReload);
    return () => window.removeEventListener('config-reload', onConfigReload);
  }, []);

  useEffect(() => {
    let active = true;
    void fetchCommandsCached()
      .then((list) => { if (active) setCommands(list); })
      .catch(() => {});
    void listSessions({ limit: 8, offset: 0 })
      .then((res) => { if (active) setRecentSessions(res.items ?? []); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    void getSkillsCached()
      .then((payload) => { if (active) setSkillsPayload(payload); })
      .catch(() => {});
    return () => { active = false; };
  }, [skillsVersion]);

  useEffect(() => {
    let active = true;
    void getConnectorPaletteIndex()
      .then((idx) => { if (active) setConnectorIndex(idx); })
      .catch(() => {});
    return () => { active = false; };
  }, [connectorsVersion]);

  useEffect(() => {
    let active = true;
    void buildDesktopMenuActionHits(language, onClose)
      .then((items) => { if (active) setDesktopMenuActionHits(items); })
      .catch(() => {});
    return () => { active = false; };
  }, [language, onClose]);

  const openModelPalette = useCallback(() => {
    dispatchUi({ type: 'setLayer', layer: 'models' });
  }, []);

  const openAgentPalette = useCallback(() => {
    dispatchUi({ type: 'setLayer', layer: 'agents' });
  }, []);

  const executeHit = useCallback((hit: GlobalHit) => {
    recordPaletteUsage(hit.id);
    hit.run();
  }, []);

  const layerRowsResource = useAsyncResource(
    async () => {
      if (paletteLayer === 'models') return fetchModelPaletteRows();
      if (paletteLayer === 'agents') return fetchAgentPaletteRows(language);
      return [] as PaletteRow[];
    },
    [paletteLayer, language],
    {
      enabled: paletteLayer === 'models' || paletteLayer === 'agents',
      initial: [] as PaletteRow[],
      errorData: [] as PaletteRow[],
    },
  );

  const hasExplicitWorkspaceScope = Boolean(
    currentProjectId?.trim() || chatConversationId?.trim() || editorAgentId.trim(),
  );

  // Fast, abortable remote search (60ms debounce, paused during IME composition).
  useEffect(() => {
    if (paletteLayer !== 'main') return;
    if (isComposingRef.current) {
      setRemoteLoading(false);
      return;
    }

    const trimmed = query.trim();
    const remoteTypes = remoteTypesForScope(scope);
    const shouldSearchContent = Boolean(trimmed) && (remoteTypes === undefined || remoteTypes.length > 0);
    const shouldSearchFiles =
      scope === 'files'
      || (scope === 'all' && (hasExplicitWorkspaceScope || (trimmed.length >= 2 && /[./_-]/.test(trimmed))));

    if (!trimmed) {
      setRemoteContentHits([]);
      setRemoteLoading(false);
      if (!hasExplicitWorkspaceScope && scope !== 'files') {
        setRemoteFileEntries([]);
        return;
      }
      const controller = new AbortController();
      void searchWorkspaceEntries('', {
        projectId: currentProjectId?.trim() || undefined,
        conversationId: currentProjectId ? undefined : chatConversationId?.trim() || undefined,
        agentId: currentProjectId || chatConversationId ? undefined : editorAgentId.trim() || undefined,
        limit: 8,
        lite: true,
        filesOnly: true,
        signal: controller.signal,
      })
        .then((items) => {
          if (!controller.signal.aborted) setRemoteFileEntries(items);
        })
        .catch(() => {});
      return () => controller.abort();
    }

    if (!shouldSearchContent && !shouldSearchFiles) {
      setRemoteContentHits([]);
      setRemoteFileEntries([]);
      setRemoteLoading(false);
      return;
    }

    const controller = new AbortController();
    let pendingCount = (shouldSearchContent ? 1 : 0) + (shouldSearchFiles ? 1 : 0);
    const finishOne = () => {
      pendingCount -= 1;
      if (pendingCount <= 0 && !controller.signal.aborted) {
        setRemoteLoading(false);
      }
    };

    const timer = window.setTimeout(() => {
      if (controller.signal.aborted) return;
      setRemoteLoading(true);

      if (shouldSearchContent) {
        void searchGlobal(trimmed, {
          types: remoteTypes,
          limit: scope === 'all' ? 8 : 16,
          lite: true,
          signal: controller.signal,
        })
          .then((result) => {
            if (!controller.signal.aborted) setRemoteContentHits(result);
          })
          .catch((err) => {
            if (!controller.signal.aborted && !isAbortError(err)) setRemoteContentHits([]);
          })
          .finally(finishOne);
      } else {
        setRemoteContentHits([]);
      }

      if (shouldSearchFiles) {
        void searchWorkspaceEntries(trimmed, {
          projectId: currentProjectId?.trim() || undefined,
          conversationId: currentProjectId ? undefined : chatConversationId?.trim() || undefined,
          agentId: currentProjectId || chatConversationId ? undefined : editorAgentId.trim() || undefined,
          limit: scope === 'files' ? 20 : 10,
          lite: true,
          filesOnly: true,
          signal: controller.signal,
        })
          .then((items) => {
            if (!controller.signal.aborted) setRemoteFileEntries(items);
          })
          .catch((err) => {
            if (!controller.signal.aborted && !isAbortError(err)) setRemoteFileEntries([]);
          })
          .finally(finishOne);
      } else {
        setRemoteFileEntries([]);
      }
    }, REMOTE_SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    paletteLayer,
    query,
    scope,
    compositionTick,
    hasExplicitWorkspaceScope,
    currentProjectId,
    chatConversationId,
    editorAgentId,
  ]);

  // Synchronous 0ms local + remote merge, frecency boost, and smart ranking.
  const hits = useMemo<GlobalHit[]>(() => {
    if (paletteLayer !== 'main') return [];
    const q = query.trim();
    const close = onClose;
    const groups = messages(language).commandPalette.groups;

    const routeHits: Array<Omit<GlobalHit, 'rank'>> = routeSeeds.map((r) => ({
      kind: 'route',
      id: r.id,
      title: r.title,
      subtitle: r.subtitle,
      groupLabel: groups.navigate,
      keywords: [...(r.keywords ?? []), r.path],
      run: () => {
        close();
        navigate(r.path);
      },
    }));

    const quickHits = buildQuickSettingHits(language, {
      closePalette: close,
      openModelPalette,
      openAgentPalette,
    });

    const actionHits = buildAutomationActionHits(language, navigate, close);

    const connectorHits = buildConnectorHits({
      query: q,
      ...connectorIndex,
      labels: {
        group: groups.connectors,
        ...messages(language).commandPalette.connectors,
      },
      navigate,
      close,
    });

    const extensionHits = buildExtensionHits({
      close,
      navigate,
      uiExtensions,
      extensionsGroupLabel: groups.extensions,
    });

    const settingsFieldHits = buildSettingsFieldHits(language, navigate, close, groups.navigate);

    const commandHits: Array<Omit<GlobalHit, 'rank'>> = commands.map((c) => ({
      kind: 'command',
      id: `cmd:${c.id}`,
      title: `/${c.name}`,
      subtitle: c.description,
      groupLabel: groups.commands,
      keywords: [c.id, ...(c.aliases ?? []), c.category ?? ''],
      run: () => {
        fillChatComposerWithNavigate(wireTextForSlashCommandEntry(c), pathname, navigate, close);
      },
    }));

    const skillHits: Array<Omit<GlobalHit, 'rank'>> = (skillsPayload.catalog ?? []).flatMap((s) => {
      if (!s.enabled || s.disableModelInvocation) return [];
      return [
        {
          kind: 'skill',
          id: `skill:${s.name}`,
          title: `/skill:${s.name}`,
          subtitle: s.description,
          groupLabel: groups.skills,
          keywords: [s.source ?? '', 'skill'],
          run: () => {
            const text = `/skill:${s.name} `;
            fillChatComposerWithNavigate(text, pathname, navigate, close);
          },
        },
      ];
    });

    const recentSessionHits: Array<Omit<GlobalHit, 'rank'>> = q
      ? []
      : recentSessions.map((s) => ({
          kind: 'session',
          id: `session:${s.key}`,
          title: s.name?.trim() || s.key,
          subtitle: s.key,
          updatedAt: s.updatedAt ? Date.parse(s.updatedAt) || undefined : undefined,
          groupLabel: groups.sessions,
          keywords: [s.key, ...(s.tags ?? []), s.sourceChannel ?? ''],
          run: () => {
            close();
            navigate(`/chat/${encodeURIComponent(s.key)}`);
          },
        }));

    const contentGroups: Record<GlobalSearchHitKind, string> = {
      project: groups.projects,
      session: groups.sessions,
      task: taskGroupLabel(language),
      note: noteGroupLabel(language),
      calendar_event: calendarGroupLabel(language),
      automation: automationGroupLabel(language),
      local_app: localAppGroupLabel(language),
      agent: agentGroupLabel(language),
    };

    const contentHits: GlobalHit[] = q
      ? remoteContentHits.flatMap(({ id, reference, score, updatedAt }) => {
          if (!kindMatchesScope(reference.kind, scope)) return [];
          const hit: Omit<GlobalHit, 'rank'> = {
            kind: reference.kind,
            id,
            title: reference.title,
            subtitle: [reference.projectTitle, reference.summary].filter(Boolean).join(' · ') || undefined,
            status: reference.status,
            updatedAt,
            groupLabel: contentGroups[reference.kind] ?? groups.sessions,
            run: () => {
              close();
              void openAppLink(productReferenceDeepLink(reference));
            },
          };
          const localRank = hitRank(hit, q);
          const backendRank = Number.isFinite(score) ? Math.max(0, score) : 4;
          const baseRank = localRank !== null ? Math.min(localRank, backendRank) : backendRank;
          return [{ ...hit, rank: Math.max(0, baseRank - getFrecencyBoost(id)) }];
        })
      : [];

    const fileHits: GlobalHit[] = kindMatchesScope('file', scope)
      ? remoteFileEntries.flatMap((f, idx) => {
          if (f.isDirectory) return [];
          const hitId = `file:${f.relativePath}`;
          const baseHit: Omit<GlobalHit, 'rank'> = {
            kind: 'file',
            id: hitId,
            title: f.name,
            subtitle: f.relativePath,
            groupLabel: groups.files,
            keywords: [f.relativePath],
            run: () => {
              close();
              const rel = f.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
              const openPreview = () => setPreviewPath(rel, null, currentProjectId ?? null);
              if (pathname.startsWith('/chat') || pathname === '/assistant') {
                openPreview();
                return;
              }
              navigate('/chat');
              window.setTimeout(() => openPreview(), 0);
            },
          };
          const localRank = hitRank(baseHit, q);
          const baseRank = localRank ?? 3.1 + idx * 0.02;
          return [{ ...baseHit, rank: Math.max(0, baseRank - getFrecencyBoost(hitId)) }];
        })
      : [];

    const seeds: Array<Omit<GlobalHit, 'rank'>> = [
      ...routeHits,
      ...quickHits,
      ...actionHits,
      ...desktopMenuActionHits,
      ...extensionHits,
      ...settingsFieldHits,
      ...connectorHits,
      ...recentSessionHits,
      ...commandHits,
      ...skillHits,
    ];

    // On empty query in 'all' scope, promote recently used items into a top "Recent" group.
    const recentIds = !q && scope === 'all' ? getRecentHitIds(5) : [];
    const recentIdRank = new Map(recentIds.map((id, index) => [id, index]));
    const recentGroup = recentGroupLabel(language);

    const ranked: GlobalHit[] = [...contentHits, ...fileHits];
    for (const s of seeds) {
      if (!kindMatchesScope(s.kind, scope)) continue;
      const r = hitRank(s, q);
      if (r === null) continue;
      const recentPos = recentIdRank.get(s.id);
      if (recentPos !== undefined) {
        ranked.push({ ...s, groupLabel: recentGroup, rank: recentPos * 0.01 });
      } else {
        ranked.push({ ...s, rank: Math.max(0, r - getFrecencyBoost(s.id)) });
      }
    }

    const caps = commandPaletteGroupCaps(language);
    const sorted = sortHits(ranked);
    const grouped: GlobalHit[] = [];
    const seen: Record<string, number> = {};
    const groupBestRank = new Map<string, number>();
    const maxItems = scope === 'all' ? 36 : 24;

    for (const h of sorted) {
      const label = h.groupLabel || groups.navigate;
      const cap = scope === 'all' ? (caps[label] ?? 6) : maxItems;
      const n = (seen[label] ?? 0) + 1;
      if (n > cap) continue;
      seen[label] = n;
      if (!groupBestRank.has(label)) {
        groupBestRank.set(label, h.rank);
      }
      grouped.push(h);
      if (grouped.length >= maxItems) break;
    }

    if (q) {
      grouped.sort((a, b) => {
        const bestA = Math.floor((groupBestRank.get(a.groupLabel) ?? 99) * 2) / 2;
        const bestB = Math.floor((groupBestRank.get(b.groupLabel) ?? 99) * 2) / 2;
        if (bestA !== bestB) return bestA - bestB;
        return (
          commandPaletteGroupSortKey(language, a.groupLabel) -
            commandPaletteGroupSortKey(language, b.groupLabel) ||
          a.rank - b.rank ||
          a.title.localeCompare(b.title)
        );
      });
    } else {
      grouped.sort(
        (a, b) =>
          commandPaletteGroupSortKey(language, a.groupLabel) -
            commandPaletteGroupSortKey(language, b.groupLabel) ||
          a.rank - b.rank ||
          a.title.localeCompare(b.title),
      );
    }

    return grouped;
  }, [
    paletteLayer,
    query,
    scope,
    onClose,
    language,
    routeSeeds,
    navigate,
    openModelPalette,
    openAgentPalette,
    connectorIndex,
    uiExtensions,
    commands,
    skillsPayload,
    recentSessions,
    remoteContentHits,
    remoteFileEntries,
    desktopMenuActionHits,
    pathname,
    currentProjectId,
    openAppLink,
    setPreviewPath,
  ]);

  const displayedLayerRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const src = layerRowsResource.data;
    if (!q) return src;
    return src.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        (r.subtitle?.toLowerCase().includes(q) ?? false),
    );
  }, [layerRowsResource.data, query]);

  const clampKey = `${paletteLayer}|${scope}|${query}|${String(displayedLayerRows.length)}|${String(hits.length)}`;
  const trackedClampKeyRef = useRef(clampKey);
  if (trackedClampKeyRef.current !== clampKey) {
    trackedClampKeyRef.current = clampKey;
    const max =
      paletteLayer === 'main'
        ? Math.max(0, hits.length - 1)
        : Math.max(0, displayedLayerRows.length);
    if (selectedIndex > max) {
      dispatchUi({ type: 'setSelectedIndex', value: max });
    }
  }

  useEffect(() => {
    inputRef.current?.focus();
  }, [paletteLayer]);

  const handlePaletteKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing) return;

    if (event.key === 'Tab' && paletteLayer === 'main') {
      event.preventDefault();
      dispatchUi({ type: 'cycleScope', delta: event.shiftKey ? -1 : 1 });
      return;
    }

    if (event.key === 'Backspace' && paletteLayer !== 'main' && query === '') {
      event.preventDefault();
      dispatchUi({ type: 'resetMain' });
      return;
    }

    const maxIdx =
      paletteLayer === 'main'
        ? Math.max(0, hits.length - 1)
        : Math.max(0, displayedLayerRows.length);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      dispatchUi({ type: 'setSelectedIndex', value: (i) => Math.min(i + 1, maxIdx) });
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      dispatchUi({ type: 'setSelectedIndex', value: (i) => Math.max(0, i - 1) });
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (paletteLayer === 'models') {
        if (selectedIndex === 0) {
          dispatchUi({ type: 'resetMain' });
          return;
        }
        const row = displayedLayerRows[selectedIndex - 1];
        if (!row) return;
        void (async () => {
          await setGlobalDefaultModel(row.id);
          void revalidateGatewayConfig();
          dispatchConfigReload();
          onClose();
          dispatchUi({ type: 'resetMain' });
        })();
        return;
      }
      if (paletteLayer === 'agents') {
        if (selectedIndex === 0) {
          dispatchUi({ type: 'resetMain' });
          return;
        }
        const row = displayedLayerRows[selectedIndex - 1];
        if (!row) return;
        selectChatAgentFromPalette(row.id, pathname, navigate, onClose);
        dispatchUi({ type: 'resetMain' });
        return;
      }
      const item = hits[selectedIndex];
      if (item) {
        executeHit(item);
      }
    }
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      handlePaletteKey(event);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const btn = list.querySelector<HTMLElement>(`[data-global-palette-index="${String(selectedIndex)}"]`);
    btn?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedIndex, hits, paletteLayer, displayedLayerRows.length]);

  const subBackLabel = language === 'zh' ? '返回' : 'Back';
  const isSubLayer = paletteLayer === 'models' || paletteLayer === 'agents';
  const dialogLabel = isSubLayer
    ? language === 'zh'
      ? '选择模型或智能体'
      : 'Model or agent picker'
    : language === 'zh'
      ? '全局搜索'
      : 'Global search';

  let lastGroup = '';

  return (
    <Dialog.Root open onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[240] bg-black/40" />
        <Dialog.Content
          aria-modal="true"
          aria-label={dialogLabel}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus();
          }}
          onEscapeKeyDown={(event) => {
            if (paletteLayer !== 'main') {
              event.preventDefault();
              dispatchUi({ type: 'resetMain' });
            }
          }}
          className="fixed left-1/2 top-[min(14vh,5.5rem)] z-[241] flex h-[min(64vh,30rem)] w-[min(42rem,calc(100vw-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-panel shadow-elevated outline-none"
        >
          <Dialog.Title className="sr-only">{dialogLabel}</Dialog.Title>
          {isSubLayer ? (
            <>
              <div className="flex shrink-0 items-center gap-2 border-b border-edge px-4">
                <Search className="size-4 shrink-0 text-fg-muted" aria-hidden />
                <input
                  ref={inputRef}
                  type="search"
                  value={query}
                  onChange={(e) => dispatchUi({ type: 'setQuery', value: e.target.value })}
                  placeholder={
                    paletteLayer === 'models'
                      ? language === 'zh'
                        ? '搜索模型…'
                        : 'Search models…'
                      : language === 'zh'
                        ? '搜索智能体…'
                        : 'Search agents…'
                  }
                  className="w-full bg-transparent py-3 text-sm text-fg outline-none placeholder:text-fg-muted"
                  autoComplete="off"
                  autoCorrect="off"
                />
              </div>
              <ul
                ref={listRef}
                className="min-h-0 flex-1 overflow-y-auto p-2 text-sm [scrollbar-gutter:stable]"
                role="listbox"
              >
                <li>
                  <button
                    type="button"
                    data-global-palette-index={0}
                    className={[
                      'flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-fg-muted',
                      selectedIndex === 0 ? 'bg-surface-hover' : 'hover:bg-surface-inset',
                    ].join(' ')}
                    onMouseEnter={() => dispatchUi({ type: 'setSelectedIndex', value: 0 })}
                    onClick={() => dispatchUi({ type: 'resetMain' })}
                  >
                    ← {subBackLabel}
                  </button>
                </li>
                {layerRowsResource.loading ? (
                  <li className="rounded-lg px-3 py-6 text-center text-fg-muted">
                    {language === 'zh' ? '加载中…' : 'Loading…'}
                  </li>
                ) : displayedLayerRows.length === 0 ? (
                  <li className="rounded-lg px-3 py-6 text-center text-fg-muted">
                    {language === 'zh' ? '无结果' : 'No results'}
                  </li>
                ) : (
                  displayedLayerRows.map((row, i) => {
                    const idx = i + 1;
                    return (
                      <li key={row.id}>
                        <button
                          type="button"
                          data-global-palette-index={idx}
                          className={[
                            'flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left',
                            selectedIndex === idx ? 'bg-surface-hover text-fg' : 'text-fg hover:bg-surface-inset',
                          ].join(' ')}
                          onMouseEnter={() => dispatchUi({ type: 'setSelectedIndex', value: idx })}
                          onClick={() => {
                            if (paletteLayer === 'models') {
                              void (async () => {
                                await setGlobalDefaultModel(row.id);
                                void revalidateGatewayConfig();
                                dispatchConfigReload();
                                onClose();
                                dispatchUi({ type: 'resetMain' });
                              })();
                            } else {
                              selectChatAgentFromPalette(row.id, pathname, navigate, onClose);
                              dispatchUi({ type: 'resetMain' });
                            }
                          }}
                        >
                          <span className="min-w-0 flex-1">
                            <div className="min-w-0 truncate font-medium">
                              <HighlightText text={row.title} query={query} />
                            </div>
                            {row.subtitle ? (
                              <div className="mt-0.5 line-clamp-2 text-xs text-fg-muted">{row.subtitle}</div>
                            ) : null}
                          </span>
                        </button>
                      </li>
                    );
                  })
                )}
              </ul>
              <div className="flex shrink-0 items-center justify-between border-t border-edge bg-surface-inset/50 px-4 py-2 text-[11px] text-fg-muted">
                <span>{language === 'zh' ? '↑↓ 选择 · ↵ 确认 · Backspace 返回' : '↑↓ Navigate · ↵ Select · Backspace Back'}</span>
                <span>Esc</span>
              </div>
            </>
          ) : (
            <>
              <div className="shrink-0 border-b border-edge">
                <div className="flex items-center gap-2 px-4">
                  <Search className="size-4 shrink-0 text-fg-muted" aria-hidden />
                  <input
                    ref={inputRef}
                    type="search"
                    value={query}
                    onCompositionStart={() => {
                      isComposingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      isComposingRef.current = false;
                      setCompositionTick((t) => t + 1);
                    }}
                    onChange={(e) => dispatchUi({ type: 'setQuery', value: e.target.value })}
                    placeholder={
                      language === 'zh'
                        ? '搜索…（支持拼音如 sz / bj、会话、笔记、任务、日程、应用、文件）'
                        : 'Search… (sessions, notes, tasks, calendar, apps, files, settings, commands)'
                    }
                    className="w-full bg-transparent py-3 text-sm text-fg outline-none placeholder:text-fg-muted"
                    autoComplete="off"
                    autoCorrect="off"
                  />
                  {remoteLoading ? (
                    <Loader2
                      className="size-3.5 shrink-0 animate-spin text-fg-muted"
                      aria-label={language === 'zh' ? '正在检索' : 'Searching'}
                    />
                  ) : null}
                </div>
                <div
                  className="flex items-center gap-1 overflow-x-auto px-3 pb-2 [scrollbar-width:none]"
                  role="tablist"
                  aria-label={language === 'zh' ? '搜索范围筛选' : 'Search scope filter'}
                >
                  {PALETTE_SCOPES.map((itemScope) => {
                    const active = scope === itemScope;
                    return (
                      <button
                        key={itemScope}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => {
                          dispatchUi({ type: 'setScope', scope: itemScope });
                          inputRef.current?.focus();
                        }}
                        className={[
                          'shrink-0 rounded-md px-2 py-0.5 text-xs transition-colors',
                          active
                            ? 'bg-accent/15 font-medium text-accent-fg'
                            : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                        ].join(' ')}
                      >
                        {scopeLabel(itemScope, language)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <ul
                ref={listRef}
                className="min-h-0 flex-1 overflow-y-auto p-2 text-sm [scrollbar-gutter:stable]"
                role="listbox"
                aria-activedescendant={
                  hits[selectedIndex] ? `global-hit-${hits[selectedIndex].id}` : undefined
                }
              >
                {hits.length === 0 ? (
                  <li className="rounded-lg px-3 py-8 text-center text-fg-muted">
                    {remoteLoading
                      ? language === 'zh'
                        ? '搜索中…'
                        : 'Searching…'
                      : language === 'zh'
                        ? '无匹配结果'
                        : 'No results'}
                  </li>
                ) : (
                  hits.map((h, idx) => {
                    const header = h.groupLabel !== lastGroup ? h.groupLabel : '';
                    lastGroup = h.groupLabel;
                    const statusText = formatStatusLabel(h.status, language);
                    const timeText = formatRelativeTime(h.updatedAt, language);
                    return (
                      <li key={h.id}>
                        {header ? (
                          <div className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
                            {header}
                          </div>
                        ) : null}
                        <button
                          id={`global-hit-${h.id}`}
                          data-global-palette-index={idx}
                          type="button"
                          className={[
                            'flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left',
                            idx === selectedIndex ? 'bg-surface-hover text-fg' : 'text-fg hover:bg-surface-inset',
                          ].join(' ')}
                          onMouseEnter={() => dispatchUi({ type: 'setSelectedIndex', value: idx })}
                          onClick={() => executeHit(h)}
                        >
                          <span className="mt-0.5">{iconFor(h)}</span>
                          <span className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="min-w-0 truncate font-medium">
                                <HighlightText text={h.title} query={query} />
                              </span>
                              {(statusText || timeText) ? (
                                <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-fg-muted">
                                  {statusText ? (
                                    <span className="rounded bg-surface-inset px-1.5 py-0.5 text-[10px] font-medium text-fg-subtle">
                                      {statusText}
                                    </span>
                                  ) : null}
                                  {timeText ? <span className="tabular-nums">{timeText}</span> : null}
                                </span>
                              ) : null}
                            </div>
                            {h.subtitle ? (
                              <div className="mt-0.5 line-clamp-2 text-xs text-fg-muted">
                                <HighlightText text={h.subtitle} query={query} />
                              </div>
                            ) : null}
                          </span>
                        </button>
                      </li>
                    );
                  })
                )}
              </ul>
              <div className="flex shrink-0 items-center justify-between border-t border-edge bg-surface-inset/50 px-4 py-2 text-[11px] text-fg-muted">
                <span>
                  {language === 'zh'
                    ? '↑↓ 选择 · ↵ 打开 · Tab 切换范围'
                    : '↑↓ Navigate · ↵ Open · Tab Switch scope'}
                </span>
                <span>Esc</span>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function GlobalCommandPaletteHost() {
  const [open, setOpen] = useState(false);
  const handleClose = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey)
        && !event.shiftKey
        && !event.altKey
        && event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  useEffect(() => {
    const handler = () => setOpen(true);
    window.addEventListener('open-command-palette', handler);
    return () => window.removeEventListener('open-command-palette', handler);
  }, []);

  useEffect(() => {
    const handler = () => setOpen((p) => !p);
    window.addEventListener('toggle-command-palette', handler);
    return () => window.removeEventListener('toggle-command-palette', handler);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onCloseActive = (event: Event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
    };
    window.addEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
    return () => window.removeEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
  }, [open]);

  if (!open) return null;

  return <GlobalCommandPalettePanel onClose={handleClose} />;
}
