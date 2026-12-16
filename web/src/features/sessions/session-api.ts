import {
  buildSidebarChatListPath,
  buildSidebarLayoutPath,
  buildSessionActionPath,
  buildSessionDetailPath,
  buildSessionListQueryString,
  buildSessionStatsPath,
  parseSessionActionResponse,
  parseSessionRenameResponse,
  parseSessionResponse,
  parseSessionStatsResponse,
  parseSidebarChatListResponse,
  sessionListDedupeKey,
  type SidebarChatListProject as GatewaySidebarChatListProject,
  type SidebarChatListResponse as GatewaySidebarChatListResponse,
} from '@xopcai/gateway-contract';

import { apiFetchWithStartupRetry } from '@/lib/gateway-startup-retry';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import type { Project } from '@/features/projects/api';

import type {
  PaginatedResult,
  SessionDetail,
  SessionListQuery,
  SessionMetadata,
  SessionStats,
} from '@/features/sessions/session.types';

type SessionListPage = PaginatedResult<SessionMetadata> & {
  childrenByConversationId?: GatewaySidebarChatListResponse['childrenByConversationId'];
};
const listSessionsInflight = new Map<string, Promise<SessionListPage>>();
const sessionDetailInflight = new Map<string, Promise<SessionDetail>>();

export type SidebarChatListProject = GatewaySidebarChatListProject<Project>;
export type SidebarChatListResponse = GatewaySidebarChatListResponse<Project>;

/**
 * List sessions (paginated). Concurrent calls with the same query share one HTTP request so the
 * sidebar and chat initial fetch do not triple-fetch the first page on load.
 */
export async function listSessions(query?: SessionListQuery): Promise<SessionListPage> {
  const key = sessionListDedupeKey(query);
  const existing = listSessionsInflight.get(key);
  if (existing) return existing;

  const url = apiUrl(`/api/sessions${buildSessionListQueryString(query)}`);
  const pending = (async () => {
    const res = await apiFetchWithStartupRetry(url);
    if (!res.ok) {
      const errorBody = (await res.json().catch(() => ({}))) as {
        error?: string | { message?: string };
      };
      const serverMessage =
        typeof errorBody.error === 'string' ? errorBody.error : errorBody.error?.message;
      throw new Error(serverMessage ?? `HTTP ${res.status}`);
    }
    return (await res.json()) as SessionListPage;
  })().finally(() => {
    listSessionsInflight.delete(key);
  });
  listSessionsInflight.set(key, pending);
  return pending;
}

export async function fetchSidebarChatList(query?: {
  projectLimit?: number;
  projectOffset?: number;
  sessionPreviewLimit?: number;
  inboxLimit?: number;
  inboxOffset?: number;
  staleDays?: number;
  includeConversationId?: string;
}): Promise<SidebarChatListResponse> {
  return parseSidebarChatListResponse(
    await fetchJson<unknown>(apiUrl(buildSidebarChatListPath(query))),
  ) as SidebarChatListResponse;
}

export async function saveSidebarLayout(input: {
  containerId: string;
  itemIds: string[];
  expectedRevision: number;
}): Promise<{ containerId: string; itemIds: string[]; revision: number }> {
  const result = await fetchJson<{
    ok: boolean;
    error?: string;
    layout?: { containerId: string; itemIds: string[]; revision: number };
  }>(apiUrl(buildSidebarLayoutPath(input.containerId)), {
    method: 'PUT',
    body: JSON.stringify({ itemIds: input.itemIds, expectedRevision: input.expectedRevision }),
  });
  if (!result.ok || !result.layout) throw new Error(result.error ?? 'Failed to save sidebar order');
  return result.layout;
}

export async function getSessionStats(): Promise<SessionStats> {
  return parseSessionStatsResponse(await fetchJson<unknown>(apiUrl(buildSessionStatsPath())));
}

export async function getSessionDetail(
  key: string,
  options?: Parameters<typeof buildSessionDetailPath>[1],
): Promise<SessionDetail> {
  const url = apiUrl(buildSessionDetailPath(key, options));
  const existing = sessionDetailInflight.get(url);
  if (existing) return existing;

  const pending = (async () => {
    const data = parseSessionResponse(await fetchJson<unknown>(url));
    if (!data.session) throw new Error('Session not found');
    return data.session;
  })().finally(() => {
    if (sessionDetailInflight.get(url) === pending) {
      sessionDetailInflight.delete(url);
    }
  });
  sessionDetailInflight.set(url, pending);
  return pending;
}

