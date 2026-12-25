import {
  FileResourceSchema,
  FileResourceResponseSchema,
  FileResourcesResponseSchema,
  FileSpaceSchema,
  type FileResource,
  type FileSpace,
} from '@xopcai/gateway-contract';

import { MAX_WEBCHAT_ATTACHMENT_FILE_BYTES } from '@/features/chat/constants';
import { readLocalSessionDraft } from '@/features/chat/session/local-session-drafts';
import { SessionManager } from '@/features/chat/session/session-manager';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

export interface WorkspaceEntry {
  id: string;
  name: string;
  path: string;
  isDirectory: boolean;
  mimeType: string;
  revision: string;
}

export type WorkspaceDirectoryListing = { entries: WorkspaceEntry[] };
export type WorkspaceFileSearchEntry = WorkspaceEntry;

export type WorkspaceEditorRequestOptions = {
  projectId?: string;
  conversationId?: string;
  agentId?: string;
  taskRunId?: string;
};

export type FileReferenceScope = 'workspace' | 'external' | 'agent-profile' | 'missing' | 'invalid';
export type FileReferenceLocationKind = 'workspace' | 'agent-profile' | 'xopc-skills' | 'xopc-config' | 'xopc-agents' | 'host';
export type FileReferenceCapability = 'preview' | 'edit' | 'openExternal' | 'revealInFolder' | 'copyPath';
export type WorkspaceFileReference = {
  inputPath: string;
  displayName: string;
  scope: FileReferenceScope;
  locationKind?: FileReferenceLocationKind;
  exists: boolean;
  isDirectory?: boolean;
  workspaceRelativePath?: string;
  capabilities: FileReferenceCapability[];
  mtimeMs?: number;
  fileId?: string;
  fileRefId?: string;
  absolutePath?: string;
  manageRoute?: string;
};

async function readApiError(response: Response): Promise<Error> {
  const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
  return new Error(body?.error?.message ?? `HTTP ${response.status}`);
}

async function requestJson(path: string, init?: RequestInit): Promise<unknown> {
  const response = await apiFetch(apiUrl(path), init);
  if (!response.ok) throw await readApiError(response);
  return response.json();
}

const SPACE_CACHE_TTL_MS = 60_000;
const _spaceCache = new Map<string, { space: FileSpace; expiresAt: number }>();
const _spaceInflight = new Map<string, Promise<FileSpace>>();

function spaceCacheKey(options?: WorkspaceEditorRequestOptions): string {
  const gateway = useGatewayStore.getState();
  const scope = options?.projectId
    ? `project:${options.projectId}`
    : options?.conversationId
      ? `session:${options.conversationId}`
      : options?.agentId
        ? `agent:${options.agentId}`
        : 'default';
  return `${gateway.baseUrl}\u0000${gateway.conversationId}\u0000${scope}`;
}

export function clearWorkspaceSpaceCache(): void {
  _spaceCache.clear();
  _spaceInflight.clear();
}

async function resolveSpace(options?: WorkspaceEditorRequestOptions, signal?: AbortSignal): Promise<FileSpace> {
  const cacheKey = spaceCacheKey(options);
  const now = Date.now();
  const cached = _spaceCache.get(cacheKey);
  if (cached && now < cached.expiresAt) {
    return cached.space;
  }

  const inflight = _spaceInflight.get(cacheKey);
  if (inflight) return inflight;

  const task = (async () => {
    if (!options?.projectId && options?.conversationId) {
      // Only materialize if an unpersisted local draft still exists; persisted sessions
      // already have their workspace resolved and should not pay an extra /input-state RTT.
      const draft = await readLocalSessionDraft(options.conversationId).catch(() => undefined);
      if (draft) {
        await new SessionManager().materialize(options.conversationId, 'session_resources');
      }
    }
    const context = options?.projectId
      ? { kind: 'project', id: options.projectId }
      : options?.conversationId
        ? { kind: 'session', id: options.conversationId }
        : options?.agentId
          ? { kind: 'agent', id: options.agentId }
          : null;
    const path = context
      ? `/api/files/contexts/${context.kind}/${encodeURIComponent(context.id)}`
      : '/api/files/default-space';
    const body = await requestJson(path, signal ? { signal } : undefined) as { space?: unknown };
    const space = FileSpaceSchema.parse(body.space);
    _spaceCache.set(cacheKey, { space, expiresAt: Date.now() + SPACE_CACHE_TTL_MS });
    return space;
  })().finally(() => {
    _spaceInflight.delete(cacheKey);
  });

  _spaceInflight.set(cacheKey, task);
  return task;
}

