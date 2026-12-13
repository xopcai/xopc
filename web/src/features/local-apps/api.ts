import type {
  LocalAppAcceptanceResult,
  LocalAppAcceptanceRun,
  LocalAppDetail,
  LocalAppFixGuidance,
  LocalAppFixGuidanceInput,
  LocalAppPreviewSnapshot,
  LocalAppRecord,
  LocalAppValidationResult,
  SpaceBlueprintExport,
  SpaceBlueprintImportRequest,
  SpaceBlueprintImportResponse,
  SpaceCaptureRequest,
  SpaceCaptureResponse,
  SpaceDecisionPackListResponse,
  SpaceDecisionPackReviewRequest,
  SpaceDecisionPackReviewResponse,
  SpaceFeedBinding,
  SpaceFeedListResponse,
  SpaceFeedPatch,
  SpaceFeedSyncResponse,
  SpaceMobileRefineRequest,
  SpaceMobileRefineResponse,
  SpacePromoteRequest,
  SpacePromoteResponse,
  SpaceRecipeBinding,
  SpaceRecipeListResponse,
  SpaceRecipePatch,
  SpaceRecipeRunRequest,
  SpaceRecipeRunSnapshot,
  SpaceRecord,
  SpaceRecordReviewInput,
  SpaceRecordReviewResponse,
  SpaceRecordsListResponse,
  SpaceRecordUpsertInput,
  SpaceShareCreateRequest,
  SpaceShareCreateResponse,
  SpaceShareListResponse,
  SpacesGlancesResponse,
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
  LocalAppAcceptanceRun,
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

export async function recordLocalAppAcceptance(
  id: string,
  sourceHash: string,
  result: LocalAppAcceptanceResult,
): Promise<LocalAppAcceptanceRun> {
  return (await fetchJson<{ acceptance: LocalAppAcceptanceRun }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(id)}/acceptance-runs`),
    {
      method: 'POST',
      body: JSON.stringify({ sourceHash, ...result }),
    },
  )).acceptance;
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

export async function listSpaceRecords(
  appId: string,
  collection: string,
  options?: { sinceMs?: number; includeDeleted?: boolean; limit?: number; offset?: number },
): Promise<SpaceRecordsListResponse> {
  const params = new URLSearchParams();
  if (options?.sinceMs !== undefined) params.set('sinceMs', String(options.sinceMs));
  if (options?.includeDeleted) params.set('includeDeleted', '1');
  if (options?.limit !== undefined) params.set('limit', String(options.limit));
  if (options?.offset !== undefined) params.set('offset', String(options.offset));
  const query = params.toString();
  return fetchJson<SpaceRecordsListResponse>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/records/${encodeURIComponent(collection)}${query ? `?${query}` : ''}`),
  );
}

export async function upsertSpaceRecord(
  appId: string,
  collection: string,
  input: SpaceRecordUpsertInput,
): Promise<{ record: SpaceRecord; deduplicated: boolean }> {
  return fetchJson<{ record: SpaceRecord; deduplicated: boolean }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/records/${encodeURIComponent(collection)}`),
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export async function deleteSpaceRecord(
  appId: string,
  collection: string,
  recordId: string,
): Promise<{ record: SpaceRecord | null; deduplicated: boolean }> {
  return fetchJson<{ record: SpaceRecord | null; deduplicated: boolean }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/records/${encodeURIComponent(collection)}/${encodeURIComponent(recordId)}`),
    { method: 'DELETE' },
  );
}

export async function submitSpaceMobileRefine(
  appId: string,
  input: SpaceMobileRefineRequest,
): Promise<SpaceMobileRefineResponse> {
  return fetchJson<SpaceMobileRefineResponse>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/mobile-refine`),
    { method: 'POST', body: JSON.stringify(input) },
  );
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

export async function reviewSpaceRecord(
  appId: string,
  collection: string,
  recordId: string,
  input: SpaceRecordReviewInput,
): Promise<SpaceRecordReviewResponse> {
  return fetchJson<SpaceRecordReviewResponse>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/records/${encodeURIComponent(collection)}/${encodeURIComponent(recordId)}/review`),
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export async function listSpaceFeeds(appId: string): Promise<SpaceFeedListResponse> {
  return fetchJson<SpaceFeedListResponse>(apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/feeds`));
}

export async function patchSpaceFeed(
  appId: string,
  feedId: string,
  patch: SpaceFeedPatch,
): Promise<SpaceFeedBinding> {
  return (await fetchJson<{ feed: SpaceFeedBinding }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/feeds/${encodeURIComponent(feedId)}`),
    { method: 'PATCH', body: JSON.stringify(patch) },
  )).feed;
}

