import { common } from '@kit.AbilityKit';
import { systemShare } from '@kit.ShareKit';
import { uniformTypeDescriptor as utd } from '@kit.ArkData';
import { vibrator } from '@kit.SensorServiceKit';
import {
  spaceBusinessArrivalStore,
  validateExtensionNavigationPath,
} from '../common/spaceBridgeHelpers';
import {
  XopcSpaceApprovalKind,
  XopcSpacePendingApproval,
  XopcSpaceRecordDTO,
  XopcSpaceSummary,
} from '../common/spacesModels';
import { XopcSpaceUiGrant, XopcSpacesRepository, spacesRepository } from '../repository/spacesRepository';
import { pickChatPhoto } from './chatPhotoPicker';
import {
  readCachedSpaceGrantSync,
  writeCachedSpaceGrant,
  XopcPersistentSpaceRecordsStore,
} from './spaceBundleCache';

interface SpaceBridgeRpcRequest {
  source?: string;
  type?: string;
  event?: string;
  requestId?: string;
  id?: string;
  method?: string;
  params?: Record<string, Object>;
}

interface BridgeErrorDetail {
  code: number;
  message: string;
}

interface BridgeErrorEnvelope {
  source: string;
  type: string;
  requestId: string;
  id: string;
  ok: boolean;
  error: BridgeErrorDetail;
}

interface BridgeSafeArea {
  top: number;
  bottom: number;
}

interface BridgeThemeInfo {
  mode: string;
  tokens: Record<string, string>;
}

interface BridgeEnvironmentInfo {
  platform: string;
  surface: string;
  safeArea: BridgeSafeArea;
  tabBarInset: number;
  connectivity: string;
}

interface BridgeInitEnvelope {
  source: string;
  type: string;
  extensionId: string;
  permissions: string[];
  locale: string;
  theme: BridgeThemeInfo;
  environment: BridgeEnvironmentInfo;
}

interface BridgeEventEnvelope {
  source: string;
  type: string;
  event: string;
  data: Object;
}

interface PermissionsChangedEventData {
  permissions: string[];
}

interface EmptyPayload {}

interface SerializedSpaceRecord {
  extensionId: string;
  collection: string;
  recordId: string;
  data: Object;
  version: number;
  updatedAtMs: number;
  updatedBy: string;
  deletedAtMs?: number;
}

interface ConnectivityStateResult {
  state: string;
  pendingMutations: number;
}

interface RecordsListResult {
  collection: string;
  records: SerializedSpaceRecord[];
  cursorMs: number;
  offline: boolean;
  hasMore?: boolean;
  nextOffset?: number;
}

interface RawRecordsPageEnvelope {
  collection?: string;
  records?: Object[];
  cursorMs?: number;
  hasMore?: boolean;
  nextOffset?: number;
}

interface RecordUpsertResult {
  record: SerializedSpaceRecord;
  deduplicated: boolean;
  queuedOffline: boolean;
}

interface RecordDeleteResult {
  record: SerializedSpaceRecord | null;
  deduplicated: boolean;
  queuedOffline: boolean;
}

interface PickedImageResult {
  name: string;
  mimeType: string;
  size: number;
  encoding: string;
  content: string;
}

interface ApprovalResult {
  approved: boolean;
}

interface CapabilityDescriptorSummary {
  id?: string;
}

interface CapabilityListEnvelope {
  capabilities?: Object[];
}

interface BusinessArrivalResult {
  recordId: string;
}

interface BusinessHandoffPreview {
  label?: string;
  summary?: string;
  existing?: boolean;
  confirmation?: string;
}

interface BusinessHandoffComplete {
  extensionId?: string;
  recordId?: string;
}

interface BusinessHandoffCancelledResult {
  cancelled: boolean;
}

interface BusinessHandoffOpenedResult {
  opened: boolean;
}

interface RecordReviewRequestBody {
  decision: string;
  patchData?: Object;
  expectedVersion?: number;
  clientMutationId?: string;
}

interface BusinessHandoffRequestBody {
  recordId: string;
  version: number;
  target: string;
  work?: Object;
  confirmation?: string;
}

export interface XopcSpaceNotificationPayload {
  type: string;
  title: string;
  message?: string;
}