function toEntry(resource: FileResource): WorkspaceEntry {
  return {
    id: resource.id,
    name: resource.name,
    path: resource.relativePath,
    isDirectory: resource.kind === 'directory',
    mimeType: resource.mimeType,
    revision: resource.revision,
  };
}

function buildResolvePayload(
  path: string,
  space: FileSpace | null,
  options?: WorkspaceEditorRequestOptions,
): Record<string, string> {
  const payload: Record<string, string> = {};
  if (space) payload.spaceId = space.id;
  payload.path = path;
  if (options?.taskRunId) payload.taskRunId = options.taskRunId;
  if (options?.conversationId) payload.conversationId = options.conversationId;
  return payload;
}

async function resolveResource(path: string, options?: WorkspaceEditorRequestOptions): Promise<FileResource> {
  const space = await resolveSpace(options).catch(() => null);
  const body = await requestJson('/api/files/resolve', {
    method: 'POST',
    body: JSON.stringify(buildResolvePayload(path, space, options)),
  }) as { resource?: unknown };
  return FileResourceSchema.parse(body.resource);
}

export async function resolveWorkspaceFileResource(
  path: string,
  options?: WorkspaceEditorRequestOptions,
  resolved?: { id: string; mtimeMs?: number },
): Promise<FileResource> {
  if (resolved) {
    const response = await apiFetch(apiUrl(`/api/files/${encodeURIComponent(resolved.id)}`));
    if (response.ok) {
      const body = await response.json() as { resource?: unknown };
      return FileResourceSchema.parse(body.resource);
    }
    if (response.status !== 404) throw await readApiError(response);
  }
  return resolveResource(path, options);
}

export async function fetchWorkspaceDirectoryListing(
  dir = '',
  options?: WorkspaceEditorRequestOptions,
): Promise<WorkspaceDirectoryListing> {
  const space = await resolveSpace(options);
  const params = new URLSearchParams();
  if (dir) params.set('path', dir);
  const body = FileResourcesResponseSchema.parse(await requestJson(
    `/api/files/spaces/${encodeURIComponent(space.id)}/children${params.size ? `?${params}` : ''}`,
  ));
  return { entries: body.items.map(toEntry) };
}

export async function listWorkspaceDir(dir = '', options?: WorkspaceEditorRequestOptions): Promise<WorkspaceEntry[]> {
  return (await fetchWorkspaceDirectoryListing(dir, options)).entries;
}

export async function fetchWorkspaceRootResource(
  options?: WorkspaceEditorRequestOptions,
): Promise<WorkspaceEntry> {
  const space = await resolveSpace(options);
  const body = FileResourceResponseSchema.parse(await requestJson(
    `/api/files/spaces/${encodeURIComponent(space.id)}/root`,
  ));
  return toEntry(body.resource);
}

export async function searchWorkspaceFiles(
  query: string,
  options?: WorkspaceEditorRequestOptions & { signal?: AbortSignal; lite?: boolean; filesOnly?: boolean },
  limit = 50,
): Promise<WorkspaceFileSearchEntry[]> {
  const space = await resolveSpace(options, options?.signal);
  const params = new URLSearchParams({ q: query.trim(), limit: String(limit), spaceId: space.id });
  if (options?.lite) params.set('lite', '1');
  if (options?.filesOnly) params.set('filesOnly', '1');
  const body = FileResourcesResponseSchema.parse(
    await requestJson(`/api/files/search?${params}`, options?.signal ? { signal: options.signal } : undefined),
  );
  return body.items.map(toEntry);
}

export async function readWorkspaceFile(
  path: string,
  options?: WorkspaceEditorRequestOptions,
  resolved?: { id: string; mtimeMs?: number },
): Promise<{ content: string; path: string; mtimeMs?: number; revision: string; fileId: string }> {
  if (resolved) {
    const response = await apiFetch(apiUrl(`/api/files/${encodeURIComponent(resolved.id)}/content`));
    const revision = response.headers.get('ETag');
    if (response.ok && revision) return { content: await response.text(), path, mtimeMs: resolved.mtimeMs, revision, fileId: resolved.id };
    if (!response.ok && response.status !== 404) throw await readApiError(response);
  }
  const resource = await resolveResource(path, options);
  const response = await apiFetch(apiUrl(`/api/files/${encodeURIComponent(resource.id)}/content`));
  if (!response.ok) throw await readApiError(response);
  return { content: await response.text(), path: resource.relativePath, mtimeMs: resource.modifiedAt, revision: response.headers.get('ETag') ?? resource.revision, fileId: resource.id };
}

