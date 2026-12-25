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

  async listRecords(appId: string, collection: string, limit: number = 100): Promise<XopcSpaceRecordsListDTO> {
    const path = '/api/local-apps/' + encodeURIComponent(appId)
      + '/records/' + encodeURIComponent(collection) + '?limit=' + limit.toString();
    const raw = JSON.parse(await gatewaySession.request(path)) as RawRecordsListResponse;
    return {
      collection: raw.collection ?? collection,
      records: Array.isArray(raw.records) ? raw.records.map(parseRecord) : [],
      cursorMs: typeof raw.cursorMs === 'number' ? raw.cursorMs : Date.now(),
    };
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
}

export const spacesRepository: XopcSpacesRepository = new XopcSpacesRepository();
