import { common } from '@kit.AbilityKit';
import { systemShare } from '@kit.ShareKit';
import { uniformTypeDescriptor as utd } from '@kit.ArkData';
import {
  XopcSpaceApprovalKind,
  XopcSpacePendingApproval,
  XopcSpaceRecordDTO,
  XopcSpaceSummary,
} from '../common/spacesModels';
import { XopcSpacesRepository, spacesRepository } from '../repository/spacesRepository';
import { XopcPersistentSpaceRecordsStore } from './spaceBundleCache';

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

interface BridgeOkEnvelope {
  source: string;
  type: string;
  requestId: string;
  id: string;
  ok: boolean;
  result: Object;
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
  online: boolean;
  pendingMutationCount: number;
}

interface ThemeStateResult {
  dark: boolean;
  surface: string;
  tabBarInsetPx: number;
}

interface RecordsListResult {
  collection: string;
  records: SerializedSpaceRecord[];
  cursorMs: number;
}

interface RecordUpsertResult {
  record: SerializedSpaceRecord;
  deduplicated: boolean;
}

interface RecordDeleteResult {
  deleted: boolean;
  record: SerializedSpaceRecord | null;
  deduplicated: boolean;
}

interface StorageGetResult {
  value: string | null;
}

interface SimpleOkResult {
  ok: boolean;
}

interface ShareResult {
  shared: boolean;
}

interface ApprovalResult {
  approved: boolean;
}

