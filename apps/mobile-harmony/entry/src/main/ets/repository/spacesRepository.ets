import { gatewaySession } from '../service/gatewaySession';
import {
  createEmptySpacesLayout,
  isReplaceableMobileTab,
  XopcReplaceableMobileTab,
  XopcSpaceBundleFile,
  XopcSpaceBundleManifest,
  XopcSpaceClearSeedResponse,
  XopcSpaceDetailWithReleases,
  XopcSpaceMobilePinEntry,
  XopcSpaceMobileRefineResponse,
  XopcSpaceQuickSettingsPatch,
  XopcSpaceRecordConflictItem,
  XopcSpaceRecordDTO,
  XopcSpaceRecordMutationItem,
  XopcSpaceRecordsListDTO,
  XopcSpaceRecordsSyncApplied,
  XopcSpaceRecordsSyncResponse,
  XopcSpaceReleaseSummary,
  XopcSpacesLayout,
  XopcSpaceSummary,
  XopcSpaceVisibilitySchedule,
  XopcStoreAppItem,
} from '../common/spacesModels';
import {
  XopcSpaceBlueprintImportResponse,
  XopcSpaceRemoteBlueprintPreview,
  XopcSpaceShareAccessPolicy,
  XopcSpaceShareBinding,
  XopcSpaceShareCollaborator,
  XopcSpaceShareCollaboratorRole,
  XopcSpaceShareCollectionInfo,
  XopcSpaceShareInviteResponse,
  XopcSpaceShareMeta,
  XopcSpaceShareMode,
  XopcSpaceSharePolicyPatch,
  XopcSpaceSharePublishRequest,
  XopcSpaceShareStatus,
  XopcSpaceShareSyncResponse,
} from '../common/spaceShareModels';

export interface XopcSpaceUiGrant {
  granted: boolean;
  extensionId: string;
  manifestDigest?: string;
  grantRevision?: string;
  permissions: string[];
}

interface RawUiGrantResponse {
  grant?: RawUiGrantBody;
}

interface RawUiGrantBody {
  granted?: boolean;
  extensionId?: string;
  manifestDigest?: string;
  grantRevision?: string;
  permissions?: string[];
}

export interface XopcSpacesLayoutPatch {
  desktopPins?: string[];
  mobilePins?: XopcSpaceMobilePinEntry[];
  replacedMobileTabs?: XopcReplaceableMobileTab[];
  mobileTabOrder?: string[];
  dynamicSlotIndex?: number | null;
}

interface RawAppRelease {
  id?: string;
  version?: number;
}

interface RawSpaceItem {
  id?: string;
  extensionId?: string;
  name?: string;
  description?: string;
  status?: string;
  activeReleaseId?: string;
  activeVersion?: number;
  activeRelease?: RawAppRelease;
  conversationId?: string;
  updatedAt?: string | number;
  sourceKind?: string;
  storePackageName?: string;
  storeVersion?: string;
  customized?: boolean;
  icon?: string;
  iconUrl?: string;
  accentPreset?: string;
  seedRecordCount?: number;
  suggestedRefinements?: string[];
}

interface RawReleaseItem {
  id?: string;
  version?: number;
  healthStatus?: string;
  createdAt?: number;
  isActive?: boolean;
}

interface RawSpaceDetailWithReleases {
  id?: string;
  extensionId?: string;
  name?: string;
  permissions?: string[];
  releases?: RawReleaseItem[];
}

interface RawSpaceDetailWithReleasesResponse {
  app?: RawSpaceDetailWithReleases;
}

interface RawClearSeedResponse {
  appId?: string;
  extensionId?: string;
  clearedCount?: number;
}

interface RollbackPayload {
  releaseId?: string;
}

interface RawStoreAppItem {
  name?: string;
  displayName?: string;
  description?: string;
  category?: string;
  categories?: string[];
  iconUrl?: string;
  latestVersion?: string;
  verified?: boolean;
  riskTier?: string;
  recommendedMobilePin?: boolean;
  installedAppId?: string;
  installedVersion?: string;
  updateAvailable?: boolean;
}

interface RawStoreCatalogResponse {
  items?: RawStoreAppItem[];
}

interface StoreAppInstallPayload {
  packageName: string;
  remix?: boolean;
}

interface RawListSpacesResponse {
  apps?: RawSpaceItem[];
}

interface RawCreateSpaceResponse {
  app?: RawSpaceItem;
}

interface RawLayoutResponse {
  layout?: RawLayoutBody;
  desktopPins?: string[];
  mobilePins?: XopcSpaceMobilePinEntry[];
  replacedMobileTabs?: string[];
  mobileTabOrder?: string[];
  dynamicSlotIndex?: number | null;
  schedules?: Record<string, XopcSpaceVisibilitySchedule[]>;
  updatedAt?: string;
}

