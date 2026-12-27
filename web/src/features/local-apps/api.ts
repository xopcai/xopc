import type {
  LocalAppDetail,
  LocalAppFixGuidance,
  LocalAppFixGuidanceInput,
  LocalAppPreviewSnapshot,
  LocalAppRecord,
  LocalAppValidationResult,
  SpaceBlueprintExport,
  SpaceBlueprintImportRequest,
  SpaceBlueprintImportResponse,
  SpacePromoteRequest,
  SpacePromoteResponse,
  SpacesLayout,
  SpacesLayoutPatch,
  StoreAppCatalogItem,
  StoreAppCatalogResponse,
  StoreAppDetail,
  StoreAppInstallRequest,
  StoreAppRemoveResult,
} from '@xopcai/gateway-contract';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type {
  LocalAppDetail,
  LocalAppDiagnostic,
  LocalAppFixGuidance,
  LocalAppPreviewSnapshot,
  LocalAppValidationResult,
  StoreAppCatalogItem,
  StoreAppCatalogResponse,
  StoreAppDetail,
  StoreAppRemoveResult,
} from '@xopcai/gateway-contract';
export type LocalApp = LocalAppRecord;

export async function resolveLocalAppDevelopmentConversation(id: string): Promise<string> {
  return (await fetchJson<{ conversationId: string }>(apiUrl(`/api/local-apps/${encodeURIComponent(id)}/development-conversation`), {
    method: 'POST',
  })).conversationId;
}

export async function listLocalApps(): Promise<LocalApp[]> {
  return (await fetchJson<{ apps: LocalApp[] }>(apiUrl('/api/local-apps'))).apps;
}

export async function getLocalApp(id: string): Promise<LocalAppDetail> {
  return (await fetchJson<{ app: LocalAppDetail }>(apiUrl(`/api/local-apps/${encodeURIComponent(id)}`))).app;
}

export async function validateLocalApp(id: string): Promise<LocalAppValidationResult> {
  return (await fetchJson<{ validation: LocalAppValidationResult }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(id)}/validate`),
    { method: 'POST' },
  )).validation;
}

export async function getLocalAppSnapshot(id: string, sourceHash: string): Promise<LocalAppPreviewSnapshot> {
  return (await fetchJson<{ snapshot: LocalAppPreviewSnapshot }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(sourceHash)}`),
  )).snapshot;
}

export async function getLocalAppFixGuidance(
  id: string,
  input: LocalAppFixGuidanceInput,
): Promise<LocalAppFixGuidance> {
  return (await fetchJson<{ guidance: LocalAppFixGuidance }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(id)}/fix-guidance`),
    { method: 'POST', body: JSON.stringify(input) },
  )).guidance;
}

export async function createLocalApp(input: { name?: string; idea: string; description?: string }): Promise<LocalAppDetail> {
  return (await fetchJson<{ app: LocalAppDetail }>(apiUrl('/api/local-apps'), {
    method: 'POST',
    body: JSON.stringify(input),
  })).app;
}

export async function updateLocalApp(id: string, patch: { name?: string; description?: string }): Promise<LocalAppDetail> {
  return (await fetchJson<{ app: LocalAppDetail }>(apiUrl(`/api/local-apps/${encodeURIComponent(id)}`), {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })).app;
}

export async function deleteLocalAppDraft(id: string): Promise<{ deleted: true; appId: string; extensionId: string }> {
  return fetchJson<{ deleted: true; appId: string; extensionId: string }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(id)}`),
    { method: 'DELETE' },
  );
}

export async function installLocalApp(id: string): Promise<LocalAppDetail> {
  return (await fetchJson<{ app: LocalAppDetail }>(apiUrl(`/api/local-apps/${encodeURIComponent(id)}/install`), {
    method: 'POST',
  })).app;
}