export interface XopcSpaceBridgeCallbacks {
  dispatchToWeb: (jsonPayload: string) => void;
  onConnectivityChanged: (offline: boolean, pendingCount: number) => void;
  onRequestApproval: (approval: XopcSpacePendingApproval, respond: (approved: boolean) => void) => void;
  onShowNotification?: (notification: XopcSpaceNotificationPayload) => void;
  onOpenSpace?: (extensionId: string) => void;
  onNavigatePath?: (path: string) => void;
}

export function buildSpaceBridgeBootstrapScript(
  surface: string,
  tabBarInsetVp: number,
  isDarkMode: boolean,
): string {
  const safeSurface = JSON.stringify(surface);
  return `(function(){
    if (window.__XOPC_NATIVE_BRIDGE__) return;
    var listeners = [];
    window.__XOPC_NATIVE_BRIDGE__ = {
      platform: 'harmony',
      surface: ${safeSurface},
      tabBarInsetPx: ${Math.round(tabBarInsetVp)},
      dark: ${isDarkMode ? 'true' : 'false'},
      postMessage: function(msg) {
        try {
          var raw = typeof msg === 'string' ? msg : JSON.stringify(msg);
          if (window.XopcSpaceHostBridge && typeof window.XopcSpaceHostBridge.postMessage === 'function') {
            window.XopcSpaceHostBridge.postMessage(raw);
          }
        } catch (e) {}
      },
      onHostMessage: function(cb) {
        if (typeof cb === 'function') listeners.push(cb);
      }
    };
    window.__XOPC_DISPATCH_HOST_MESSAGE__ = function(payload) {
      var parsed = payload;
      if (typeof payload === 'string') {
        try { parsed = JSON.parse(payload); } catch (e) {}
      }
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](parsed); } catch (e) {}
      }
      try { window.dispatchEvent(new CustomEvent('xopc-native-host-message', { detail: parsed })); } catch (e) {}
      try { window.dispatchEvent(new MessageEvent('message', { data: parsed })); } catch (e) {}
    };
  })();`;
}

export class XopcSpaceJsProxy {
  private readonly onMessage: (raw: string) => void;

  constructor(onMessage: (raw: string) => void) {
    this.onMessage = onMessage;
  }

  postMessage(raw: string): void {
    this.onMessage(raw);
  }
}

export class XopcSpaceNativeBridge {
  private readonly context: common.UIAbilityContext;
  private readonly space: XopcSpaceSummary;
  private readonly accountScope: string;
  private readonly recordsHolder: XopcPersistentSpaceRecordsStore;
  private readonly repo: XopcSpacesRepository;
  private readonly surface: string;
  private readonly tabBarInsetVp: number;
  private readonly isDarkMode: boolean;
  private readonly callbacks: XopcSpaceBridgeCallbacks;
  private offline: boolean = false;
  private cachedGrant: XopcSpaceUiGrant | null = null;
  accentPreset?: string;

  readonly jsProxy: XopcSpaceJsProxy;

  constructor(
    context: common.UIAbilityContext,
    space: XopcSpaceSummary,
    accountScope: string,
    recordsHolder: XopcPersistentSpaceRecordsStore,
    surface: string,
    tabBarInsetVp: number,
    isDarkMode: boolean,
    callbacks: XopcSpaceBridgeCallbacks,
    repo: XopcSpacesRepository = spacesRepository,
  ) {
    this.context = context;
    this.space = space;
    this.accountScope = accountScope;
    this.recordsHolder = recordsHolder;
    this.surface = surface;
    this.tabBarInsetVp = tabBarInsetVp;
    this.isDarkMode = isDarkMode;
    this.callbacks = callbacks;
    this.repo = repo;
    this.accentPreset = space.accentPreset;
    this.cachedGrant = readCachedSpaceGrantSync(context, accountScope, space.extensionId);
    this.jsProxy = new XopcSpaceJsProxy((raw: string): void => {
      void this.handleMessage(raw);
    });
  }