interface RawLayoutBody {
  desktopPins?: string[];
  mobilePins?: XopcSpaceMobilePinEntry[];
  replacedMobileTabs?: string[];
  mobileTabOrder?: string[];
  dynamicSlotIndex?: number | null;
  schedules?: Record<string, XopcSpaceVisibilitySchedule[]>;
  updatedAt?: string;
}

interface RawRecordItem {
  extensionId?: string;
  collection?: string;
  recordId?: string;
  data?: Object;
  dataJson?: string;
  version?: number;
  updatedAtMs?: number;
  updatedBy?: string;
  deletedAtMs?: number;
}

interface RawRecordsListResponse {
  collection?: string;
  records?: RawRecordItem[];
  cursorMs?: number;
}

interface RawSyncAppliedItem {
  clientMutationId?: string;
  record?: RawRecordItem;
  deduplicated?: boolean;
}

interface RawSyncConflictItem {
  clientMutationId?: string;
  collection?: string;
  recordId?: string;
  serverRecord?: RawRecordItem;
  clientData?: Object;
  clientDataJson?: string;
  clientOp?: string;
}

interface RawSyncResponse {
  applied?: RawSyncAppliedItem[];
  conflicts?: RawSyncConflictItem[];
  cursorMs?: number;
}

interface RawSpaceShareMeta {
  subdomainSlug?: string;
  spaceMode?: string;
  accessPolicy?: string;
  allowGuestSandboxPlay?: boolean;
  allowRemix?: boolean;
  allowedCollections?: string[];
  lastCollabCursorMs?: number;
  lastSyncedAtMs?: number;
}

interface RawSpaceShareBinding {
  id?: string;
  shareUrl?: string;
  expiresAt?: string;
  maxViews?: number | null;
  viewCount?: number;
  snapshotRevision?: number;
  title?: string;
  description?: string | null;
  revoked?: boolean;
  spaceMeta?: RawSpaceShareMeta;
}

interface RawSpaceShareCollectionInfo {
  name?: string;
  title?: string;
}

interface RawSpaceShareCollaborator {
  email?: string;
  role?: string;
  createdAt?: string;
}

interface RawSpaceShareStatusResponse {
  active?: boolean;
  hostedShareConnected?: boolean;
  binding?: RawSpaceShareBinding | null;
  collections?: RawSpaceShareCollectionInfo[];
  collaborators?: RawSpaceShareCollaborator[];
}

interface RawSpaceShareBindingEnvelope {
  binding?: RawSpaceShareBinding;
}

interface RawSpaceShareRevokeResponse {
  revoked?: boolean;
}

interface RawSpaceShareInvitePayload {
  email: string;
  role: XopcSpaceShareCollaboratorRole;
}

interface RawSpaceShareInviteResponse {
  collaborator?: RawSpaceShareCollaborator;
  inviteCode?: string;
  inviteUrl?: string | null;
}

interface RawSpaceShareSyncPayload {
  reviewMode: string;
  pushOwnerRecords: boolean;
}

interface RawSpaceShareSyncResponse {
  pulled?: number;
  imported?: number;
  skipped?: number;
  pendingInboxCount?: number;
  cursorMs?: number;
}

interface RawBlueprintFetchPayload {
  url: string;
}

interface RawBlueprintObject {
  name?: string;
  description?: string;
  slug?: string;
  icon?: string;
  uiFiles?: Object[];
  collections?: Object[];
}

interface RawBlueprintFetchResponse {
  blueprint?: RawBlueprintObject;
}

interface RawBlueprintImportResponse {
  appId?: string;
  extensionId?: string;
  name?: string;
  seededSampleCount?: number;
  openRoute?: string;
}

function parseShareMode(raw?: string): XopcSpaceShareMode {
  return raw === 'collaborative' ? 'collaborative' : 'snapshot';
}

function parseShareAccessPolicy(raw?: string): XopcSpaceShareAccessPolicy {
  if (raw === 'link_edit' || raw === 'invite_only') return raw;
  return 'public_ro';
}

function parseShareRole(raw?: string): XopcSpaceShareCollaboratorRole {
  return raw === 'viewer' ? 'viewer' : 'editor';
}