export async function rollbackLocalApp(id: string, releaseId: string): Promise<LocalAppDetail> {
  return (await fetchJson<{ app: LocalAppDetail }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(id)}/releases/${encodeURIComponent(releaseId)}/rollback`),
    { method: 'POST' },
  )).app;
}

export async function setLocalAppEnabled(id: string, enabled: boolean): Promise<LocalAppDetail> {
  return (await fetchJson<{ app: LocalAppDetail }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`),
    { method: 'POST' },
  )).app;
}

export async function uninstallLocalApp(id: string): Promise<LocalAppDetail> {
  return (await fetchJson<{ app: LocalAppDetail }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(id)}/install`),
    { method: 'DELETE' },
  )).app;
}

export async function getSpacesLayout(): Promise<SpacesLayout> {
  return fetchJson<SpacesLayout>(apiUrl('/api/spaces/layout'));
}

export async function patchSpacesLayout(patch: SpacesLayoutPatch): Promise<SpacesLayout> {
  return fetchJson<SpacesLayout>(apiUrl('/api/spaces/layout'), {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function listStoreApps(params?: {
  q?: string;
  category?: string;
  sort?: 'downloads' | 'newest';
  page?: number;
  pageSize?: number;
}): Promise<StoreAppCatalogResponse> {
  const sp = new URLSearchParams();
  if (params?.q?.trim()) sp.set('q', params.q.trim());
  if (params?.category?.trim()) sp.set('category', params.category.trim());
  if (params?.sort) sp.set('sort', params.sort);
  if (params?.page !== undefined) sp.set('page', String(params.page));
  if (params?.pageSize !== undefined) sp.set('pageSize', String(params.pageSize));
  const query = sp.toString();
  return fetchJson<StoreAppCatalogResponse>(apiUrl(`/api/local-apps/store${query ? `?${query}` : ''}`));
}

export async function listStoreAppDirectory(): Promise<StoreAppCatalogItem[]> {
  const first = await listStoreApps({ pageSize: 100 });
  const pages = await Promise.all(Array.from({ length: first.meta.totalPages - 1 }, (_, index) =>
    listStoreApps({ page: index + 2, pageSize: first.meta.pageSize })));
  return [...new Map([first, ...pages].flatMap(({ items }) => items.map((item) => [item.name, item] as const))).values()];
}

export async function getStoreAppDetail(packageName: string): Promise<StoreAppDetail> {
  return (await fetchJson<{ app: StoreAppDetail }>(
    apiUrl(`/api/local-apps/store/${encodeURIComponent(packageName)}`),
  )).app;
}

export async function installStoreApp(
  input: StoreAppInstallRequest,
): Promise<{ app: LocalAppDetail; alreadyInstalled: boolean }> {
  return fetchJson<{ app: LocalAppDetail; alreadyInstalled: boolean }>(
    apiUrl('/api/local-apps/store/install'),
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export async function upgradeStoreApp(
  appId: string,
  version?: string,
): Promise<LocalAppDetail> {
  return (await fetchJson<{ app: LocalAppDetail }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/upgrade`),
    { method: 'POST', body: JSON.stringify(version ? { version } : {}) },
  )).app;
}

export async function removeStoreApp(
  appId: string,
  options?: { deleteRecords?: boolean },
): Promise<StoreAppRemoveResult> {
  const query = options?.deleteRecords ? '?deleteRecords=1' : '';
  return fetchJson<StoreAppRemoveResult>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/store${query}`),
    { method: 'DELETE' },
  );
}

export async function promoteToSpace(input: SpacePromoteRequest): Promise<SpacePromoteResponse> {
  return fetchJson<SpacePromoteResponse>(apiUrl('/api/local-apps/promote'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function exportSpaceBlueprint(appId: string): Promise<SpaceBlueprintExport> {
  return (await fetchJson<{ blueprint: SpaceBlueprintExport }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/blueprint/export`),
  )).blueprint;
}