export async function syncSpaceFeed(appId: string, feedId: string): Promise<SpaceFeedSyncResponse> {
  return fetchJson<SpaceFeedSyncResponse>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/feeds/${encodeURIComponent(feedId)}/sync`),
    { method: 'POST' },
  );
}

export async function promoteToSpace(input: SpacePromoteRequest): Promise<SpacePromoteResponse> {
  return fetchJson<SpacePromoteResponse>(apiUrl('/api/local-apps/promote'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function captureToSpace(input: SpaceCaptureRequest): Promise<SpaceCaptureResponse> {
  return fetchJson<SpaceCaptureResponse>(apiUrl('/api/local-apps/capture'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function getSpaceGlances(): Promise<SpacesGlancesResponse> {
  return fetchJson<SpacesGlancesResponse>(apiUrl('/api/spaces/glances'));
}

export async function listSpaceRecipes(appId: string): Promise<SpaceRecipeListResponse> {
  return fetchJson<SpaceRecipeListResponse>(apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/recipes`));
}

export async function patchSpaceRecipe(
  appId: string,
  recipeId: string,
  patch: SpaceRecipePatch,
): Promise<SpaceRecipeBinding> {
  return (await fetchJson<{ recipe: SpaceRecipeBinding }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/recipes/${encodeURIComponent(recipeId)}`),
    { method: 'PATCH', body: JSON.stringify(patch) },
  )).recipe;
}

export async function runSpaceRecipe(
  appId: string,
  recipeId: string,
  input?: Partial<SpaceRecipeRunRequest>,
): Promise<SpaceRecipeRunSnapshot> {
  return (await fetchJson<{ run: SpaceRecipeRunSnapshot }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/recipes/${encodeURIComponent(recipeId)}/runs`),
    { method: 'POST', body: JSON.stringify(input ?? {}) },
  )).run;
}

export async function listSpaceRecipeRuns(appId: string, limit = 20): Promise<SpaceRecipeRunSnapshot[]> {
  return (await fetchJson<{ runs: SpaceRecipeRunSnapshot[] }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/recipe-runs?limit=${encodeURIComponent(String(limit))}`),
  )).runs;
}

export async function listSpaceDecisionPacks(
  appId: string,
  status: 'pending' | 'all' = 'all',
): Promise<SpaceDecisionPackListResponse> {
  return fetchJson<SpaceDecisionPackListResponse>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/decision-packs?status=${encodeURIComponent(status)}`),
  );
}

export async function reviewSpaceDecisionPack(
  appId: string,
  packId: string,
  input: SpaceDecisionPackReviewRequest,
): Promise<SpaceDecisionPackReviewResponse> {
  return fetchJson<SpaceDecisionPackReviewResponse>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/decision-packs/${encodeURIComponent(packId)}/review`),
    { method: 'POST', body: JSON.stringify(input) },
  );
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

export async function listSpaceShares(appId: string): Promise<SpaceShareListResponse> {
  return fetchJson<SpaceShareListResponse>(apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/shares`));
}

export async function createSpaceShare(
  appId: string,
  input: SpaceShareCreateRequest,
): Promise<SpaceShareCreateResponse> {
  return fetchJson<SpaceShareCreateResponse>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/shares`),
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export async function revokeSpaceShare(appId: string, shareId: string): Promise<{ revoked: boolean }> {
  return fetchJson<{ revoked: boolean }>(
    apiUrl(`/api/local-apps/${encodeURIComponent(appId)}/shares/${encodeURIComponent(shareId)}`),
    { method: 'DELETE' },
  );
}
