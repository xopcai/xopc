import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type ShareReachability = 'public' | 'tailnet' | 'lan' | 'local-only';

export type ShareKind = 'file' | 'directory';

export type ShareDeliveryMode = 'auto' | 'hosted' | 'private_local';

export type ShareDirectoryMeta = {
  mode: 'browse' | 'zip-only';
  entryCount: number;
  followSymlinks: boolean;
  maxDepth: number;
};

export type ShareItem = {
  id: string;
  kind: ShareKind;
  fileName: string;
  workspaceRelativePath: string;
  shareUrl: string;
  lanUrl: string | null;
  reachability: ShareReachability;
  createdAt: string;
  expiresAt: string;
  downloadCount: number;
  maxViews: number | null;
  revoked: boolean;
  expired: boolean;
  description: string | null;
  fileSize: number;
  mimeType: string;
  directory: ShareDirectoryMeta | null;
};

export type ShareListResponse = {
  ok: boolean;
  payload: { shares: ShareItem[] };
};

export type CreateShareParams = (
  | { path: string; fileId?: never; uri?: never; spaceVersion?: never }
  | { fileId: string; path?: never; uri?: never; spaceVersion?: never }
  | { uri: string; path?: never; fileId?: never; spaceVersion?: never }
  | { spaceVersion: { itemId: string; versionId: string }; path?: never; fileId?: never; uri?: never }
) & {
  fileName?: string;
  taskId?: string;
  ttlMs?: number;
  maxViews?: number | null;
  description?: string;
  conversationId?: string;
  agentId?: string;
  kind?: ShareKind;
  delivery?: ShareDeliveryMode;
  directoryMode?: 'browse' | 'zip-only';
  followSymlinks?: boolean;
  maxFileCount?: number;
  maxFolderSize?: number;
  maxDepth?: number;
};

export type CreateShareResponse = {
  ok: boolean;
  payload: {
    id: string;
    token: string;
    kind: ShareKind | 'site' | 'file_artifact';
    delivery?: 'hosted' | 'private_local';
    shareUrl: string;
    lanUrl: string | null;
    reachability: ShareReachability;
    reachabilityHint: string | null;
    expiresAt: string;
    maxViews: number | null;
    fileName: string;
    fileSize: number;
    directory: ShareDirectoryMeta | null;
  };
};

export type AutoShareResponse = {
  ok: true;
  payload: {
    share: {
      id: string;
      kind: 'file' | 'directory' | 'site';
      delivery: 'hosted' | 'private_local';
      title: string;
      description: string | null;
      shareUrl: string;
      lanUrl: string | null;
      reachability: ShareReachability;
      reachabilityHint: string | null;
      expiresAt: string;
      maxViews: number | null;
    };
    routing: { reason: string; hint: string };
  };
};

export type RevokeResponse = { ok: boolean };
export type BatchRevokeResponse = { ok: boolean; payload: { revokedCount: number } };
export type UpdateShareResponse = {
  ok: boolean;
  payload: { id: string; expiresAt: string; maxViews: number | null; shareUrl: string };
};

export type HostedPublicationItem = {
  id: string;
  kind: 'session_document' | 'note_document' | 'static_site' | 'file_artifact' | 'living_space';
  delivery: 'hosted_snapshot';
  title: string;
  description: string | null;
  status: 'staging' | 'active' | 'revoked' | 'suspended';
  revision: number | null;
  expiresAt: string;
  maxViews: number | null;
  viewCount: number;
  createdAt: string;
  updatedAt: string;
  owner: { type: 'user' | 'workspace'; id: string } | null;
  workspaceId: string | null;
  createdByPrincipalId: string | null;
  shareUrl: string | null;
  managedFromThisDevice: boolean;
};

export type HostedPublicationCapabilities = {
  protocolVersion: string;
  kinds: string[];
  publishing: { allowed: boolean; managedBy: 'platform_admin' };
  deploymentMode?: 'cloud' | 'self_hosted';
  lifecycle?: { renew?: boolean; patchMetadata?: boolean };
};

export async function fetchShares(): Promise<ShareListResponse> {
  return fetchJson<ShareListResponse>(apiUrl('/api/shares'));
}

export async function fetchHostedPublicationCapabilities(): Promise<HostedPublicationCapabilities> {
  return (await fetchJson<{ ok: true; payload: HostedPublicationCapabilities }>(
    apiUrl('/api/hosted-publications/capabilities'),
  )).payload;
}

export function isHostedShareAuthError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = 'status' in error ? (error as { status?: unknown }).status : undefined;
  if (status !== 401) return false;
  const body = 'body' in error ? (error as { body?: unknown }).body : undefined;
  if (!body || typeof body !== 'object') return false;
  const nestedCode =
    'error' in body && body.error && typeof body.error === 'object' && 'code' in body.error
      ? (body.error as { code?: unknown }).code
      : undefined;
  const code =
    typeof nestedCode === 'string'
      ? nestedCode
      : 'code' in body && typeof (body as { code?: unknown }).code === 'string'
        ? (body as { code?: string }).code
        : undefined;
  return code === 'hosted_share_auth_required' || code === 'SHARE_AUTH_REQUIRED';
}