export async function resolveSession(
  input: { transcriptId?: string; conversationId?: string; key?: string },
): Promise<{ conversationId: string; transcriptId: string; session: SessionDetail }> {
  const data = await fetchJson<{
    ok: boolean;
    payload?: { conversationId: string; transcriptId: string; session: SessionDetail };
    error?: string;
  }>(apiUrl('/api/sessions/resolve'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
  if (!data.ok || !data.payload) {
    throw new Error(data.error ?? 'Session not found');
  }
  return data.payload;
}

export async function deleteSession(key: string): Promise<void> {
  const result = parseSessionActionResponse(
    await fetchJson<unknown>(apiUrl(buildSessionActionPath(key, 'delete')), { method: 'DELETE' }),
  );
  if (result.deleted !== true) throw new Error(result.error || 'Session deletion failed');
}

export async function renameSession(key: string, name: string): Promise<{ renamed: boolean }> {
  const parsed = parseSessionRenameResponse(
    await fetchJson<unknown>(apiUrl(buildSessionActionPath(key, 'rename')), {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  );
  return { renamed: parsed.renamed === true };
}

export async function archiveSession(key: string): Promise<void> {
  parseSessionActionResponse(
    await fetchJson<unknown>(apiUrl(buildSessionActionPath(key, 'archive')), { method: 'POST' }),
  );
}

export async function unarchiveSession(key: string): Promise<void> {
  parseSessionActionResponse(
    await fetchJson<unknown>(apiUrl(buildSessionActionPath(key, 'unarchive')), { method: 'POST' }),
  );
}

export async function pinSession(key: string): Promise<void> {
  parseSessionActionResponse(
    await fetchJson<unknown>(apiUrl(buildSessionActionPath(key, 'pin')), { method: 'POST' }),
  );
  window.dispatchEvent(new CustomEvent('session-updated', { detail: { key, pinned: true } }));
}

export async function unpinSession(key: string): Promise<void> {
  parseSessionActionResponse(
    await fetchJson<unknown>(apiUrl(buildSessionActionPath(key, 'unpin')), { method: 'POST' }),
  );
  window.dispatchEvent(new CustomEvent('session-updated', { detail: { key, pinned: false } }));
}

export async function patchSessionProject(
  key: string,
  projectId: string | null,
  project?: Project | null,
): Promise<SessionDetail> {
  const data = parseSessionResponse(
    await fetchJson<unknown>(apiUrl(`/api/sessions/${encodeURIComponent(key)}`), {
      method: 'PATCH',
      body: JSON.stringify({ projectId }),
    }),
  );
  if (!data.session) throw new Error('Session not found');
  window.dispatchEvent(new CustomEvent('session-updated', {
    detail: project !== undefined ? { key, projectId, project } : { key, projectId },
  }));
  window.dispatchEvent(new CustomEvent('session-model-config-stale', { detail: { conversationId: key } }));
  if (projectId) {
    window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: projectId } }));
  }
  return data.session;
}

export async function patchSessionAgent(key: string, agentId: string): Promise<SessionDetail> {
  const normalized = agentId.trim().toLowerCase();
  const data = parseSessionResponse(
    await fetchJson<unknown>(apiUrl(`/api/sessions/${encodeURIComponent(key)}`), {
      method: 'PATCH',
      body: JSON.stringify({ agentId: normalized }),
    }),
  );
  if (!data.session) throw new Error('Session not found');
  window.dispatchEvent(new CustomEvent('session-updated', { detail: { key, agentId: normalized } }));
  window.dispatchEvent(new CustomEvent('session-model-config-stale', { detail: { conversationId: key } }));
  return data.session;
}

export async function exportSessionJson(key: string): Promise<string> {
  const data = await fetchJson<{ content: string }>(
    apiUrl(`/api/sessions/${encodeURIComponent(key)}/export?format=json`),
  );
  return data.content;
}