export async function resolveWorkspaceFileReference(
  path: string,
  options?: WorkspaceEditorRequestOptions,
): Promise<WorkspaceFileReference | null> {
  const space = await resolveSpace(options).catch(() => null);
  try {
    const body = await requestJson('/api/files/resolve', {
      method: 'POST', body: JSON.stringify(buildResolvePayload(path, space, options)),
    }) as { resource?: unknown; absolutePath?: string };
    const resource = FileResourceSchema.parse(body.resource);
    return {
      absolutePath: body.absolutePath,
      fileId: resource.id,
      inputPath: path,
      displayName: resource.name,
      scope: body.absolutePath ? 'external' : 'workspace',
      locationKind: body.absolutePath ? 'host' : 'workspace',
      exists: true,
      isDirectory: resource.kind === 'directory',
      workspaceRelativePath: resource.relativePath,
      capabilities: resource.capabilities.filter((capability): capability is 'preview' | 'edit' => capability === 'preview' || capability === 'edit'),
      mtimeMs: resource.modifiedAt,
    };
  } catch {
    if (!space) return null;
    try {
      const body = await requestJson('/api/files/resolve-reference', {
        method: 'POST', body: JSON.stringify({ spaceId: space.id, path, conversationId: options?.conversationId }),
      }) as { reference: WorkspaceFileReference };
      return body.reference;
    } catch { return null; }
  }
}

export async function resolveFileReferenceAction(
  fileRefId: string,
  action: 'openExternal' | 'revealInFolder',
  options?: WorkspaceEditorRequestOptions,
): Promise<{ absolutePath: string; isDirectory: boolean }> {
  return await requestJson(`/api/files/references/${encodeURIComponent(fileRefId)}/action`, {
    method: 'POST', body: JSON.stringify({ action, conversationId: options?.conversationId }),
  }) as { absolutePath: string; isDirectory: boolean };
}

export async function fetchWorkspaceFileBlob(
  path: string,
  options?: WorkspaceEditorRequestOptions,
  resolved?: { id: string; mtimeMs?: number },
): Promise<Blob> {
  if (resolved) {
    const response = await apiFetch(apiUrl(`/api/files/${encodeURIComponent(resolved.id)}/content`), { headers: { Accept: '*/*' } });
    if (response.ok) return response.blob();
    if (response.status !== 404) throw await readApiError(response);
  }
  const resource = await resolveResource(path, options);
  const response = await apiFetch(apiUrl(`/api/files/${encodeURIComponent(resource.id)}/content`), { headers: { Accept: '*/*' } });
  if (!response.ok) throw await readApiError(response);
  return response.blob();
}

export async function writeWorkspaceFile(
  path: string,
  content: string,
  options?: WorkspaceEditorRequestOptions,
  expectedRevision?: string,
): Promise<{ path: string; mtimeMs?: number; revision: string }> {
  const resource = await resolveResource(path, options);
  const body = await requestJson(`/api/files/${encodeURIComponent(resource.id)}/content`, {
    method: 'PUT',
    body: JSON.stringify({ content, revision: expectedRevision ?? resource.revision }),
  }) as { resource?: unknown };
  const updated = FileResourceSchema.parse(body.resource);
  return { path: updated.relativePath, mtimeMs: updated.modifiedAt, revision: updated.revision };
}

export async function uploadWorkspaceFile(
  file: File,
  directory = '',
  options?: WorkspaceEditorRequestOptions,
): Promise<WorkspaceEntry> {
  if (file.size > MAX_WEBCHAT_ATTACHMENT_FILE_BYTES) {
    throw new Error('Uploaded file exceeds 32 MB limit');
  }
  const space = await resolveSpace(options);
  const form = new FormData();
  form.set('directory', directory);
  form.set('file', file);
  const response = await apiFetch(apiUrl(`/api/files/spaces/${encodeURIComponent(space.id)}/upload`), {
    method: 'POST',
    body: form,
  });
  if (!response.ok) throw await readApiError(response);
  const body = FileResourceResponseSchema.parse(await response.json());
  return toEntry(body.resource);
}

export async function deleteWorkspaceFile(fileId: string): Promise<void> {
  const response = await apiFetch(apiUrl(`/api/files/${encodeURIComponent(fileId)}`), { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response);
}

export function downloadTextFile(fileName: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function downloadBinaryFile(fileName: string, data: ArrayBuffer, mimeType: string): void {
  const blob = new Blob([data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
