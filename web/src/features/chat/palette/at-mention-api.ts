import { resolveSkillPresentation } from '@xopcai/composer-core/skill-localization';
import type { EndpointKind } from '@xopcai/endpoint-tools-protocol';

import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import { fetchAgentRuntimeModelsCached } from '@/features/chat/api/registry-api';
import { getChatSkillsCached } from '@/features/chat/palette/command-palette-api';
import { fetchManagedDevices } from '@/features/endpoint-tools/management-api';
import {
  agentListDisplayDescription,
  agentListDisplayName,
} from '@/features/agents/agent-display-names';
import { listNotes } from '@/features/notes/notes-api';
import { listSessions } from '@/features/sessions/session-api';
import {
  listWorkspaceDir,
  searchWorkspaceFiles as searchManagedFiles,
  type WorkspaceEntry,
} from '@/features/workspace/workspace-api';
import { messages } from '@/i18n/messages';
import { apiFetch } from '@/lib/fetch';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

export type AtMentionItemKind =
  | 'file' | 'endpoint' | 'note' | 'session' | 'skill' | 'agent'
  | 'browser_tab';

interface AtMentionItemBase {
  id: string;
  kind: AtMentionItemKind;
  name: string;
  description: string;
}

export interface AtMentionFileItem extends AtMentionItemBase {
  kind: 'file';
  /** Workspace-relative path, or empty for the browse-up row. */
  relativePath: string;
  isDirectory: boolean;
  isBrowseUp?: boolean;
  isRecent?: boolean;
  fileRef?: {
    sourceId: string;
    expectedVersion: string;
  };
}

export interface AtMentionNoteItem extends AtMentionItemBase {
  kind: 'note';
  noteRef: {
    sourceId: string;
    expectedVersion: string;
  };
}

export interface AtMentionSessionItem extends AtMentionItemBase {
  kind: 'session';
  sessionRef: {
    sourceId: string;
    expectedVersion: string;
  };
}

export interface AtMentionSkillItem extends AtMentionItemBase {
  kind: 'skill';
  canonicalName: string;
  /** Custom wire text inserted on selection (e.g. external runtime `/${name} ` instead of `/skill:${name} `). */
  insertText?: string;
}

export interface AtMentionAgentItem extends AtMentionItemBase {
  kind: 'agent';
  agentId: string;
  avatar?: string;
}

export interface AtMentionBrowserTabItem extends AtMentionItemBase {
  kind: 'browser_tab';
  tabRef: { sourceId: string; expectedVersion: string };
  url: string;
}

export interface AtMentionEndpointItem extends AtMentionItemBase {
  kind: 'endpoint';
  endpointId: string;
  endpointKind: EndpointKind;
  lifecycle: 'online' | 'wakeable';
  action?: 'pair_device';
}

export type AtMentionItem =
  | AtMentionFileItem
  | AtMentionEndpointItem
  | AtMentionNoteItem
  | AtMentionSessionItem
  | AtMentionSkillItem
  | AtMentionAgentItem
  | AtMentionBrowserTabItem;

export interface AtMentionProviderContext {
  conversationId: string;
  currentAgentId?: string;
  language: 'en' | 'zh';
  selectedContextKeys: ReadonlySet<string>;
  recentPaths: ReadonlySet<string>;
}

export interface AtMentionProvider {
  kind: AtMentionItemKind;
  search(query: string, context: AtMentionProviderContext): Promise<AtMentionItem[]>;
}

const EMPTY_QUERY_CACHE_TTL_MS = 30_000;
let emptyQueryCache: { key: string; at: number; items: AtMentionFileItem[] } | null = null;

function mapFileEntries(
  entries: Array<{ id: string; name: string; path: string; isDirectory: boolean; revision: string }>,
  recentPaths: ReadonlySet<string>,
): AtMentionFileItem[] {
  return entries.map((entry) => ({
    id: `file:${entry.id}`,
    kind: 'file',
    name: entry.name,
    description: entry.path,
    relativePath: entry.path,
    isDirectory: entry.isDirectory,
    ...(recentPaths.has(entry.path) ? { isRecent: true } : {}),
    fileRef: { sourceId: entry.id, expectedVersion: entry.revision },
  }));
}