export async function importSpaceBlueprint(
  input: SpaceBlueprintImportRequest,
): Promise<SpaceBlueprintImportResponse> {
  return fetchJson<SpaceBlueprintImportResponse>(
    apiUrl('/api/local-apps/blueprint/import'),
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export async function fetchRemoteSpaceBlueprint(url: string): Promise<SpaceBlueprintExport> {
  return (await fetchJson<{ blueprint: SpaceBlueprintExport }>(
    apiUrl('/api/local-apps/blueprint/fetch-remote'),
    { method: 'POST', body: JSON.stringify({ url }) },
  )).blueprint;
}

export type SpaceShareMode = 'snapshot' | 'collaborative';
export type SpaceShareAccessPolicy = 'public_ro' | 'link_edit' | 'invite_only';

export interface SpaceShareBinding {
  id: string;
  shareUrl: string;
  expiresAt: string;
  maxViews: number | null;
  viewCount: number;
  snapshotRevision: number;
  title: string;
  description: string | null;
  revoked: boolean;
  spaceMeta?: {
    subdomainSlug?: string;
    spaceMode: SpaceShareMode;
    accessPolicy: SpaceShareAccessPolicy;
    allowGuestSandboxPlay: boolean;
    allowRemix: boolean;
    allowedCollections: string[];
    lastCollabCursorMs?: number;
    lastSyncedAtMs?: number;
  };
}

export interface SpaceShareCollaborator {
  email: string;
  role: 'viewer' | 'editor';
  createdAt: string;
}

export interface SpaceShareStatus {
  active: boolean;
  hostedShareConnected?: boolean;
  binding: SpaceShareBinding | null;
  collections: Array<{ name: string; title: string }>;
  collaborators: SpaceShareCollaborator[];
}

export async function getSpaceShareStatus(appId: string): Promise<SpaceShareStatus> {
  return fetchJson<SpaceShareStatus>(apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/share`));
}

export async function publishSpaceShare(
  appId: string,
  input: {
    spaceMode?: SpaceShareMode;
    accessPolicy?: SpaceShareAccessPolicy;
    allowGuestSandboxPlay?: boolean;
    allowRemix?: boolean;
    includeRealRecords?: boolean;
    publicCollections?: string[];
    appSlug?: string;
  },
): Promise<SpaceShareBinding> {
  return (await fetchJson<{ binding: SpaceShareBinding }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/share/publish`),
    { method: 'POST', body: JSON.stringify(input) },
  )).binding;
}

export async function updateSpaceSharePolicy(
  appId: string,
  patch: {
    spaceMode?: SpaceShareMode;
    accessPolicy?: SpaceShareAccessPolicy;
    allowedCollections?: string[];
  },
): Promise<SpaceShareBinding> {
  return (await fetchJson<{ binding: SpaceShareBinding }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/share/policy`),
    { method: 'PATCH', body: JSON.stringify(patch) },
  )).binding;
}

export async function revokeSpaceShare(appId: string): Promise<{ revoked: boolean }> {
  return fetchJson<{ revoked: boolean }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/share`),
    { method: 'DELETE' },
  );
}

export async function renewSpaceShare(appId: string, ttlMs?: number): Promise<SpaceShareBinding> {
  return (await fetchJson<{ binding: SpaceShareBinding }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/share/renew`),
    { method: 'POST', body: JSON.stringify(ttlMs !== undefined ? { ttlMs } : {}) },
  )).binding;
}

export async function inviteSpaceShareCollaborator(
  appId: string,
  input: { email: string; role: 'viewer' | 'editor' },
): Promise<{ collaborator: SpaceShareCollaborator; inviteCode: string; inviteUrl: string | null }> {
  return fetchJson(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/share/collaborators`),
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export async function revokeSpaceShareCollaborator(appId: string, email: string): Promise<{ ok: true }> {
  return fetchJson(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/share/collaborators/${encodeURIComponent(email)}`),
    { method: 'DELETE' },
  );
}

export async function syncSpaceShareCollabRecords(
  appId: string,
  options: { reviewMode?: 'inbox' | 'auto_accept'; pushOwnerRecords?: boolean } = {},
): Promise<{ pulled: number; imported: number; skipped: number; pendingInboxCount: number; cursorMs: number }> {
  return fetchJson(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/share/sync`),
    { method: 'POST', body: JSON.stringify(options) },
  );
}