export async function fetchHostedPublications(): Promise<{
  connected: boolean;
  publishingAllowed: boolean;
  publications: HostedPublicationItem[];
}> {
  if (!(await fetchHostedShareAuthStatus())) {
    return { connected: false, publishingAllowed: false, publications: [] };
  }
  try {
    const [response, capabilities] = await Promise.all([
      fetchJson<{ ok: true; payload: { publications: HostedPublicationItem[] } }>(apiUrl('/api/hosted-publications')),
      fetchHostedPublicationCapabilities(),
    ]);
    return {
      connected: true,
      publishingAllowed: capabilities.publishing.allowed,
      publications: response.payload.publications,
    };
  } catch (error) {
    if (isHostedShareAuthError(error)) {
      return { connected: false, publishingAllowed: false, publications: [] };
    }
    throw error;
  }
}

export async function revokeHostedPublication(id: string): Promise<void> {
  await fetchJson(apiUrl(`/api/hosted-publications/${encodeURIComponent(id)}`), { method: 'DELETE' });
}

export async function patchHostedPublication(
  id: string,
  input: {
    description?: string | null;
    maxViews?: number | null;
  },
): Promise<{
  id: string;
  title: string;
  description: string | null;
  expiresAt: string;
  maxViews: number | null;
}> {
  return (await fetchJson<{
    ok: true;
    payload: {
      id: string;
      title: string;
      description: string | null;
      expiresAt: string;
      maxViews: number | null;
    };
  }>(apiUrl(`/api/hosted-publications/${encodeURIComponent(id)}`), {
    method: 'PATCH',
    body: JSON.stringify(input),
  })).payload;
}

export async function renewHostedPublication(
  id: string,
  ttlMs?: number,
): Promise<{ id: string; expiresAt: string }> {
  return (await fetchJson<{ ok: true; payload: { id: string; expiresAt: string } }>(
    apiUrl(`/api/hosted-publications/${encodeURIComponent(id)}/renew`),
    { method: 'POST', body: JSON.stringify(ttlMs ? { ttlMs } : {}) },
  )).payload;
}

export async function createHostedFilePublication(input: {
  path: string;
  title?: string;
  description?: string;
  ttlMs?: number;
  maxViews?: number | null;
  conversationId?: string;
  agentId?: string;
}): Promise<Omit<HostedPublicationItem, 'shareUrl'> & { shareUrl: string; fileName: string; fileSize: number; mimeType: string }> {
  return (await fetchJson<{
    ok: true;
    payload: Omit<HostedPublicationItem, 'shareUrl'> & { shareUrl: string; fileName: string; fileSize: number; mimeType: string };
  }>(apiUrl('/api/hosted-publications/files'), {
    method: 'POST',
    body: JSON.stringify(input),
  })).payload;
}