  private resolvedAccentHex(): string {
    const preset = this.accentPreset ?? this.space.accentPreset;
    if (preset === 'emerald') return this.isDarkMode ? '#52C98A' : '#1D8053';
    if (preset === 'clay') return this.isDarkMode ? '#E59A6E' : '#C46332';
    if (preset === 'slate') return this.isDarkMode ? '#94A3B8' : '#475569';
    return this.isDarkMode ? '#6F91FF' : '#2F5EF6';
  }

  private buildThemeTokens(): Record<string, string> {
    const accent = this.resolvedAccentHex();
    if (this.isDarkMode) {
      return {
        'canvas': '#111214',
        'panel': '#1A1C20',
        'text': '#F4F4F5',
        'muted': '#A1A1AA',
        'accent': accent,
        'onAccent': '#FFFFFF',
      };
    }
    return {
      'canvas': '#F7F7F5',
      'panel': '#FFFFFF',
      'text': '#18181B',
      'muted': '#71717A',
      'accent': accent,
      'onAccent': '#FFFFFF',
    };
  }

  private buildEnvironmentInfo(): BridgeEnvironmentInfo {
    return {
      platform: 'harmony',
      surface: this.surface,
      safeArea: { top: 0, bottom: 0 },
      tabBarInset: this.tabBarInsetVp,
      connectivity: this.offline ? 'offline' : 'online',
    };
  }

  pushEnvironmentUpdate(): void {
    const themeEvent: BridgeEventEnvelope = {
      source: 'xopc-host',
      type: 'event',
      event: 'theme.changed',
      data: this.buildThemeInfo(),
    };
    this.callbacks.dispatchToWeb(JSON.stringify(themeEvent));
    const envEvent: BridgeEventEnvelope = {
      source: 'xopc-host',
      type: 'event',
      event: 'environment.changed',
      data: this.buildEnvironmentInfo(),
    };
    this.callbacks.dispatchToWeb(JSON.stringify(envEvent));
  }

  private buildThemeInfo(): BridgeThemeInfo {
    return {
      mode: this.isDarkMode ? 'dark' : 'light',
      tokens: this.buildThemeTokens(),
    };
  }

  private effectivePermissions(): string[] {
    const perms: string[] = ['theme', 'storage'];
    if (this.cachedGrant && this.cachedGrant.granted) {
      for (const perm of this.cachedGrant.permissions) {
        if (!perms.includes(perm)) {
          perms.push(perm);
        }
      }
    }
    return perms;
  }

  async refreshUiGrant(): Promise<XopcSpaceUiGrant | null> {
    try {
      const grant = await this.repo.fetchUiGrant(this.space.extensionId);
      this.cachedGrant = grant;
      void writeCachedSpaceGrant(this.context, this.accountScope, this.space.extensionId, grant);
      return grant;
    } catch (_err) {
      return this.cachedGrant;
    }
  }