/** Fuzzy path search over the session workspace, including matching directories. */
export async function searchWorkspaceEntries(
  query: string,
  options: {
    projectId?: string;
    conversationId?: string;
    agentId?: string;
    limit?: number;
    recentPaths?: ReadonlySet<string>;
    signal?: AbortSignal;
    lite?: boolean;
    filesOnly?: boolean;
  },
): Promise<AtMentionFileItem[]> {
  const projectId = options.projectId?.trim();
  const conversationId = options.conversationId?.trim();
  const agentId = options.agentId?.trim();
  const limit = options.limit ?? 15;
  const normalizedQuery = query.trim();
  const recentPaths = options.recentPaths ?? new Set<string>();
  const cacheScope = projectId || conversationId;
  if (cacheScope && normalizedQuery.length === 0) {
    const now = Date.now();
    if (
      emptyQueryCache
      && emptyQueryCache.key === cacheScope
      && now - emptyQueryCache.at < EMPTY_QUERY_CACHE_TTL_MS
    ) {
      return emptyQueryCache.items.map((item) => ({
        ...item,
        ...(recentPaths.has(item.relativePath) ? { isRecent: true } : { isRecent: undefined }),
      }));
    }
  }

  const requestOptions = {
    projectId,
    conversationId,
    agentId,
    signal: options.signal,
    lite: options.lite,
    filesOnly: options.filesOnly,
  };
  const entries = normalizedQuery.length === 0
    ? await listWorkspaceDir('', requestOptions)
    : await searchManagedFiles(normalizedQuery, requestOptions, limit);
  const items = mapFileEntries(entries, recentPaths);

  if (cacheScope && normalizedQuery.length === 0) {
    emptyQueryCache = { key: cacheScope, at: Date.now(), items };
  }
  return items;
}

/** List one directory level for navigation inside the file provider. */
export async function fetchWorkspaceBrowseEntries(
  dir: string,
  options: { conversationId?: string; agentId?: string },
): Promise<WorkspaceEntry[]> {
  return listWorkspaceDir(dir, {
    conversationId: options.conversationId,
    agentId: options.agentId,
  });
}

function includesQuery(query: string, ...values: Array<string | undefined>): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return !needle || values.some((value) => value?.toLocaleLowerCase().includes(needle));
}