function parseShareBinding(raw: RawSpaceShareBinding): XopcSpaceShareBinding {
  const m = raw.spaceMeta;
  const meta: XopcSpaceShareMeta | undefined = m
    ? {
      subdomainSlug: m.subdomainSlug,
      spaceMode: parseShareMode(m.spaceMode),
      accessPolicy: parseShareAccessPolicy(m.accessPolicy),
      allowGuestSandboxPlay: m.allowGuestSandboxPlay !== false,
      allowRemix: m.allowRemix !== false,
      allowedCollections: Array.isArray(m.allowedCollections) ? m.allowedCollections.slice() : [],
      lastCollabCursorMs: typeof m.lastCollabCursorMs === 'number' ? m.lastCollabCursorMs : undefined,
      lastSyncedAtMs: typeof m.lastSyncedAtMs === 'number' ? m.lastSyncedAtMs : undefined,
    }
    : undefined;
  return {
    id: raw.id ?? '',
    shareUrl: raw.shareUrl ?? '',
    expiresAt: raw.expiresAt ?? '',
    maxViews: typeof raw.maxViews === 'number' ? raw.maxViews : undefined,
    viewCount: typeof raw.viewCount === 'number' ? raw.viewCount : 0,
    snapshotRevision: typeof raw.snapshotRevision === 'number' ? raw.snapshotRevision : 1,
    title: raw.title ?? '',
    description: typeof raw.description === 'string' && raw.description.length > 0 ? raw.description : undefined,
    revoked: raw.revoked === true,
    spaceMeta: meta,
  };
}

function parseShareCollaborator(raw: RawSpaceShareCollaborator): XopcSpaceShareCollaborator {
  return {
    email: raw.email ?? '',
    role: parseShareRole(raw.role),
    createdAt: raw.createdAt ?? '',
  };
}

function parseSpaceSummary(raw: RawSpaceItem): XopcSpaceSummary {
  const id = raw.id ?? '';
  const extensionId = raw.extensionId ?? id;
  return {
    id,
    extensionId,
    name: raw.name ?? extensionId,
    description: raw.description ?? '',
    status: raw.status ?? 'draft',
    activeReleaseId: raw.activeReleaseId ?? raw.activeRelease?.id,
    activeReleaseVersion: raw.activeRelease?.version ?? raw.activeVersion,
    conversationId: raw.conversationId,
    updatedAt: raw.updatedAt !== undefined ? String(raw.updatedAt) : '',
    sourceKind: raw.sourceKind,
    storePackageName: raw.storePackageName,
    storeVersion: raw.storeVersion,
    customized: raw.customized,
    icon: raw.icon,
    iconUrl: raw.iconUrl,
    accentPreset: raw.accentPreset,
    seedRecordCount: typeof raw.seedRecordCount === 'number' ? raw.seedRecordCount : undefined,
    suggestedRefinements: Array.isArray(raw.suggestedRefinements) ? raw.suggestedRefinements.slice() : undefined,
  };
}

function parseStoreAppItem(raw: RawStoreAppItem): XopcStoreAppItem {
  const name = raw.name ?? '';
  return {
    name,
    displayName: raw.displayName ?? name,
    description: raw.description ?? '',
    category: raw.category,
    categories: raw.categories,
    iconUrl: raw.iconUrl,
    latestVersion: raw.latestVersion ?? '1.0.0',
    verified: raw.verified === true,
    riskTier: raw.riskTier ?? 'local-only',
    recommendedMobilePin: raw.recommendedMobilePin === true,
    installedAppId: raw.installedAppId,
    installedVersion: raw.installedVersion,
    updateAvailable: raw.updateAvailable === true,
  };
}

function parseLayout(raw: RawLayoutResponse): XopcSpacesLayout {
  const body: RawLayoutBody = raw.layout ?? raw;
  const replaced: XopcReplaceableMobileTab[] = [];
  if (Array.isArray(body.replacedMobileTabs)) {
    for (const item of body.replacedMobileTabs) {
      if (isReplaceableMobileTab(item)) {
        replaced.push(item as XopcReplaceableMobileTab);
      }
    }
  }
  const mobilePins: XopcSpaceMobilePinEntry[] = Array.isArray(body.mobilePins)
    ? body.mobilePins.map((entry: XopcSpaceMobilePinEntry): XopcSpaceMobilePinEntry => ({
      slot: entry.slot,
      extensionId: entry.extensionId,
      mode: entry.mode || 'fixed',
    }))
    : [];
  const mobileTabOrder: string[] = Array.isArray(body.mobileTabOrder)
    ? body.mobileTabOrder.filter((item: string): boolean => typeof item === 'string' && item.length > 0 && item !== 'ada')
    : [];
  return {
    desktopPins: Array.isArray(body.desktopPins) ? body.desktopPins.slice() : [],
    mobilePins,
    replacedMobileTabs: replaced,
    mobileTabOrder,
    dynamicSlotIndex: typeof body.dynamicSlotIndex === 'number' ? body.dynamicSlotIndex : undefined,
    schedules: body.schedules ?? {},
    updatedAt: body.updatedAt,
  };
}