  private permissionsEqual(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  sendInit(): void {
    const initEnvelope: BridgeInitEnvelope = {
      source: 'xopc-host',
      type: 'init',
      extensionId: this.space.extensionId,
      permissions: this.effectivePermissions(),
      locale: 'zh',
      theme: this.buildThemeInfo(),
      environment: {
        platform: 'harmony',
        surface: this.surface,
        safeArea: { top: 0, bottom: 0 },
        tabBarInset: Math.round(this.tabBarInsetVp),
        connectivity: this.offline ? 'offline' : 'online',
      },
    };
    this.callbacks.dispatchToWeb(JSON.stringify(initEnvelope));
  }

  private respondRawJson(id: string, resultJson: string): void {
    if (!id) return;
    const envelope = '{"source":"xopc-host","type":"response","requestId":' + JSON.stringify(id)
      + ',"id":' + JSON.stringify(id)
      + ',"ok":true,"result":' + resultJson + '}';
    this.callbacks.dispatchToWeb(envelope);
  }

  private respondOk(id: string, result: Object | null): void {
    this.respondRawJson(id, result === null ? 'null' : JSON.stringify(result));
  }

  private respondError(id: string, code: number, message: string): void {
    if (!id) return;
    const envelope: BridgeErrorEnvelope = {
      source: 'xopc-host',
      type: 'response',
      requestId: id,
      id,
      ok: false,
      error: { code, message },
    };
    this.callbacks.dispatchToWeb(JSON.stringify(envelope));
  }

  private emitHostEvent(eventName: string, data: Object): void {
    const envelope: BridgeEventEnvelope = {
      source: 'xopc-host',
      type: 'event',
      event: eventName,
      data,
    };
    this.callbacks.dispatchToWeb(JSON.stringify(envelope));
  }

  private setOfflineState(nextOffline: boolean): void {
    const changed = this.offline !== nextOffline;
    this.offline = nextOffline;
    const pending = this.recordsHolder.store.pendingMutationCount(this.accountScope, this.space.extensionId);
    this.callbacks.onConnectivityChanged(this.offline, pending);
    if (changed) {
      const statePayload: ConnectivityStateResult = {
        state: this.offline ? 'offline' : 'online',
        pendingMutations: pending,
      };
      this.emitHostEvent('connectivity.changed', statePayload);
    }
  }

  async flushPendingMutations(): Promise<boolean> {
    await this.recordsHolder.ensureLoaded();
    const pending = this.recordsHolder.store.pendingMutations(this.accountScope, this.space.extensionId);
    if (pending.length === 0) {
      this.setOfflineState(this.offline);
      return true;
    }
    try {
      const response = await this.repo.syncRecords(this.space.id, pending);
      this.recordsHolder.store.applySyncResponse(this.accountScope, this.space.extensionId, response);
      await this.recordsHolder.persist();
      this.setOfflineState(false);
      return true;
    } catch (_err) {
      this.setOfflineState(true);
      return false;
    }
  }

  private serializeRecord(rec: XopcSpaceRecordDTO): SerializedSpaceRecord {
    const emptyObj: EmptyPayload = {};
    let dataObj: Object = emptyObj;
    try {
      dataObj = JSON.parse(rec.dataJson) as Object;
    } catch (_err) {}
    const serialized: SerializedSpaceRecord = {
      extensionId: rec.extensionId,
      collection: rec.collection,
      recordId: rec.recordId,
      data: dataObj,
      version: rec.version,
      updatedAtMs: rec.updatedAtMs,
      updatedBy: rec.updatedBy,
      deletedAtMs: rec.deletedAtMs,
    };
    return serialized;
  }

  private triggerHaptics(style: string): void {
    const duration = style === 'medium' ? 28 : (style === 'success' ? 22 : (style === 'selection' ? 8 : 12));
    try {
      vibrator.startVibration({ type: 'time', duration }, { id: 0, usage: 'touch' }).catch((): void => {});
    } catch (_err) {
      // Ignore on devices/emulators without vibrator support.
    }
  }

  private async ensureAuthorizedGrant(): Promise<XopcSpaceUiGrant> {
    const grant = await this.refreshUiGrant();
    if (!grant || !grant.granted || !grant.manifestDigest || !grant.grantRevision) {
      throw new Error('PERMISSION_DENIED:Local app capability access has not been granted');
    }
    return grant;
  }

  private requestApproval(
    id: string,
    kind: XopcSpaceApprovalKind,
    title: string,
    summary: string,
    details: string[],
  ): void {
    void this.requestApprovalAsync(id, kind, title, summary, details).then((approved: boolean): void => {
      const res: ApprovalResult = { approved };
      this.respondOk(id, res);
    });
  }

  private requestApprovalAsync(
    id: string,
    kind: XopcSpaceApprovalKind,
    title: string,
    summary: string,
    details: string[],
  ): Promise<boolean> {
    return new Promise<boolean>((resolve: (value: boolean) => void): void => {
      const approval: XopcSpacePendingApproval = {
        id: id || ('apr_' + Date.now().toString()),
        kind,
        title,
        summary,
        details,
        extensionId: this.space.extensionId,
      };
      this.callbacks.onRequestApproval(approval, (approved: boolean): void => {
        resolve(approved);
      });
    });
  }

  async handleMessage(raw: string): Promise<void> {
    let req: SpaceBridgeRpcRequest;
    try {
      req = JSON.parse(raw) as SpaceBridgeRpcRequest;
    } catch (_err) {
      return;
    }
    if (req.type === 'event') {
      if (req.event === 'ui.connect') {
        const initialPerms = this.effectivePermissions();
        this.sendInit();
        void this.refreshUiGrant().then((): void => {
          const refreshedPerms = this.effectivePermissions();
          if (!this.permissionsEqual(initialPerms, refreshedPerms)) {
            const payload: PermissionsChangedEventData = { permissions: refreshedPerms };
            this.emitHostEvent('permissions.changed', payload);
          }
        });
      }
      return;
    }
    const id = typeof req.requestId === 'string' && req.requestId.length > 0
      ? req.requestId
      : (typeof req.id === 'string' ? req.id : '');
    const method = typeof req.method === 'string' ? req.method : '';
    const params: Record<string, Object> = req.params ?? {};

    await this.recordsHolder.ensureLoaded();

    try {
      if (method === 'connectivity.getState') {
        const pending = this.recordsHolder.store.pendingMutationCount(this.accountScope, this.space.extensionId);
        const res: ConnectivityStateResult = {
          state: this.offline ? 'offline' : 'online',
          pendingMutations: pending,
        };
        this.respondOk(id, res);
        return;
      }

      if (method === 'theme.get') {
        this.respondOk(id, this.buildThemeInfo());
        return;
      }

      if (method === 'records.list') {
        const collection = String(params['collection'] ?? '');
        if (!collection) {
          this.respondError(id, 4002, 'collection is required');
          return;
        }
        const reviewState = typeof params['reviewState'] === 'string' && String(params['reviewState']).length > 0
          ? String(params['reviewState'])
          : undefined;
        const limit = typeof params['limit'] === 'number' ? Number(params['limit']) : undefined;
        const offset = typeof params['offset'] === 'number' ? Number(params['offset']) : undefined;
        if (reviewState && reviewState !== 'accepted') {
          const rawJson = await this.repo.listRecordsRaw(this.space.extensionId, collection, reviewState, limit, offset);
          this.setOfflineState(false);
          this.respondRawJson(id, rawJson);
          return;
        }
        let hasMore = false;
        let nextOffset: number | undefined = undefined;
        let rawPageJson = '';
        try {
          rawPageJson = await this.repo.listRecordsRaw(this.space.extensionId, collection, reviewState, limit ?? 200, offset);
          const parsedPage = JSON.parse(rawPageJson) as RawRecordsPageEnvelope;
          const remote = this.repo.parseRecordsListJson(rawPageJson, collection);
          this.recordsHolder.store.saveServerRecords(this.accountScope, remote.records);
          await this.recordsHolder.persist();
          this.setOfflineState(false);
          hasMore = parsedPage.hasMore === true;
          if (typeof parsedPage.nextOffset === 'number') {
            nextOffset = parsedPage.nextOffset;
          }
          if (offset !== undefined && offset > 0) {
            this.respondRawJson(id, rawPageJson);
            return;
          }
        } catch (_err) {
          this.setOfflineState(true);
        }
        const records = this.recordsHolder.store
          .listRecords(this.accountScope, this.space.extensionId, collection)
          .map((item: XopcSpaceRecordDTO): SerializedSpaceRecord => this.serializeRecord(item));
        const res: RecordsListResult = {
          collection,
          records,
          cursorMs: Date.now(),
          offline: this.offline,
        };
        if (!this.offline && hasMore && nextOffset !== undefined) {
          res.hasMore = true;
          res.nextOffset = nextOffset;
        }
        this.respondOk(id, res);
        return;
      }

      if (method === 'records.review') {
        const collection = String(params['collection'] ?? '');
        const recordId = String(params['recordId'] ?? '');
        const decision = String(params['decision'] ?? '');
        if (!collection || !recordId || !decision) {
          this.respondError(id, 4002, 'collection, recordId, and decision are required');
          return;
        }
        const body: RecordReviewRequestBody = { decision };
        if (params['patchData'] !== undefined) body.patchData = params['patchData'];
        if (typeof params['expectedVersion'] === 'number') body.expectedVersion = Number(params['expectedVersion']);
        if (typeof params['clientMutationId'] === 'string' && String(params['clientMutationId']).length > 0) {
          body.clientMutationId = String(params['clientMutationId']);
        }
        const rawJson = await this.repo.reviewRecordRaw(this.space.extensionId, collection, recordId, JSON.stringify(body));
        this.setOfflineState(false);
        this.respondRawJson(id, rawJson);
        return;
      }

      if (method === 'context.getMemorySlice') {
        const slices: string[] = [];
        if (Array.isArray(params['slices'])) {
          const rawSlices = params['slices'] as Object[];
          for (let i = 0; i < rawSlices.length; i++) {
            const val = String(rawSlices[i] ?? '').trim();
            if (val.length > 0) slices.push(val);
          }
        }
        const rawJson = await this.repo.fetchMemorySlicesRaw(this.space.extensionId, slices);
        this.respondRawJson(id, rawJson);
        return;
      }

      if (method === 'business.arrival') {
        const recordId = spaceBusinessArrivalStore.consume(this.accountScope, this.space.extensionId);
        if (recordId) {
          const arrivalRes: BusinessArrivalResult = { recordId };
          this.respondOk(id, arrivalRes);
        } else {
          this.respondOk(id, null);
        }
        return;
      }

      if (method === 'business.handoff') {
        const recordId = String(params['recordId'] ?? '').trim();
        const rawVersion = params['version'];
        const version = typeof rawVersion === 'number' && Number.isInteger(Number(rawVersion))
          ? Number(rawVersion)
          : 0;
        const target = String(params['target'] ?? '').trim();
        if (!recordId || version <= 0 || (target !== 'time_entries' && target !== 'deliverables' && target !== 'payments')) {
          this.respondError(id, 4002, '交接参数无效');
          return;
        }
        const grant = await this.ensureAuthorizedGrant();
        const body: BusinessHandoffRequestBody = { recordId, version, target };
        if (params['work'] !== undefined) body.work = params['work'];
        const previewRaw = await this.repo.businessHandoffRaw(
          this.space.extensionId,
          grant.manifestDigest!,
          grant.grantRevision!,
          JSON.stringify(body),
        );
        const preview = JSON.parse(previewRaw) as BusinessHandoffPreview;
        const label = (preview.label ?? '').trim();
        const summaryText = (preview.summary ?? '').trim();
        const existing = preview.existing === true;
        const confirmation = (preview.confirmation ?? '').trim();
        if (!label || !confirmation) {
          this.respondError(id, 4004, '交接预览响应无效，请重试');
          return;
        }
        const approved = await this.requestApprovalAsync(
          id,
          'resourceRequest',
          existing ? '打开「' + label + '」' : '确认交接到「' + label + '」',
          existing ? '已生成对应记录，打开「' + label + '」查看？' : '确认在「' + label + '」创建以下记录？',
          summaryText.length > 0 ? [summaryText] : [],
        );
        if (!approved) {
          const cancelledRes: BusinessHandoffCancelledResult = { cancelled: true };
          this.respondOk(id, cancelledRes);
          return;
        }
        const refreshed = await this.refreshUiGrant();
        if (!refreshed || !refreshed.granted ||
          refreshed.manifestDigest !== grant.manifestDigest ||
          refreshed.grantRevision !== grant.grantRevision) {
          this.respondError(id, 4001, '授权已变化，请重新打开');
          return;
        }
        const confirmBody: BusinessHandoffRequestBody = {
          recordId,
          version,
          target,
          confirmation: preview.confirmation ?? '',
        };
        if (params['work'] !== undefined) confirmBody.work = params['work'];
        const completeRaw = await this.repo.businessHandoffRaw(
          this.space.extensionId,
          grant.manifestDigest!,
          grant.grantRevision!,
          JSON.stringify(confirmBody),
        );
        const complete = JSON.parse(completeRaw) as BusinessHandoffComplete;
        if (complete.extensionId && complete.recordId) {
          spaceBusinessArrivalStore.record(this.accountScope, complete.extensionId, complete.recordId);
          if (this.callbacks.onOpenSpace) {
            this.callbacks.onOpenSpace(complete.extensionId);
          }
        }
        const openedRes: BusinessHandoffOpenedResult = { opened: true };
        this.respondOk(id, openedRes);
        return;
      }

      if (method === 'ui.navigate') {
        const rawPath = typeof params['path'] === 'string' ? String(params['path']) : '';
        const validated = validateExtensionNavigationPath(this.space.extensionId, rawPath);
        if (validated === null) {
          this.respondError(id, 4002, 'Navigation target is not allowed for extension');
          return;
        }
        if (validated.length > 0 && this.callbacks.onNavigatePath) {
          this.callbacks.onNavigatePath(validated);
        }
        this.respondOk(id, null);
        return;
      }

      if (method === 'records.upsert') {
        const collection = String(params['collection'] ?? '');
        if (!collection) {
          this.respondError(id, 4002, 'collection is required');
          return;
        }
        const recordId = params['recordId'] !== undefined ? String(params['recordId']) : undefined;
        const emptyObj: EmptyPayload = {};
        const dataJson = JSON.stringify(params['data'] ?? emptyObj);
        const optimistic = this.recordsHolder.store.enqueueUpsert(
          this.accountScope,
          this.space.extensionId,
          collection,
          recordId,
          dataJson,
        );
        await this.recordsHolder.persist();
        const synced = await this.flushPendingMutations();
        const res: RecordUpsertResult = {
          record: this.serializeRecord(optimistic),
          deduplicated: false,
          queuedOffline: !synced,
        };
        this.respondOk(id, res);
        return;
      }

      if (method === 'records.delete') {
        const collection = String(params['collection'] ?? '');
        const recordId = String(params['recordId'] ?? '');
        if (!collection || !recordId) {
          this.respondError(id, 4002, 'collection and recordId are required');
          return;
        }
        const deleted = this.recordsHolder.store.enqueueDelete(
          this.accountScope,
          this.space.extensionId,
          collection,
          recordId,
        );
        await this.recordsHolder.persist();
        const synced = await this.flushPendingMutations();
        const res: RecordDeleteResult = {
          record: deleted ? this.serializeRecord(deleted) : null,
          deduplicated: false,
          queuedOffline: !synced,
        };
        this.respondOk(id, res);
        return;
      }

      if (method === 'storage.get') {
        const key = String(params['key'] ?? '');
        const stored = this.recordsHolder.store.getKv(this.accountScope, this.space.extensionId, key);
        if (stored === undefined) {
          this.respondOk(id, null);
          return;
        }
        try {
          JSON.parse(stored);
          this.respondRawJson(id, stored);
        } catch (_err) {
          this.respondRawJson(id, JSON.stringify(stored));
        }
        return;
      }

      if (method === 'storage.set') {
        const key = String(params['key'] ?? '');
        const serialized = params['value'] === undefined ? 'null' : JSON.stringify(params['value']);
        this.recordsHolder.store.setKv(this.accountScope, this.space.extensionId, key, serialized);
        await this.recordsHolder.persist();
        this.respondOk(id, null);
        return;
      }

      if (method === 'storage.remove') {
        const key = String(params['key'] ?? '');
        this.recordsHolder.store.removeKv(this.accountScope, this.space.extensionId, key);
        await this.recordsHolder.persist();
        this.respondOk(id, null);
        return;
      }

      if (method === 'storage.keys') {
        const keys = this.recordsHolder.store.listKvKeys(this.accountScope, this.space.extensionId);
        this.respondOk(id, keys);
        return;
      }

      if (method === 'capability.describe') {
        const capabilityId = String(params['id'] ?? '').trim();
        if (!capabilityId) {
          this.respondError(id, 4002, 'capability id is required');
          return;
        }
        const grant = await this.ensureAuthorizedGrant();
        const rawCaps = await this.repo.listCapabilitiesRaw(
          this.space.extensionId,
          grant.manifestDigest!,
          grant.grantRevision!,
        );
        const parsed = JSON.parse(rawCaps) as CapabilityListEnvelope;
        const list = Array.isArray(parsed.capabilities) ? parsed.capabilities : [];
        let matched: Object | null = null;
        for (const item of list) {
          const summary = item as CapabilityDescriptorSummary;
          if (summary.id === capabilityId) {
            matched = item;
            break;
          }
        }
        if (!matched) {
          this.respondError(id, 4001, 'Capability is unavailable for this release');
          return;
        }
        this.respondOk(id, matched);
        return;
      }

      if (method === 'capability.call') {
        const capabilityId = String(params['id'] ?? '').trim();
        const callObj = params['call'];
        if (!capabilityId || !callObj) {
          this.respondError(id, 4002, 'capability id and call are required');
          return;
        }
        const grant = await this.ensureAuthorizedGrant();
        const rawResponse = await this.repo.invokeCapabilityRaw(
          this.space.extensionId,
          capabilityId,
          grant.manifestDigest!,
          grant.grantRevision!,
          JSON.stringify(callObj),
        );
        this.respondRawJson(id, rawResponse);
        return;
      }

      if (method === 'device.haptics') {
        const style = typeof params['style'] === 'string' ? String(params['style']) : 'light';
        this.triggerHaptics(style);
        this.respondOk(id, null);
        return;
      }

      if (method === 'media.pickImage') {
        const source = typeof params['source'] === 'string' ? String(params['source']) : 'library';
        const picked = await pickChatPhoto(this.context, [], source === 'camera');
        if (!picked) {
          this.respondOk(id, null);
          return;
        }
        const imageResult: PickedImageResult = {
          name: picked.name,
          mimeType: picked.mimeType,
          size: picked.size,
          encoding: 'base64',
          content: picked.data,
        };
        this.respondOk(id, imageResult);
        return;
      }

      if (method === 'ui.notification') {
        const title = String(params['title'] ?? '').trim();
        if (title.length > 0) {
          const type = typeof params['type'] === 'string' ? String(params['type']) : 'info';
          const message = typeof params['message'] === 'string' ? String(params['message']).trim() : undefined;
          if (this.callbacks.onShowNotification) {
            this.callbacks.onShowNotification({ type, title, message });
          }
        }
        this.respondOk(id, null);
        return;
      }

      if (method === 'ui.share') {
        const parts: string[] = [];
        const titleStr = typeof params['title'] === 'string' ? String(params['title']).trim() : '';
        const textStr = typeof params['text'] === 'string' ? String(params['text']).trim() : '';
        const urlStr = typeof params['url'] === 'string' ? String(params['url']).trim() : '';
        if (titleStr.length > 0) parts.push(titleStr);
        if (textStr.length > 0) parts.push(textStr);
        if (urlStr.length > 0) parts.push(urlStr);
        const combined = parts.join('\n');
        if (combined.length > 0) {
          const data = new systemShare.SharedData({
            utd: utd.UniformDataType.PLAIN_TEXT,
            content: combined,
            title: titleStr.length > 0 ? titleStr : this.space.name,
          });
          await new systemShare.ShareController(data).show(this.context, {
            selectionMode: systemShare.SelectionMode.SINGLE,
            previewMode: systemShare.SharePreviewMode.DEFAULT,
          });
        }
        this.respondOk(id, null);
        return;
      }

      if (method === 'ui.reviewPermissions') {
        this.requestApproval(
          id,
          'permission',
          '应用权限确认',
          '「' + this.space.name + '」请求复核其数据与设备访问权限。',
          ['应用标识：' + this.space.extensionId, '本地数据：仅读写当前应用记录与配置'],
        );
        return;
      }

      if (method === 'automation.reviewProposal') {
        const proposalId = String(params['proposalId'] ?? '');
        this.requestApproval(
          id,
          'automationProposal',
          '审批应用自动化提案',
          '「' + this.space.name + '」提议创建或更新一条定时自动化任务。',
          ['提案编号：' + proposalId, '仅在你批准后才会启用，并受主机预算上限约束。'],
        );
        return;
      }

      if (method === 'apps.reviewRequest') {
        const reqId = String(params['requestId'] ?? '');
        this.requestApproval(
          id,
          'resourceRequest',
          '审批外部资源调用',
          '「' + this.space.name + '」请求调用已授权的外部连接器或文件导出。',
          ['请求编号：' + reqId, '点击批准后将交由主机安全执行。'],
        );
        return;
      }

      this.respondError(id, 4003, 'Unsupported method \'' + method + '\' on HarmonyOS bridge');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('PERMISSION_DENIED:')) {
        this.respondError(id, 4001, msg.slice('PERMISSION_DENIED:'.length));
      } else {
        this.respondError(id, 4004, msg);
      }
    }
  }
}