async function requestPayload<T>(path: string): Promise<T> {
  const response = await apiFetch(apiUrl(path));
  const body = await response.json().catch(() => ({})) as { payload?: T; error?: unknown };
  if (!response.ok || !body.payload) {
    throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${response.status}`);
  }
  return body.payload;
}

export const atMentionProviders: readonly AtMentionProvider[] = [
  {
    kind: 'file',
    search: (query, context) => searchWorkspaceEntries(query, {
      conversationId: context.conversationId,
      agentId: context.currentAgentId,
      limit: 10,
      recentPaths: context.recentPaths,
    }),
  },
  {
    kind: 'endpoint',
    async search(query, context) {
      const zh = context.language === 'zh';
      const devices = await fetchManagedDevices();
      const items: AtMentionEndpointItem[] = [];
      let hasPersonalDevice = false;
      for (const device of devices) {
        if (device.principal?.revokedAt || device.access?.revokedAt) continue;
        if (device.kind === 'desktop' || device.kind === 'mobile' || device.kind === 'bridge' || device.kind === 'browser') {
          hasPersonalDevice = true;
        }
        for (const endpoint of device.endpoints) {
          if (endpoint.lifecycle === 'offline') continue;
          if (endpoint.kind !== 'sandbox') hasPersonalDevice = true;
          const lifecycle: 'online' | 'wakeable' = endpoint.lifecycle === 'wakeable' ? 'wakeable' : 'online';
          const kindAliases = endpoint.kind === 'sandbox'
            ? ['sandbox', 'cloud', 'workspace', '沙箱', '云工作区', '云端', '工作区']
            : endpoint.kind === 'desktop'
              ? ['desktop', 'computer', 'mac', 'windows', '电脑', '桌面', '本机']
              : endpoint.kind === 'mobile'
                ? ['mobile', 'phone', 'ios', 'android', '手机']
                : [endpoint.kind, '设备', 'device'];
          const rootLabel = endpoint.workspaceSummary?.rootLabels[0];
          if (!includesQuery(
            query,
            device.displayName,
            endpoint.displayName,
            device.platform,
            ...(endpoint.workspaceSummary?.rootLabels ?? []),
            endpoint.workspaceSummary?.gitBranch,
            ...kindAliases,
          )) {
            continue;
          }
          const kindLabel = endpoint.kind === 'sandbox'
            ? (zh ? '云工作区' : 'Cloud Workspace')
            : endpoint.kind === 'desktop'
              ? (zh ? '电脑端' : 'Computer')
              : endpoint.kind === 'mobile'
                ? (zh ? '手机端' : 'Phone')
                : endpoint.kind;
          const stateLabel = lifecycle === 'wakeable'
            ? (zh ? '空闲自动休眠 · 按需唤醒' : 'Auto-hibernated · wakes on demand')
            : (zh ? '在线' : 'Online');
          const summaryLabel = rootLabel
            ? ` · ${rootLabel}${endpoint.workspaceSummary?.gitBranch ? ` (${endpoint.workspaceSummary.gitBranch})` : ''}`
            : '';
          items.push({
            id: `endpoint:${endpoint.endpointId}`,
            kind: 'endpoint',
            name: device.displayName || endpoint.displayName,
            description: `${kindLabel} · ${stateLabel}${summaryLabel}`,
            endpointId: endpoint.endpointId,
            endpointKind: endpoint.kind,
            lifecycle,
          });
        }
      }

      // Lazy on-demand companion pairing guide when no personal devices are connected yet
      if (
        !hasPersonalDevice
        && includesQuery(
          query,
          'mac',
          'windows',
          'pc',
          'desktop',
          'computer',
          'mobile',
          'phone',
          'ios',
          'android',
          'companion',
          'pair',
          '电脑',
          '桌面',
          '本机',
          '手机',
          '设备',
          '伴侣',
          '连接',
          '绑定',
        )
      ) {
        const cloudMode = useGatewayStore.getState().cloudMode || isCloudModeEnabled();
        items.push({
          id: 'endpoint:pair-companion',
          kind: 'endpoint',
          name: zh ? '连接电脑或手机伴侣端…' : 'Connect computer or phone companion…',
          description: cloudMode
            ? (zh
                ? '使用同一 XOPC Cloud 账号登录手机端，或通过桌面伴侣桥接本机项目与 Chrome'
                : 'Sign in with your XOPC Cloud account on mobile, or bridge local projects & Chrome via Desktop')
            : (zh
                ? '按需授权访问本机文件夹、浏览器或相机'
                : 'Grant on-demand access to local folders, browser, or camera'),
          endpointId: '',
          endpointKind: 'desktop',
          lifecycle: 'online',
          action: 'pair_device',
        });
      }

      return items.slice(0, 8);
    },
  },
  {
    kind: 'note',
    async search(query, context) {
      const payload = await listNotes({
        ...(query.trim() ? { search: query.trim() } : {}),
        limit: 5,
        sortBy: 'updatedAt',
        sortOrder: 'desc',
      });
      return payload.items
        .filter((note) => note.status !== 'trashed' && !context.selectedContextKeys.has(`note:${note.id}`))
        .map((note): AtMentionNoteItem => ({
          id: `note:${note.id}`,
          kind: 'note',
          name: note.title?.trim() || note.snippet?.trim() || messages(context.language).chat.commandPalette.untitledNote,
          description: note.snippet?.trim() || '',
          noteRef: { sourceId: note.id, expectedVersion: String(note.updatedAt) },
        }));
    },
  },
  {
    kind: 'session',
    async search(query, context) {
      const payload = await listSessions({
        ...(query.trim() ? { search: query.trim() } : {}),
        limit: 5,
        sortBy: 'updatedAt',
        sortOrder: 'desc',
      });
      return payload.items
        .filter((session) => session.key !== context.conversationId
          && !context.selectedContextKeys.has(`session:${session.key}`))
        .map((session): AtMentionSessionItem => ({
          id: `session:${session.key}`,
          kind: 'session',
          name: session.name?.trim() || session.key,
          description: `${session.messageCount} messages`,
          sessionRef: { sourceId: session.key, expectedVersion: session.updatedAt },
        }));
    },
  },
  {
    kind: 'skill',
    async search(query, context) {
      const normalizedAgentId = context.currentAgentId?.trim().toLowerCase();
      if (normalizedAgentId) {
        const agentsPayload = await fetchChatAgents().catch(() => null);
        const externalAgent = agentsPayload?.items.find(
          (agent) => agent.id === normalizedAgentId && Boolean(agent.execution),
        );
        if (externalAgent) {
          const runtimeData = await fetchAgentRuntimeModelsCached(externalAgent.id).catch(() => undefined);
          const runtimeLabel = runtimeData?.runtimeLabel || externalAgent.name || externalAgent.id;
          const seen = new Set<string>();
          const items: AtMentionSkillItem[] = [];
          for (const cmd of runtimeData?.commands ?? []) {
            const name = cmd.name.trim().replace(/^\/+/, '');
            const key = name.toLowerCase();
            if (!name || seen.has(key)) continue;
            seen.add(key);
            const description = cmd.description || `${runtimeLabel} ${cmd.source}`;
            if (!includesQuery(query, name, description, cmd.source)) continue;
            items.push({
              id: `ext-skill:${externalAgent.id}:${name}`,
              kind: 'skill',
              name,
              description,
              canonicalName: name,
              insertText: `/${name} `,
            });
            if (items.length >= 5) break;
          }
          return items;
        }
      }
      const payload = await getChatSkillsCached(context.currentAgentId, context.conversationId);
      return payload.skills.flatMap((skill): AtMentionSkillItem[] => {
        if (!skill.availableForCurrentAgent) return [];
        const presentation = resolveSkillPresentation(skill, context.language);
        if (!includesQuery(query, skill.name, presentation.displayName, presentation.description, ...presentation.searchTerms)) {
          return [];
        }
        return [{
          id: `skill:${skill.name}`,
          kind: 'skill',
          name: presentation.displayName,
          description: presentation.description,
          canonicalName: skill.name,
        }];
      }).slice(0, 5);
    },
  },
  {
    kind: 'agent',
    async search(query, context) {
      const payload = await fetchChatAgents();
      const agentMessages = messages(context.language).agentsSettings;
      return payload.items.flatMap((agent): AtMentionAgentItem[] => {
        const name = agentListDisplayName(agent, agentMessages);
        const description = agentListDisplayDescription(agent, agentMessages);
        if (!includesQuery(query, agent.id, name, description)) return [];
        return [{
          id: `agent:${agent.id}`,
          kind: 'agent',
          name,
          description,
          agentId: agent.id,
          ...(agent.avatar ? { avatar: agent.avatar } : {}),
        }];
      }).slice(0, 5);
    },
  },
  {
    kind: 'browser_tab',
    async search(query, context) {
      const params = new URLSearchParams({ conversationId: context.conversationId });
      const payload = await requestPayload<{ tabs: Array<{
        id: string; title: string; url: string; documentId: string; active: boolean;
      }> }>(`/api/browser/tabs?${params}`);
      return payload.tabs.flatMap((tab): AtMentionBrowserTabItem[] => {
        if (!includesQuery(query, tab.title, tab.url)) return [];
        if (context.selectedContextKeys.has(`browser_tab:${tab.id}`)) return [];
        return [{
          id: `browser-tab:${tab.id}`,
          kind: 'browser_tab',
          name: tab.title || tab.url,
          description: tab.url,
          url: tab.url,
          tabRef: { sourceId: tab.id, expectedVersion: tab.documentId },
        }];
      });
    },
  },
];
