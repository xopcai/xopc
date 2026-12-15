import { fetchGatewayConfigSwrResponse } from '@/features/gateway/gateway-config-swr';
import {
  EXTERNAL_CONTEXT_ACCESS_MODES,
  EXTERNAL_PERMISSION_MODES,
  isExternalAgentKind,
  type ExternalAgentKind,
  type ExternalContextAccess,
  type ExternalPermissionMode,
  type StoreAgentLocalizations,
} from '@/features/settings/types/agent-gateway';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

function parseContextAccess(raw: unknown): ExternalContextAccess | undefined {
  return typeof raw === 'string' && (EXTERNAL_CONTEXT_ACCESS_MODES as readonly string[]).includes(raw)
    ? (raw as ExternalContextAccess)
    : undefined;
}

function parsePermissionMode(raw: unknown): ExternalPermissionMode | undefined {
  return typeof raw === 'string' && (EXTERNAL_PERMISSION_MODES as readonly string[]).includes(raw)
    ? (raw as ExternalPermissionMode)
    : undefined;
}

export type ChatAgentOption = {
  id: string;
  name?: string;
  description?: string;
  avatar?: string;
  role?: string;
  purpose?: string;
  execution?: ExternalAgentKind;
  permissionMode?: ExternalPermissionMode;
  contextAccess?: ExternalContextAccess;
  responsibilities?: string[];
  skills?: string[];
  storeLocalizations?: StoreAgentLocalizations;
};

export type ChatAgentsPayload = {
  defaultId: string;
  items: ChatAgentOption[];
};

const CHAT_AGENTS_CACHE_TTL_MS = 30_000;

let _chatAgentsInflight: Promise<ChatAgentsPayload> | null = null;
let _chatAgentsCache: { scope: string; payload: ChatAgentsPayload; expiresAt: number } | null = null;

function currentGatewayScope(): string {
  const state = useGatewayStore.getState();
  return `${state.baseUrl ?? ''}\0${state.conversationId ?? ''}`;
}

export async function fetchChatAgents(options?: unknown): Promise<ChatAgentsPayload> {
  const forceRefresh = Boolean(
    options && typeof options === 'object' && !Array.isArray(options)
    && (options as { forceRefresh?: boolean }).forceRefresh === true,
  );
  const scope = currentGatewayScope();
  if (!forceRefresh && _chatAgentsCache && _chatAgentsCache.scope === scope && Date.now() < _chatAgentsCache.expiresAt) {
    return _chatAgentsCache.payload;
  }
  if (!forceRefresh && _chatAgentsInflight) return _chatAgentsInflight;
  const pending = fetchChatAgentsUncached()
    .then((payload) => {
      if (currentGatewayScope() === scope) {
        _chatAgentsCache = { scope, payload, expiresAt: Date.now() + CHAT_AGENTS_CACHE_TTL_MS };
      }
      return payload;
    })
    .finally(() => {
      if (_chatAgentsInflight === pending) _chatAgentsInflight = null;
    });
  _chatAgentsInflight = pending;
  return pending;
}

async function fetchChatAgentsUncached(): Promise<ChatAgentsPayload> {
  const agentsRes = await apiFetch(apiUrl('/api/agents'));
  if (agentsRes.ok) {
    const data = (await agentsRes.json()) as {
      ok?: boolean;
      payload?: {
        defaultId?: string;
        agents?: Array<{
          id?: string;
          name?: string;
          description?: string;
          avatar?: string;
          storeLocalizations?: StoreAgentLocalizations;
          override?: { purpose?: string; execution?: { kind?: string; permissionMode?: string; contextAccess?: string } };
          effective?: { skills?: { mode?: string; include?: string[] } };
        }>;
      };
    };
    if (data.ok && data.payload?.defaultId && Array.isArray(data.payload.agents)) {
      const defaultId = data.payload.defaultId.trim().toLowerCase();
      const items: ChatAgentOption[] = data.payload.agents
        .filter((a): a is NonNullable<typeof a> & { id: string } =>
          Boolean(a && typeof a.id === 'string' && a.id.trim()),
        )
        .map((a) => {
          const permissionMode = parsePermissionMode(a.override?.execution?.permissionMode);
          const contextAccess = parseContextAccess(a.override?.execution?.contextAccess);
          return {
            id: a.id.trim().toLowerCase(),
            ...(a.override?.purpose ? { purpose: a.override.purpose } : {}),
            ...(isExternalAgentKind(a.override?.execution?.kind) ? { execution: a.override.execution.kind } : {}),
            ...(permissionMode ? { permissionMode } : {}),
            ...(contextAccess ? { contextAccess } : {}),
            name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : undefined,
            description:
              typeof a.description === 'string' && a.description.trim() ? a.description.trim() : undefined,
            ...(typeof a.avatar === 'string' && a.avatar.trim() ? { avatar: a.avatar.trim() } : {}),
            ...(a.storeLocalizations ? { storeLocalizations: a.storeLocalizations } : {}),
            skills: (a.effective?.skills?.mode === 'selected' ? a.effective.skills.include ?? [] : []).filter(
              (item): item is string => typeof item === 'string' && Boolean(item.trim()),
            ),
          };
        });
      if (items.length > 0) {
        return { defaultId, items };
      }
    }
  }

  const data = (await fetchGatewayConfigSwrResponse()) as {
    payload?: {
      config?: {
        agents?: { defaultId?: string; list?: Array<{ id?: string; purpose?: string; execution?: { kind?: string; permissionMode?: string; contextAccess?: string }; enabled?: boolean }> };
      };
    };
  };
  const agents = data.payload?.config?.agents;
  const defaultId = (agents?.defaultId ?? 'main').trim().toLowerCase();
  const raw = Array.isArray(agents?.list) ? agents.list : [];
  const items: ChatAgentOption[] = raw
    .filter((e): e is typeof e & { id: string } =>
      Boolean(e && e.enabled !== false && typeof e.id === 'string' && e.id.trim()),
    )
    .map((e) => {
      const permissionMode = parsePermissionMode(e.execution?.permissionMode);
      const contextAccess = parseContextAccess(e.execution?.contextAccess);
      return {
        id: e.id.trim().toLowerCase(),
        ...(e.purpose ? { purpose: e.purpose } : {}),
        ...(isExternalAgentKind(e.execution?.kind) ? { execution: e.execution.kind } : {}),
        ...(permissionMode ? { permissionMode } : {}),
        ...(contextAccess ? { contextAccess } : {}),
      };
    });
  if (items.length === 0) {
    return { defaultId, items: [{ id: defaultId }] };
  }
  return { defaultId, items };
}