interface SyncMutationPayload {
  clientMutationId: string;
  op: string;
  collection: string;
  recordId: string;
  data?: Object;
  expectedVersion?: number;
}

interface SyncRequestPayload {
  mutations: SyncMutationPayload[];
}

interface CreateSpacePayload {
  name?: string;
  idea: string;
  description?: string;
}

interface MobileRefinePayload {
  instruction: string;
}

interface EmptyJsonObject {}

function parseRecord(raw: RawRecordItem): XopcSpaceRecordDTO {
  const emptyObj: EmptyJsonObject = {};
  const dataJson = typeof raw.dataJson === 'string'
    ? raw.dataJson
    : JSON.stringify(raw.data ?? emptyObj);
  return {
    extensionId: raw.extensionId ?? '',
    collection: raw.collection ?? '',
    recordId: raw.recordId ?? '',
    dataJson,
    version: typeof raw.version === 'number' ? raw.version : 1,
    updatedAtMs: typeof raw.updatedAtMs === 'number' ? raw.updatedAtMs : Date.now(),
    updatedBy: raw.updatedBy ?? 'user',
    deletedAtMs: typeof raw.deletedAtMs === 'number' ? raw.deletedAtMs : undefined,
  };
}

export class XopcSpacesRepository {
  async listSpaces(): Promise<XopcSpaceSummary[]> {
    const raw = JSON.parse(await gatewaySession.request('/api/local-apps')) as RawListSpacesResponse;
    if (!Array.isArray(raw.apps)) return [];
    return raw.apps.map(parseSpaceSummary);
  }

  async createSpace(name: string, idea: string, description?: string): Promise<XopcSpaceSummary> {
    const payload: CreateSpacePayload = { idea };
    if (name.trim().length > 0) {
      payload.name = name.trim();
    }
    if (description && description.trim().length > 0) {
      payload.description = description.trim();
    }
    const raw = JSON.parse(
      await gatewaySession.request('/api/local-apps', 'POST', JSON.stringify(payload)),
    ) as RawCreateSpaceResponse;
    if (!raw.app) throw new Error('INVALID_SPACE_CREATE_RESPONSE');
    return parseSpaceSummary(raw.app);
  }

  async listStoreApps(): Promise<XopcStoreAppItem[]> {
    const raw = JSON.parse(await gatewaySession.request('/api/local-apps/store?pageSize=100')) as RawStoreCatalogResponse;
    if (!Array.isArray(raw.items)) return [];
    return raw.items.filter((item: RawStoreAppItem): boolean => Boolean(item.name)).map(parseStoreAppItem);
  }

  async installStoreApp(packageName: string, remix?: boolean): Promise<XopcSpaceSummary> {
    const payload: StoreAppInstallPayload = { packageName };
    if (remix) payload.remix = true;
    const raw = JSON.parse(
      await gatewaySession.request('/api/local-apps/store/install', 'POST', JSON.stringify(payload)),
    ) as RawCreateSpaceResponse;
    if (!raw.app) throw new Error('INVALID_STORE_APP_INSTALL_RESPONSE');
    return parseSpaceSummary(raw.app);
  }