export interface XopcSpaceBridgeCallbacks {
  dispatchToWeb: (jsonPayload: string) => void;
  onConnectivityChanged: (offline: boolean, pendingCount: number) => void;
  onRequestApproval: (approval: XopcSpacePendingApproval, respond: (approved: boolean) => void) => void;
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
      platform: 'harmonyos',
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
    this.jsProxy = new XopcSpaceJsProxy((raw: string): void => {
      void this.handleMessage(raw);
    });
  }

  private buildThemeTokens(): Record<string, string> {
    if (this.isDarkMode) {
      return {
        '--xopc-bg': '#0f172a',
        '--xopc-surface': '#1e293b',
        '--xopc-surface-subtle': '#273549',
        '--xopc-fg': '#f8fafc',
        '--xopc-fg-muted': '#94a3b8',
        '--xopc-border': '#334155',
        '--xopc-accent': '#3b82f6',
      };
    }
    return {
      '--xopc-bg': '#f6f8fb',
      '--xopc-surface': '#ffffff',
      '--xopc-surface-subtle': '#f1f5f9',
      '--xopc-fg': '#0f172a',
      '--xopc-fg-muted': '#64748b',
      '--xopc-border': '#e2e8f0',
      '--xopc-accent': '#2563eb',
    };
  }

  sendInit(): void {
    const initEnvelope: BridgeInitEnvelope = {
      source: 'xopc-host',
      type: 'init',
      extensionId: this.space.extensionId,
      permissions: ['theme', 'storage'],
      locale: 'zh',
      theme: {
        mode: this.isDarkMode ? 'dark' : 'light',
        tokens: this.buildThemeTokens(),
      },
      environment: {
        platform: 'harmonyos',
        surface: this.surface,
        safeArea: { top: 0, bottom: 0 },
        tabBarInset: Math.round(this.tabBarInsetVp),
        connectivity: this.offline ? 'offline' : 'online',
      },
    };
    this.callbacks.dispatchToWeb(JSON.stringify(initEnvelope));
  }

  private respondOk(id: string, result: Object): void {
    if (!id) return;
    const envelope: BridgeOkEnvelope = {
      source: 'xopc-host',
      type: 'response',
      requestId: id,
      id,
      ok: true,
      result,
    };
    this.callbacks.dispatchToWeb(JSON.stringify(envelope));
  }

  private respondError(id: string, message: string): void {
    if (!id) return;
    const envelope: BridgeErrorEnvelope = {
      source: 'xopc-host',
      type: 'response',
      requestId: id,
      id,
      ok: false,
      error: { code: -32000, message },
    };
    this.callbacks.dispatchToWeb(JSON.stringify(envelope));
  }

  private notifyConnectivity(): void {
    const pending = this.recordsHolder.store.pendingMutationCount(this.accountScope, this.space.extensionId);
    this.callbacks.onConnectivityChanged(this.offline, pending);
  }

  async flushPendingMutations(): Promise<void> {
    await this.recordsHolder.ensureLoaded();
    const pending = this.recordsHolder.store.pendingMutations(this.accountScope, this.space.extensionId);
    if (pending.length === 0) {
      this.notifyConnectivity();
      return;
    }
    try {
      const response = await this.repo.syncRecords(this.space.id, pending);
      this.recordsHolder.store.applySyncResponse(this.accountScope, this.space.extensionId, response);
      await this.recordsHolder.persist();
      this.offline = false;
    } catch (_err) {
      this.offline = true;
    }
    this.notifyConnectivity();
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

  async handleMessage(raw: string): Promise<void> {
    let req: SpaceBridgeRpcRequest;
    try {
      req = JSON.parse(raw) as SpaceBridgeRpcRequest;
    } catch (_err) {
      return;
    }
    if (req.type === 'event') {
      if (req.event === 'ui.connect') {
        this.sendInit();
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
        const res: ConnectivityStateResult = { online: !this.offline, pendingMutationCount: pending };
        this.respondOk(id, res);
        return;
      }

      if (method === 'theme.get') {
        const res: ThemeStateResult = {
          dark: this.isDarkMode,
          surface: this.surface,
          tabBarInsetPx: Math.round(this.tabBarInsetVp),
        };
        this.respondOk(id, res);
        return;
      }

      if (method === 'records.list') {
        const collection = String(params['collection'] ?? 'default');
        try {
          const remote = await this.repo.listRecords(this.space.id, collection);
          this.recordsHolder.store.saveServerRecords(this.accountScope, remote.records);
          await this.recordsHolder.persist();
          this.offline = false;
        } catch (_err) {
          this.offline = true;
        }
        this.notifyConnectivity();
        const records = this.recordsHolder.store
          .listRecords(this.accountScope, this.space.extensionId, collection)
          .map((item: XopcSpaceRecordDTO): SerializedSpaceRecord => this.serializeRecord(item));
        const res: RecordsListResult = { collection, records, cursorMs: Date.now() };
        this.respondOk(id, res);
        return;
      }

      if (method === 'records.upsert') {
        const collection = String(params['collection'] ?? 'default');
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
        this.notifyConnectivity();
        const res: RecordUpsertResult = { record: this.serializeRecord(optimistic), deduplicated: false };
        this.respondOk(id, res);
        void this.flushPendingMutations();
        return;
      }

      if (method === 'records.delete') {
        const collection = String(params['collection'] ?? 'default');
        const recordId = String(params['recordId'] ?? '');
        const deleted = this.recordsHolder.store.enqueueDelete(
          this.accountScope,
          this.space.extensionId,
          collection,
          recordId,
        );
        await this.recordsHolder.persist();
        this.notifyConnectivity();
        const res: RecordDeleteResult = {
          deleted: !!deleted,
          record: deleted ? this.serializeRecord(deleted) : null,
          deduplicated: false,
        };
        this.respondOk(id, res);
        void this.flushPendingMutations();
        return;
      }

      if (method === 'storage.get') {
        const key = String(params['key'] ?? '');
        const value = this.recordsHolder.store.getKv(this.accountScope, this.space.extensionId, key);
        const res: StorageGetResult = { value: value ?? null };
        this.respondOk(id, res);
        return;
      }

      if (method === 'storage.set') {
        const key = String(params['key'] ?? '');
        const value = String(params['value'] ?? '');
        this.recordsHolder.store.setKv(this.accountScope, this.space.extensionId, key, value);
        await this.recordsHolder.persist();
        const res: SimpleOkResult = { ok: true };
        this.respondOk(id, res);
        return;
      }

      if (method === 'storage.remove') {
        const key = String(params['key'] ?? '');
        this.recordsHolder.store.removeKv(this.accountScope, this.space.extensionId, key);
        await this.recordsHolder.persist();
        const res: SimpleOkResult = { ok: true };
        this.respondOk(id, res);
        return;
      }

      if (method === 'device.haptics') {
        const res: SimpleOkResult = { ok: true };
        this.respondOk(id, res);
        return;
      }

      if (method === 'ui.share') {
        const text = String(params['text'] ?? params['title'] ?? '');
        const title = String(params['title'] ?? this.space.name);
        if (text.trim().length > 0) {
          const data = new systemShare.SharedData({
            utd: utd.UniformDataType.PLAIN_TEXT,
            content: text,
            title,
          });
          await new systemShare.ShareController(data).show(this.context, {
            selectionMode: systemShare.SelectionMode.SINGLE,
            previewMode: systemShare.SharePreviewMode.DEFAULT,
          });
        }
        const res: ShareResult = { shared: true };
        this.respondOk(id, res);
        return;
      }

      if (method === 'approval.request') {
        const kindRaw = String(params['kind'] ?? 'permission');
        const kind: XopcSpaceApprovalKind = kindRaw === 'automationProposal'
          ? 'automationProposal'
          : (kindRaw === 'resourceRequest' ? 'resourceRequest' : 'permission');
        const details = Array.isArray(params['details'])
          ? (params['details'] as Object[]).map((d: Object): string => String(d))
          : [];
        const approval: XopcSpacePendingApproval = {
          id: id || ('apr_' + Date.now().toString()),
          kind,
          title: String(params['title'] ?? '权限确认'),
          summary: String(params['summary'] ?? '该应用请求执行敏感操作'),
          details,
          extensionId: this.space.extensionId,
        };
        this.callbacks.onRequestApproval(approval, (approved: boolean): void => {
          const res: ApprovalResult = { approved };
          this.respondOk(id, res);
        });
        return;
      }

      this.respondError(id, 'UNSUPPORTED_METHOD:' + method);
    } catch (err) {
      this.respondError(id, err instanceof Error ? err.message : String(err));
    }
  }
}
