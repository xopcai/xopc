import {
  buildSidebarChatListPath,
  buildSidebarLayoutPath,
  buildSessionActionPath,
  buildSessionDetailPath,
  buildSessionListQueryString,
  parseSessionActionResponse,
  parseSessionRenameResponse,
  parseSessionResponse,
  parseSidebarChatListResponse,
  sessionListDedupeKey,
  type SidebarChatListProject as GatewaySidebarChatListProject,
  type SidebarChatListResponse as GatewaySidebarChatListResponse,
  type SidebarSessionFilter,
} from '@xopcai/gateway-contract';

import { apiFetchWithStartupRetry } from '@/lib/gateway-startup-retry';
import { fetchJson } from '@/lib/fetch';
import { formatApiHttpError } from '@/lib/http-error-message';
import { apiUrl } from '@/lib/url';
import type { Project } from '@/features/projects/api';

import type {
  PaginatedResult,
  SessionDetail,
  SessionListQuery,
  SessionMetadata,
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
  sidebarFilter?: SidebarSessionFilter;
}): Promise<SidebarChatListResponse> {
  const url = apiUrl(buildSidebarChatListPath(query));
  const res = await apiFetchWithStartupRetry(url);
  if (!res.ok) {
    const errorBody = (await res.json().catch(() => ({}))) as {
      error?: string | { message?: string };
    };
    const serverMessage =
      typeof errorBody.error === 'string' ? errorBody.error : errorBody.error?.message;
    const msg = formatApiHttpError(res.status, res.statusText, serverMessage);
    const retryAfterHeader = res.headers.get('Retry-After');
    const retryAfter = retryAfterHeader == null ? Number.NaN : Number(retryAfterHeader);
    throw Object.assign(new Error(msg), {
      status: res.status,
      body: errorBody,
      ...(Number.isFinite(retryAfter) && retryAfter >= 0 ? { retryAfterMs: retryAfter * 1_000 } : {}),
    });
  }
  return parseSidebarChatListResponse(await res.json()) as SidebarChatListResponse;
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

export async function exportSessionMarkdown(key: string): Promise<string> {
  const data = await fetchJson<{ content?: string }>(
    apiUrl(`/api/sessions/${encodeURIComponent(key)}/export?format=markdown`),
  );
  if (typeof data.content !== 'string') {
    throw new Error('Failed to export conversation');
  }
  return data.content;
}

export interface SessionUnreadSnapshot {
  conversationId: string;
  transcriptId: string;
  lastSeq: number;
  unreadCount: number;
}

export async function markSessionUnread(key: string): Promise<SessionUnreadSnapshot> {
  const data = await fetchJson<{ ok: boolean; payload?: SessionUnreadSnapshot; error?: string }>(
    apiUrl(`/api/sessions/${encodeURIComponent(key)}/unread`),
    { method: 'POST' },
  );
  if (!data.ok || !data.payload) {
    throw new Error(data.error ?? 'Failed to mark session unread');
  }
  window.dispatchEvent(new CustomEvent('session-unread-updated', {
    detail: {
      domain: 'conversations',
      ...data.payload,
      reason: 'marked_unread',
    },
  }));
  return data.payload;
}

export async function markSessionRead(
  key: string,
  transcriptId: string,
  lastSeq: number,
): Promise<SessionUnreadSnapshot> {
  const data = await fetchJson<{ ok: boolean; payload?: SessionUnreadSnapshot; error?: string }>(
    apiUrl(`/api/sessions/${encodeURIComponent(key)}/read`),
    {
      method: 'POST',
      body: JSON.stringify({ transcriptId, lastSeq }),
    },
  );
  if (!data.ok || !data.payload) {
    throw new Error(data.error ?? 'Failed to mark session read');
  }
  window.dispatchEvent(new CustomEvent('session-unread-updated', {
    detail: {
      domain: 'conversations',
      ...data.payload,
      reason: 'marked_read',
    },
  }));
  return data.payload;
}

export async function forkSession(key: string): Promise<{ conversationId: string; rowCount: number }> {
  const data = await fetchJson<{
    ok: boolean;
    conversationId?: string;
    rowCount?: number;
    error?: string;
  }>(apiUrl(`/api/sessions/${encodeURIComponent(key)}/fork`), {
    method: 'POST',
    body: JSON.stringify({}),
  });
  if (!data.ok || !data.conversationId) {
    throw new Error(data.error ?? 'Failed to fork conversation');
  }
  window.dispatchEvent(new CustomEvent('session-updated', { detail: { key: data.conversationId } }));
  return { conversationId: data.conversationId, rowCount: data.rowCount ?? 0 };
}

export interface HandoffBackChangedFile {
  path: string;
  status?: 'added' | 'modified' | 'deleted' | 'renamed';
  added?: number;
  removed?: number;
}

export interface HandoffBackToAssistantResponse {
  targetConversationId: string;
  entryId: string | null;
  summary?: string;
  summaryMode?: 'llm' | 'fallback' | 'explicit';
  changedFiles: HandoffBackChangedFile[];
}

export async function handoffSessionBackToAssistant(key: string): Promise<HandoffBackToAssistantResponse> {
  const data = await fetchJson<{
    ok?: boolean;
    targetConversationId?: string;
    entryId?: string | null;
    summary?: string;
    summaryMode?: 'llm' | 'fallback' | 'explicit';
    changedFiles?: HandoffBackChangedFile[];
    error?: string;
  }>(apiUrl(`/api/sessions/${encodeURIComponent(key)}/handoff-back-to-assistant`), {
    method: 'POST',
    body: JSON.stringify({}),
  });
  if (!data.ok || !data.targetConversationId) {
    throw new Error(data.error ?? 'Failed to hand off summary back to Ada');
  }
  return {
    targetConversationId: data.targetConversationId,
    entryId: data.entryId ?? null,
    summary: data.summary,
    summaryMode: data.summaryMode,
    changedFiles: Array.isArray(data.changedFiles) ? data.changedFiles : [],
  };
}