  async upgradeStoreApp(appId: string): Promise<XopcSpaceSummary> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/upgrade';
    const raw = JSON.parse(
      await gatewaySession.request(path, 'POST', '{}'),
    ) as RawCreateSpaceResponse;
    if (!raw.app) throw new Error('INVALID_STORE_APP_UPGRADE_RESPONSE');
    return parseSpaceSummary(raw.app);
  }

  async removeStoreApp(appId: string, deleteRecords: boolean = false): Promise<void> {
    const suffix = deleteRecords ? '?deleteRecords=1' : '';
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/store' + suffix;
    await gatewaySession.request(path, 'DELETE');
  }

  async fetchLayout(): Promise<XopcSpacesLayout> {
    const raw = JSON.parse(await gatewaySession.request('/api/spaces/layout')) as RawLayoutResponse;
    if (!raw) return createEmptySpacesLayout();
    return parseLayout(raw);
  }

  async patchLayout(patch: XopcSpacesLayoutPatch): Promise<XopcSpacesLayout> {
    try {
      const raw = JSON.parse(
        await gatewaySession.request('/api/spaces/layout', 'PATCH', JSON.stringify(patch)),
      ) as RawLayoutResponse;
      return parseLayout(raw);
    } catch (err) {
      if (patch.mobileTabOrder !== undefined) {
        const fallbackPatch: XopcSpacesLayoutPatch = {
          desktopPins: patch.desktopPins,
          mobilePins: patch.mobilePins,
          replacedMobileTabs: patch.replacedMobileTabs,
          dynamicSlotIndex: patch.dynamicSlotIndex,
        };
        const raw = JSON.parse(
          await gatewaySession.request('/api/spaces/layout', 'PATCH', JSON.stringify(fallbackPatch)),
        ) as RawLayoutResponse;
        const parsed = parseLayout(raw);
        parsed.mobileTabOrder = patch.mobileTabOrder.slice();
        return parsed;
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  async fetchBundle(appId: string, releaseId: string): Promise<XopcSpaceBundleManifest> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/bundle/' + encodeURIComponent(releaseId);
    const raw = JSON.parse(await gatewaySession.request(path)) as XopcSpaceBundleManifest;
    const files: XopcSpaceBundleFile[] = Array.isArray(raw.files) ? raw.files : [];
    return {
      appId: raw.appId ?? appId,
      extensionId: raw.extensionId ?? appId,
      releaseId: raw.releaseId ?? releaseId,
      version: typeof raw.version === 'number' ? raw.version : 1,
      sourceHash: raw.sourceHash ?? '',
      entrypoint: raw.entrypoint ?? 'ui/index.html',
      permissions: Array.isArray(raw.permissions) ? raw.permissions : [],
      etag: raw.etag ?? '',
      files,
    };
  }

  parseRecordsListJson(rawJson: string, collection: string): XopcSpaceRecordsListDTO {
    const raw = JSON.parse(rawJson) as RawRecordsListResponse;
    return {
      collection: raw.collection ?? collection,
      records: Array.isArray(raw.records) ? raw.records.map(parseRecord) : [],
      cursorMs: typeof raw.cursorMs === 'number' ? raw.cursorMs : Date.now(),
    };
  }

  async listRecords(
    appId: string,
    collection: string,
    limit: number = 100,
    reviewState?: string,
    offset?: number,
  ): Promise<XopcSpaceRecordsListDTO> {
    const rawJson = await this.listRecordsRaw(appId, collection, reviewState, limit, offset);
    return this.parseRecordsListJson(rawJson, collection);
  }

  async listRecordsRaw(
    appId: string,
    collection: string,
    reviewState?: string,
    limit?: number,
    offset?: number,
  ): Promise<string> {
    const query: string[] = [];
    if (reviewState && reviewState.length > 0) {
      query.push('reviewState=' + encodeURIComponent(reviewState));
    }
    if (limit !== undefined) {
      query.push('limit=' + Math.floor(limit).toString());
    }
    if (offset !== undefined) {
      query.push('offset=' + Math.floor(offset).toString());
    }
    const suffix = query.length > 0 ? '?' + query.join('&') : '';
    const path = '/api/local-apps/' + encodeURIComponent(appId)
      + '/records/' + encodeURIComponent(collection) + suffix;
    return await gatewaySession.request(path);
  }

  async reviewRecordRaw(
    appId: string,
    collection: string,
    recordId: string,
    bodyJson: string,
  ): Promise<string> {
    const path = '/api/local-apps/' + encodeURIComponent(appId)
      + '/records/' + encodeURIComponent(collection)
      + '/' + encodeURIComponent(recordId) + '/review';
    return await gatewaySession.request(path, 'POST', bodyJson);
  }

  async fetchMemorySlicesRaw(appId: string, slices: string[]): Promise<string> {
    const suffix = slices.length > 0 ? '?slices=' + encodeURIComponent(slices.join(',')) : '';
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/memory-slices' + suffix;
    return await gatewaySession.request(path);
  }

  async businessHandoffRaw(
    extensionId: string,
    manifestDigest: string,
    grantRevision: string,
    bodyJson: string,
  ): Promise<string> {
    const path = '/api/local-apps/' + encodeURIComponent(extensionId) + '/business-handoff';
    const headers: Record<string, string> = {
      'X-Xopc-Extension-Manifest': manifestDigest,
      'X-Xopc-Extension-Grant': grantRevision,
    };
    return await gatewaySession.request(path, 'POST', bodyJson, '', headers);
  }

  async syncRecords(appId: string, mutations: XopcSpaceRecordMutationItem[]): Promise<XopcSpaceRecordsSyncResponse> {
    const emptyObj: EmptyJsonObject = {};
    const serialized: SyncMutationPayload[] = mutations.map((item: XopcSpaceRecordMutationItem): SyncMutationPayload => {
      const entry: SyncMutationPayload = {
        clientMutationId: item.clientMutationId,
        op: item.op,
        collection: item.collection,
        recordId: item.recordId,
      };
      if (item.dataJson !== undefined) {
        try {
          entry.data = JSON.parse(item.dataJson) as Object;
        } catch (_err) {
          entry.data = emptyObj;
        }
      }
      if (item.expectedVersion !== undefined) {
        entry.expectedVersion = item.expectedVersion;
      }
      return entry;
    });
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/records/sync';
    const requestPayload: SyncRequestPayload = { mutations: serialized };
    const raw = JSON.parse(
      await gatewaySession.request(path, 'POST', JSON.stringify(requestPayload)),
    ) as RawSyncResponse;
    const applied: XopcSpaceRecordsSyncApplied[] = Array.isArray(raw.applied)
      ? raw.applied
        .filter((item: RawSyncAppliedItem): boolean => !!item.clientMutationId && !!item.record)
        .map((item: RawSyncAppliedItem): XopcSpaceRecordsSyncApplied => ({
          clientMutationId: item.clientMutationId!,
          record: parseRecord(item.record!),
          deduplicated: !!item.deduplicated,
        }))
      : [];
    const conflicts: XopcSpaceRecordConflictItem[] = Array.isArray(raw.conflicts)
      ? raw.conflicts
        .filter((item: RawSyncConflictItem): boolean => !!item.clientMutationId && !!item.serverRecord)
        .map((item: RawSyncConflictItem): XopcSpaceRecordConflictItem => ({
          clientMutationId: item.clientMutationId!,
          collection: item.collection ?? item.serverRecord?.collection ?? '',
          recordId: item.recordId ?? item.serverRecord?.recordId ?? '',
          serverRecord: parseRecord(item.serverRecord!),
          clientDataJson: typeof item.clientDataJson === 'string'
            ? item.clientDataJson
            : (item.clientData !== undefined ? JSON.stringify(item.clientData) : undefined),
          clientOp: item.clientOp ?? 'upsert',
        }))
      : [];
    return {
      applied,
      conflicts,
      cursorMs: typeof raw.cursorMs === 'number' ? raw.cursorMs : Date.now(),
    };
  }

  async submitMobileRefine(appId: string, instruction: string): Promise<XopcSpaceMobileRefineResponse> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/mobile-refine';
    const body: MobileRefinePayload = { instruction };
    const raw = JSON.parse(
      await gatewaySession.request(path, 'POST', JSON.stringify(body)),
    ) as XopcSpaceMobileRefineResponse;
    return {
      appId: raw.appId ?? appId,
      conversationId: raw.conversationId ?? '',
      runId: raw.runId,
      accepted: raw.accepted !== false,
    };
  }

  async fetchSpaceDetailWithReleases(appId: string): Promise<XopcSpaceDetailWithReleases> {
    const path = '/api/local-apps/' + encodeURIComponent(appId);
    const raw = JSON.parse(await gatewaySession.request(path)) as RawSpaceDetailWithReleasesResponse;
    const app = raw.app;
    if (!app) throw new Error('INVALID_SPACE_DETAIL_RESPONSE');
    const releases: XopcSpaceReleaseSummary[] = Array.isArray(app.releases)
      ? app.releases.map((rel: RawReleaseItem, index: number): XopcSpaceReleaseSummary => ({
        id: rel.id ?? '',
        version: typeof rel.version === 'number' ? rel.version : index + 1,
        healthStatus: rel.healthStatus ?? 'healthy',
        createdAt: typeof rel.createdAt === 'number' ? rel.createdAt : 0,
        isActive: rel.isActive === true,
      })).filter((rel: XopcSpaceReleaseSummary): boolean => rel.id.length > 0)
      : [];
    return {
      id: app.id ?? appId,
      extensionId: app.extensionId ?? app.id ?? appId,
      name: app.name ?? '',
      permissions: Array.isArray(app.permissions) ? app.permissions.slice() : [],
      releases,
    };
  }

  async updateSpaceQuickSettings(appId: string, patch: XopcSpaceQuickSettingsPatch): Promise<XopcSpaceSummary> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/quick-settings';
    const raw = JSON.parse(
      await gatewaySession.request(path, 'PATCH', JSON.stringify(patch)),
    ) as RawCreateSpaceResponse;
    if (!raw.app) throw new Error('INVALID_QUICK_SETTINGS_RESPONSE');
    return parseSpaceSummary(raw.app);
  }

  async clearSpaceSeedRecords(appId: string): Promise<XopcSpaceClearSeedResponse> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/records/seed';
    const raw = JSON.parse(await gatewaySession.request(path, 'DELETE')) as RawClearSeedResponse;
    return {
      appId: raw.appId ?? appId,
      extensionId: raw.extensionId ?? '',
      clearedCount: typeof raw.clearedCount === 'number' ? raw.clearedCount : 0,
    };
  }

  async rollbackSpace(appId: string, releaseId?: string): Promise<XopcSpaceSummary> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/rollback';
    const payload: RollbackPayload = releaseId ? { releaseId } : {};
    const raw = JSON.parse(
      await gatewaySession.request(path, 'POST', JSON.stringify(payload)),
    ) as RawCreateSpaceResponse;
    if (!raw.app) throw new Error('INVALID_ROLLBACK_RESPONSE');
    return parseSpaceSummary(raw.app);
  }

  async fetchUiGrant(extensionId: string): Promise<XopcSpaceUiGrant> {
    const path = '/api/extensions/' + encodeURIComponent(extensionId) + '/ui-grant';
    const raw = JSON.parse(await gatewaySession.request(path)) as RawUiGrantResponse;
    const grant = raw.grant;
    return {
      granted: grant?.granted === true,
      extensionId: grant?.extensionId ?? extensionId,
      manifestDigest: grant?.manifestDigest,
      grantRevision: grant?.grantRevision,
      permissions: Array.isArray(grant?.permissions) ? grant!.permissions.slice() : [],
    };
  }

  async listCapabilitiesRaw(extensionId: string, manifestDigest: string, grantRevision: string): Promise<string> {
    const path = '/api/local-app-capabilities/' + encodeURIComponent(extensionId)
      + '?manifestDigest=' + encodeURIComponent(manifestDigest)
      + '&grantRevision=' + encodeURIComponent(grantRevision);
    return await gatewaySession.request(path);
  }

  async invokeCapabilityRaw(
    extensionId: string,
    capabilityId: string,
    manifestDigest: string,
    grantRevision: string,
    callJson: string,
  ): Promise<string> {
    const path = '/api/local-app-capabilities/' + encodeURIComponent(extensionId)
      + '/' + encodeURIComponent(capabilityId) + '/invocations';
    const body = '{"manifestDigest":' + JSON.stringify(manifestDigest)
      + ',"grantRevision":' + JSON.stringify(grantRevision)
      + ',"call":' + callJson + '}';
    return await gatewaySession.request(path, 'POST', body);
  }

  async fetchSpaceShareStatus(appId: string): Promise<XopcSpaceShareStatus> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/share';
    const raw = JSON.parse(await gatewaySession.request(path)) as RawSpaceShareStatusResponse;
    const collections: XopcSpaceShareCollectionInfo[] = Array.isArray(raw.collections)
      ? raw.collections
        .filter((item: RawSpaceShareCollectionInfo): boolean => typeof item.name === 'string' && item.name.length > 0)
        .map((item: RawSpaceShareCollectionInfo): XopcSpaceShareCollectionInfo => ({
          name: item.name ?? '',
          title: item.title,
        }))
      : [];
    const collaborators: XopcSpaceShareCollaborator[] = Array.isArray(raw.collaborators)
      ? raw.collaborators
        .filter((item: RawSpaceShareCollaborator): boolean => typeof item.email === 'string' && item.email.length > 0)
        .map((item: RawSpaceShareCollaborator): XopcSpaceShareCollaborator => parseShareCollaborator(item))
      : [];
    return {
      active: raw.active === true,
      hostedShareConnected: typeof raw.hostedShareConnected === 'boolean' ? raw.hostedShareConnected : undefined,
      binding: raw.binding ? parseShareBinding(raw.binding) : undefined,
      collections,
      collaborators,
    };
  }

  async publishSpaceShare(appId: string, input: XopcSpaceSharePublishRequest): Promise<XopcSpaceShareBinding> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/share/publish';
    const raw = JSON.parse(
      await gatewaySession.request(path, 'POST', JSON.stringify(input)),
    ) as RawSpaceShareBindingEnvelope;
    if (!raw.binding) throw new Error('INVALID_SHARE_PUBLISH_RESPONSE');
    return parseShareBinding(raw.binding);
  }

  async updateSpaceSharePolicy(appId: string, patch: XopcSpaceSharePolicyPatch): Promise<XopcSpaceShareBinding> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/share/policy';
    const raw = JSON.parse(
      await gatewaySession.request(path, 'PATCH', JSON.stringify(patch)),
    ) as RawSpaceShareBindingEnvelope;
    if (!raw.binding) throw new Error('INVALID_SHARE_POLICY_RESPONSE');
    return parseShareBinding(raw.binding);
  }

  async revokeSpaceShare(appId: string): Promise<boolean> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/share';
    const raw = JSON.parse(await gatewaySession.request(path, 'DELETE')) as RawSpaceShareRevokeResponse;
    return raw.revoked !== false;
  }

  async inviteSpaceShareCollaborator(
    appId: string,
    email: string,
    role: XopcSpaceShareCollaboratorRole,
  ): Promise<XopcSpaceShareInviteResponse> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/share/collaborators';
    const payload: RawSpaceShareInvitePayload = { email, role };
    const raw = JSON.parse(
      await gatewaySession.request(path, 'POST', JSON.stringify(payload)),
    ) as RawSpaceShareInviteResponse;
    return {
      collaborator: raw.collaborator
        ? parseShareCollaborator(raw.collaborator)
        : { email, role, createdAt: '' },
      inviteCode: raw.inviteCode ?? '',
      inviteUrl: typeof raw.inviteUrl === 'string' && raw.inviteUrl.length > 0 ? raw.inviteUrl : undefined,
    };
  }

  async revokeSpaceShareCollaborator(appId: string, email: string): Promise<void> {
    const path = '/api/local-apps/' + encodeURIComponent(appId)
      + '/share/collaborators/' + encodeURIComponent(email);
    await gatewaySession.request(path, 'DELETE');
  }

  async syncSpaceShareCollabRecords(
    appId: string,
    reviewMode: string = 'inbox',
    pushOwnerRecords: boolean = false,
  ): Promise<XopcSpaceShareSyncResponse> {
    const path = '/api/local-apps/' + encodeURIComponent(appId) + '/share/sync';
    const payload: RawSpaceShareSyncPayload = { reviewMode, pushOwnerRecords };
    const raw = JSON.parse(
      await gatewaySession.request(path, 'POST', JSON.stringify(payload)),
    ) as RawSpaceShareSyncResponse;
    return {
      pulled: typeof raw.pulled === 'number' ? raw.pulled : 0,
      imported: typeof raw.imported === 'number' ? raw.imported : 0,
      skipped: typeof raw.skipped === 'number' ? raw.skipped : 0,
      pendingInboxCount: typeof raw.pendingInboxCount === 'number' ? raw.pendingInboxCount : 0,
      cursorMs: typeof raw.cursorMs === 'number' ? raw.cursorMs : 0,
    };
  }

  async fetchRemoteSpaceBlueprint(url: string): Promise<XopcSpaceRemoteBlueprintPreview> {
    const payload: RawBlueprintFetchPayload = { url };
    const rawText = await gatewaySession.request('/api/local-apps/blueprint/fetch-remote', 'POST', JSON.stringify(payload));
    const parsed = JSON.parse(rawText) as RawBlueprintFetchResponse;
    const bp = parsed.blueprint;
    if (!bp) throw new Error('INVALID_REMOTE_BLUEPRINT_RESPONSE');
    const name = (bp.name ?? 'Space').trim() || 'Space';
    return {
      name,
      description: (bp.description ?? '').trim(),
      slug: bp.slug ?? '',
      icon: bp.icon && bp.icon.trim().length > 0 ? bp.icon.trim() : undefined,
      uiFileCount: Array.isArray(bp.uiFiles) ? bp.uiFiles.length : 0,
      collectionCount: Array.isArray(bp.collections) ? bp.collections.length : 0,
      rawBlueprintJson: JSON.stringify(bp),
    };
  }

  async importSpaceBlueprint(
    rawBlueprintJson: string,
    name: string,
    seedSampleRecords: boolean,
  ): Promise<XopcSpaceBlueprintImportResponse> {
    const trimmedName = name.trim();
    const body = '{"blueprint":' + rawBlueprintJson
      + (trimmedName.length > 0 ? ',"name":' + JSON.stringify(trimmedName) : '')
      + ',"seedSampleRecords":' + (seedSampleRecords ? 'true' : 'false')
      + ',"autoPinDesktop":false}';
    const raw = JSON.parse(
      await gatewaySession.request('/api/local-apps/blueprint/import', 'POST', body),
    ) as RawBlueprintImportResponse;
    return {
      appId: raw.appId ?? '',
      extensionId: raw.extensionId ?? '',
      name: raw.name ?? (trimmedName || 'Space'),
      seededSampleCount: typeof raw.seededSampleCount === 'number' ? raw.seededSampleCount : 0,
      openRoute: raw.openRoute ?? '',
    };
  }
}

export const spacesRepository: XopcSpacesRepository = new XopcSpacesRepository();