export async function createAutoShare(params: {
  path?: string;
  fileId?: string;
  spaceVersion?: { itemId: string; versionId: string };
  title?: string;
  description?: string;
  ttlMs?: number;
  maxViews?: number | null;
  conversationId?: string;
  agentId?: string;
  delivery?: ShareDeliveryMode;
}): Promise<AutoShareResponse> {
  return fetchJson<AutoShareResponse>(apiUrl('/api/shares/auto'), {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function createHostedStaticSite(input: {
  path: string;
  title?: string;
  description?: string;
  ttlMs?: number;
  maxViews?: number | null;
  spaFallback?: boolean;
  conversationId?: string;
  agentId?: string;
}): Promise<Omit<HostedPublicationItem, 'shareUrl'> & { shareUrl: string; fileCount: number; totalBytes: number }> {
  return (await fetchJson<{ ok: true; payload: Omit<HostedPublicationItem, 'shareUrl'> & { shareUrl: string; fileCount: number; totalBytes: number } }>(
    apiUrl('/api/hosted-publications/static-sites'),
    { method: 'POST', body: JSON.stringify(input) },
  )).payload;
}

export async function refreshHostedStaticSite(id: string): Promise<void> {
  await fetchJson(apiUrl(`/api/hosted-publications/static-sites/${encodeURIComponent(id)}/refresh`), { method: 'POST' });
}

export async function fetchHostedPublicationRevisions(id: string): Promise<Array<{
  revision: number;
  createdAt: string;
  current: boolean;
}>> {
  return (await fetchJson<{ ok: true; payload: { revisions: Array<{ revision: number; createdAt: string; current: boolean }> } }>(
    apiUrl(`/api/hosted-publications/${encodeURIComponent(id)}/revisions`),
  )).payload.revisions;
}

export async function rollbackHostedPublication(id: string, expectedRevision: number, targetRevision: number): Promise<void> {
  await fetchJson(apiUrl(`/api/hosted-publications/${encodeURIComponent(id)}/rollback`), {
    method: 'POST',
    body: JSON.stringify({ expectedRevision, targetRevision }),
  });
}

export async function createShare(params: CreateShareParams): Promise<CreateShareResponse> {
  return fetchJson<CreateShareResponse>(apiUrl('/api/shares'), {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function revokeShare(id: string): Promise<RevokeResponse> {
  return fetchJson<RevokeResponse>(apiUrl(`/api/shares/${id}`), { method: 'DELETE' });
}

export async function cleanExpiredShares(): Promise<BatchRevokeResponse> {
  return fetchJson<BatchRevokeResponse>(apiUrl('/api/shares'), {
    method: 'DELETE',
    body: JSON.stringify({ expired: true }),
  });
}

export async function extendShare(
  id: string,
  extendTtlMs: number,
): Promise<UpdateShareResponse> {
  return fetchJson<UpdateShareResponse>(apiUrl(`/api/shares/${id}`), {
    method: 'PATCH',
    body: JSON.stringify({ extendTtlMs }),
  });
}

export type SessionShareMessage = {
  id: string;
  role: 'user' | 'assistant';
  markdown: string;
  createdAt: string;
  attachmentIds: string[];
};

export type SessionShareToolActivity = {
  id: string;
  messageId?: string;
  toolName: string;
  status: 'completed' | 'failed';
  createdAt: string;
};

export type SessionShareAttachmentCandidate = {
  id: string;
  messageId: string;
  fileName: string;
  mimeType: string;
  size: number;
};

export type SessionSharePreview = {
  transcriptId: string;
  cutoffSeq: number;
  metadataUpdatedAt: string;
  title: string;
  snapshotAt: string;
  messageCount: number;
  messages: SessionShareMessage[];
  toolActivities: SessionShareToolActivity[];
  attachmentCandidates: SessionShareAttachmentCandidate[];
};

export type SessionShareResult = {
  id: string;
  kind: 'session';
  delivery: 'hosted';
  shareUrl: string;
  lanUrl: string | null;
  reachability: ShareReachability;
  reachabilityHint: string | null;
  expiresAt: string;
  maxViews: number | null;
  fileName: string;
  messageCount: number;
  attachmentCount: number;
  snapshotRevision: number;
  includeToolActivities: boolean;
};

export type SessionShareListItem = SessionShareResult & {
  createdAt: string;
  viewCount: number;
  revoked: boolean;
  expired: boolean;
  description: string | null;
  cutoffSeq: number;
};

export type CreateHostedSessionShareInput = {
  expectedTranscriptId: string;
  expectedCutoffSeq: number;
  expectedMetadataUpdatedAt: string;
  ttlMs: number;
  maxViews: number | null;
  description?: string;
  includeToolActivities?: boolean;
  attachmentIds?: string[];
};

export type RefreshHostedSessionShareInput = {
  expectedTranscriptId: string;
  expectedCutoffSeq: number;
  expectedMetadataUpdatedAt: string;
  includeToolActivities?: boolean;
  attachmentIds?: string[];
};

export async function fetchSessionSharePreview(conversationId: string): Promise<SessionSharePreview> {
  const response = await fetchJson<{ ok: true; payload: SessionSharePreview }>(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/share-preview`),
  );
  return response.payload;
}

export async function fetchHostedSessionShares(conversationId: string): Promise<SessionShareListItem[]> {
  const response = await fetchJson<{ ok: true; payload: { shares: SessionShareListItem[] } }>(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/hosted-shares`),
  );
  return response.payload.shares;
}

export async function fetchHostedShareAuthStatus(): Promise<boolean> {
  const response = await fetchJson<{
    ok: true;
    payload: { authStatus: string; staticBearerConfigured?: boolean };
  }>(
    apiUrl('/api/auth/oauth/xopc-share'),
  );
  if (response.payload.authStatus === 'connected') return true;
  if (response.payload.staticBearerConfigured === false) return false;
  // Self-hosted xopc-share with static bearer_token does not use XOPC Cloud OAuth.
  try {
    await fetchHostedPublicationCapabilities();
    return true;
  } catch {
    return false;
  }
}

export async function createHostedSessionShare(
  conversationId: string,
  input: CreateHostedSessionShareInput,
): Promise<SessionShareResult> {
  const response = await fetchJson<{ ok: true; payload: SessionShareResult }>(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/hosted-shares`),
    { method: 'POST', body: JSON.stringify(input) },
  );
  return response.payload;
}

export async function refreshHostedSessionShare(
  conversationId: string,
  shareId: string,
  input: RefreshHostedSessionShareInput,
): Promise<SessionShareResult> {
  const response = await fetchJson<{ ok: true; payload: SessionShareResult }>(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/hosted-shares/${encodeURIComponent(shareId)}/refresh`),
    { method: 'POST', body: JSON.stringify(input) },
  );
  return response.payload;
}

export async function revokeHostedSessionShare(conversationId: string, shareId: string): Promise<void> {
  await fetchJson(
    apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/hosted-shares/${encodeURIComponent(shareId)}`),
    { method: 'DELETE' },
  );
}
