import type { XopcSessionHistoryScope, XopcQueuedInput } from '../model/chat';
import { chatSessionCache } from '../service/chatSessionCache';
import { gatewaySession } from '../service/gatewaySession';
import { realtimeClient } from '../service/realtimeClient';
import { XopcDeviceCrypto } from '../service/deviceCrypto';
import { XopcPayload, XopcTurnClaim } from '../model/realtime';
import { XopcSecureStore } from '../service/secureStore';
import { chatHistoryCache } from '../service/chatHistoryCache';
import { localSessionStore } from '../service/localSessionStore';
import {
  modelPreferenceForAgent,
  newSessionPreferences,
  resolveNewSessionAgentId,
  thinkingForModel,
  XopcNewSessionPreferences,
} from '../service/newSessionPreferences';
import { XopcHttpError } from '../service/transport';
import { XopcLocalSession, XopcSessionCreation, XopcSessionCommand, XopcSessionCommandResult, XopcSessionInputContent, XopcInputAttachment, XopcMaterializeCommand } from '../model/sessionCommand';
import {
  XopcSessionList, XopcSessionItem, XopcHistory, XopcCreateSession,
  XopcRun, XopcAbort, XopcRename, XopcChatAttachment,
  XopcChatModels, XopcChatAgents, XopcAgentConfig, XopcInputState, XopcContextRef,
  XopcSessionApprovalGrant, XopcSessionInteractionPolicyPayload, XopcSessionInteractionPolicyPatch,
  XopcSessionApprovalRevokePayload,
  XopcInputResult, XopcNextTurnSuggestionResponse,
  XopcSessionHandoffRequest, XopcSessionHandoffResponse, XopcSidebarTaskGroup,
  XopcSecretRequestView, XopcSecretSubmission, XopcSecretRequestsListResponse,
  XopcSecretRequestResponseResult, XopcMessageReplyToInput
} from '../model/chat';
import {
  XopcBrowserInputFormStartData,
  XopcBrowserInputStageResponse,
  XopcBrowserInputSubmitPayload,
  XopcBrowserInputSubmitResponse,
  XopcBrowserInteractionApiError,
  XopcBrowserInteractionsPayload,
  XopcBrowserTakeoverCompleteResponse,
  XopcBrowserTakeoverDismissResponse,
  XopcBrowserTakeoverOpenResponse,
  generateUuidV4,
  parseBrowserInteractionApiError,
} from '../model/browserInteraction';
import { toWireReplyTo } from '../common/swipeToReply';
import { XopcProject, XopcProjectResult } from '../model/workspace';
import {
  matchesSidebarFilter,
  XopcSidebarChatListPayload,
  XopcSidebarProjectGroup,
  XopcSidebarProjectInfo,
  XopcSidebarSessionFilter,
} from '../common/sidebarPreferences';

interface XopcPreparationRetry { operationId: string; expectedRevision: number; idempotencyKey: string; executionMode?: string; }
interface XopcReplaceTurnCommand {
  clientMessageId: string; content: string; attachments?: XopcInputAttachment[]; contextRefs?: XopcContextRef[];
  configVersion?: number; delivery: string; origin: XopcTurnClaim;
}
interface XopcCommandFailure { error?: XopcCommandFailureCode; }
interface XopcCommandFailureCode { code?: string; }
interface XopcSendNetworkError { code?: number; }
interface XopcTaskConversationResult { ok: boolean; conversationId: string; }
interface XopcAbortResult { aborted?: boolean; idle?: boolean; }
interface XopcRecentConversationPage extends XopcSessionList { nextOffset: number | null; }
interface XopcSidebarProjectWire {
  id?: string;
  name?: string;
  status?: string;
  updatedAt?: number;
  pinnedAt?: number;
}
interface XopcSidebarProjectGroupWire {
  project?: XopcSidebarProjectWire;
  sessions?: XopcSessionItem[];
  sessionTotal?: number;
  sessionHasMore?: boolean;
}
interface XopcSidebarProjectsPageWire {
  items?: XopcSidebarProjectGroupWire[];
}
interface XopcSidebarInboxPageWire {
  items?: XopcSessionItem[];
}
interface XopcSidebarLayoutBucketWire {
  itemIds?: string[];
}
interface XopcSidebarChatListResponse {
  ok?: boolean;
  projects?: XopcSidebarProjectsPageWire;
  inbox?: XopcSidebarInboxPageWire;
  pinned?: XopcSessionItem[];
  layouts?: Record<string, XopcSidebarLayoutBucketWire>;
}
interface XopcProjectSessionsResponse {
  ok?: boolean;
  sessions?: XopcSessionItem[];
  items?: XopcSessionItem[];
}

let recentLoad: Promise<XopcRecentConversationPage> | undefined;
let recentConnection: number = -1;
let recentFilter: XopcSidebarSessionFilter = 'all';
const SIDEBAR_MIN_CONVERSATIONS = 7;

interface XopcConversationDeleteResponse {
  deleted: boolean;
}

interface XopcBrowserInteractionErrorDetail {
  code?: string;
  message?: string;
}

interface XopcBrowserInteractionEnvelope<T> {
  ok?: boolean;
  payload?: T;
  code?: string;
  fieldKey?: string;
  error?: string | XopcBrowserInteractionErrorDetail;
}

interface XopcBrowserInputStageBody {
  pageId: string;
  values: Record<string, string>;
  saveToVault?: boolean;
}

interface XopcBrowserTakeoverOpenBody {
  conversationId: string;
  clientId?: string;
  autoAcquireControl?: boolean;
}

interface XopcBrowserTakeoverActionBody {
  conversationId: string;
  clientId?: string;
}

interface XopcCachedAppendConfig {
  transcriptId: string;
  configVersion: number;
}

export class XopcChatRepository {
  private appendConfigCache: Map<string, XopcCachedAppendConfig> = new Map<string, XopcCachedAppendConfig>();

  private appendConfigCacheKey(id: string): string {
    const gatewayId = gatewaySession.currentProfile()?.gatewayId ?? '';
    return gatewayId + '|' + id;
  }

  private rememberAppendConfig(id: string, transcriptId: string | undefined, configVersion: number | undefined): void {
    if (!transcriptId || configVersion === undefined) return;
    const key = this.appendConfigCacheKey(id);
    if (this.appendConfigCache.size >= 128 && !this.appendConfigCache.has(key)) {
      const oldest = this.appendConfigCache.keys().next().value;
      if (oldest !== undefined) this.appendConfigCache.delete(oldest);
    }
    this.appendConfigCache.set(key, { transcriptId, configVersion });
  }

  invalidateAppendConfig(id?: string): void {
    if (id) {
      this.appendConfigCache.delete(this.appendConfigCacheKey(id));
      return;
    }
    this.appendConfigCache.clear();
  }

  async ensureTaskConversation(taskId: string): Promise<string> {
    const result = JSON.parse(await gatewaySession.request('/api/tasks/' + encodeURIComponent(taskId)
      + '/conversation', 'POST')) as XopcTaskConversationResult;
    if (!result.ok || !result.conversationId) throw new Error('INVALID_TASK_CONVERSATION');
    return result.conversationId;
  }
  recoverableSend(error: Error): boolean {
    if (['REALTIME_NOT_READY', 'OPERATION_CANCELLED', 'NO_VERIFIED_ROUTE'].includes(error.message)) return true;
    if (error instanceof XopcHttpError) return error.status === 408 || error.status === 429 || error.status >= 500;
    return [2300006, 2300007, 2300028, 2300052, 2300055, 2300056].includes((error as XopcSendNetworkError).code ?? 0);
  }

  private async submitInput(id: string, body: XopcSessionCommand, connection: number, taskId: string): Promise<string> {
    const path = '/api/sessions/' + encodeURIComponent(id);
    for (let attempt = 0; attempt < 2; attempt++) {
      gatewaySession.assertConnection(connection);
      body.origin = realtimeClient.turnClaim();
      try {
        if (taskId) {
          const headers: Record<string, string> = { 'X-Xopc-Expected-Session-Key': id };
          return await gatewaySession.request('/api/tasks/' + encodeURIComponent(taskId) + '/inputs', 'POST',
            JSON.stringify(body), '', headers);
        }
        return await gatewaySession.request(path + '/inputs', 'POST', JSON.stringify(body));
      } catch (error) {
        gatewaySession.assertConnection(connection);
        if ((error instanceof XopcHttpError && error.status === 429) || !this.recoverableSend(error as Error)) throw error as Error;
        // A timeout is not a rejection. Check durable acceptance before replaying the same identity.
        try {
          return await gatewaySession.request('/api/sessions/' + encodeURIComponent(id)
            + '/input-receipts/' + encodeURIComponent(body.clientMessageId));
        } catch (receiptError) {
          gatewaySession.assertConnection(connection);
          if (!(receiptError instanceof XopcHttpError) || receiptError.status !== 404 || attempt === 1) throw error as Error;
        }
      }
    }
    throw new Error('INPUT_NOT_CONFIRMED');
  }

  private rejected(error: Error): boolean {
    if (!(error instanceof XopcHttpError) || (error.status !== 400 && error.status !== 409 && error.status !== 410)) return false;
    try {
      const failure = JSON.parse(error.body) as XopcCommandFailure;
      return ['BAD_REQUEST', 'CONFIG_CHANGED', 'SESSION_CHANGED', 'SESSION_DELETED', 'SESSION_BUSY', 'QUEUE_FULL'].includes(failure.error?.code ?? '');
    } catch (_) { return false; }
  }
  private crypto: XopcDeviceCrypto = new XopcDeviceCrypto();
  private store: XopcSecureStore = new XopcSecureStore();
  private cachePage?: XopcHistory;
  private cacheGatewayId: string = '';
  private cacheRevision: number = -1;
  async mainConversation(): Promise<string> {
    const gatewayId = gatewaySession.currentProfile()?.gatewayId;
    return gatewayId ? await this.store.read('main-chat.' + gatewayId) ?? '' : '';
  }
  async saveMainConversation(id: string): Promise<void> {
    const gatewayId = gatewaySession.currentProfile()?.gatewayId;
    if (gatewayId) await this.store.write('main-chat.' + gatewayId, id);
  }
  cachedRecent(): XopcSessionList | undefined {
    const profile = gatewaySession.currentProfile();
    return profile ? chatSessionCache.peek(profile.gatewayId, profile.deviceId) : undefined;
  }

  async restoreRecent(): Promise<XopcSessionList | undefined> {
    const profile = gatewaySession.currentProfile();
    if (!profile) return undefined;
    const connection = gatewaySession.connectionRevision();
    const cached = await chatSessionCache.read(profile.gatewayId, profile.deviceId).catch((): undefined => undefined);
    gatewaySession.assertConnection(connection);
    return cached;
  }

  refreshRecent(excludedId: string = '', sidebarFilter: XopcSidebarSessionFilter = 'all'): Promise<XopcRecentConversationPage> {
    const profile = gatewaySession.currentProfile();
    if (!profile) return Promise.reject(new Error('NOT_PAIRED'));
    const connection = gatewaySession.connectionRevision();
    if (recentLoad && recentConnection === connection && recentFilter === sidebarFilter) return recentLoad;
    recentConnection = connection;
    recentFilter = sidebarFilter;
    const request = this.recentPage(0, undefined, excludedId, sidebarFilter).then(async (recent: XopcRecentConversationPage): Promise<XopcRecentConversationPage> => {
      const page = recent.view === 'mobile' ? recent : await this.mergeLegacyPinned(recent, sidebarFilter);
      gatewaySession.assertConnection(connection);
      if (recentLoad === request && sidebarFilter === 'all') {
        void chatSessionCache.write(profile.gatewayId, profile.deviceId, page).catch((): void => {});
      }
      return page;
    }).finally((): void => { if (recentLoad === request) recentLoad = undefined; });
    recentLoad = request;
    return request;
  }

  private async mergeLegacyPinned(
    recent: XopcRecentConversationPage,
    sidebarFilter: XopcSidebarSessionFilter = 'all',
  ): Promise<XopcRecentConversationPage> {
    const pinned = await this.pinnedRecent(sidebarFilter);
    const ids = new Set<string>(pinned.map((item: XopcSessionItem): string => item.key));
    return { items: pinned.concat(recent.items.filter((item: XopcSessionItem): boolean => !ids.has(item.key))),
      total: recent.total, hasMore: recent.hasMore, nextOffset: recent.nextOffset };
  }

  private async pinnedRecent(sidebarFilter: XopcSidebarSessionFilter = 'all'): Promise<XopcSessionItem[]> {
    const connection = gatewaySession.connectionRevision();
    const items: XopcSessionItem[] = [];
    let offset = 0;
    let page: XopcSessionList;
    const filterParam = sidebarFilter !== 'all' ? '&sidebarFilter=' + encodeURIComponent(sidebarFilter) : '';
    do {
      page = await this.list('', offset, 20, '', true, filterParam + '&status=pinned');
      gatewaySession.assertConnection(connection);
      for (const item of page.items) {
        if (item.status === 'pinned' && item.messageCount > 0 && matchesSidebarFilter(item, sidebarFilter)) items.push(item);
      }
      offset += page.items.length;
    } while (page.hasMore && page.items.length > 0);
    return items;
  }

  async recentPage(
    startOffset: number,
    cursor?: string,
    excludedId: string = '',
    sidebarFilter: XopcSidebarSessionFilter = 'all',
  ): Promise<XopcRecentConversationPage> {
    const connection = gatewaySession.connectionRevision();
    const items: XopcSessionItem[] = [];
    const seen = new Set<string>();
    let offset = startOffset;
    let page: XopcSessionList;
    let hasMore = false;
    do {
      page = await this.historyList('', offset, {}, offset === 0 || !!cursor, cursor, true, excludedId, sidebarFilter);
      gatewaySession.assertConnection(connection);
      if (page.view === 'mobile') {
        return {
          items: page.items.filter((item: XopcSessionItem): boolean => matchesSidebarFilter(item, sidebarFilter)),
          total: page.total,
          hasMore: page.hasMore,
          view: page.view,
          nextCursor: page.nextCursor,
          nextOffset: page.hasMore ? offset + page.items.length : null,
        };
      }
      for (const item of page.items) {
        if (item.messageCount > 0 && item.status !== 'archived' && matchesSidebarFilter(item, sidebarFilter) && !seen.has(item.key)) {
          seen.add(item.key);
          items.push(item);
        }
      }
      offset += page.items.length;
      hasMore = page.hasMore && page.items.length > 0;
      // The assistant conversation has a separate row and may still be loading.
    } while (items.length < SIDEBAR_MIN_CONVERSATIONS && hasMore);
    return { items, total: page.total, hasMore, nextOffset: hasMore ? offset : null };
  }

  private historyScopeFilters(scope: XopcSessionHistoryScope, sidebarFilter: XopcSidebarSessionFilter = 'all'): string {
    const filterParam = sidebarFilter !== 'all' ? '&sidebarFilter=' + encodeURIComponent(sidebarFilter) : '';
    return '&excludeArchived=true'
      + (scope.expertId ? '&sources=workbench&purposes=chat&activity=manual&agentId=' + encodeURIComponent(scope.expertId)
        : filterParam)
      + (scope.projectId ? '&projectId=' + encodeURIComponent(scope.projectId) : '')
      + (scope.unassigned ? '&unassigned=true' : '');
  }

  async historyList(search: string, offset: number, scope: XopcSessionHistoryScope, mobileView: boolean = false,
    cursor?: string, sidebar: boolean = false, excludedId: string = '', sidebarFilter: XopcSidebarSessionFilter = 'all'): Promise<XopcSessionList> {
    const view = mobileView ? '&view=mobile' + (sidebar ? '&sidebar=true' : '')
      + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
      + (excludedId ? '&excludeConversationId=' + encodeURIComponent(excludedId) : '') : '';
    const page = await this.list(search, offset, 20, '', !search || !!scope.expertId, this.historyScopeFilters(scope, sidebarFilter) + view);
    if (cursor && page.view !== 'mobile') throw new Error('SESSION_LIST_CURSOR_UNSUPPORTED');
    if (page.view === 'mobile') {
      if (page.hasMore !== !!page.nextCursor || (page.hasMore && page.items.length === 0) || (cursor && cursor === page.nextCursor)) {
        throw new Error('INVALID_SESSION_LIST');
      }
      page.total = page.items.length;
    }
    return page;
  }

  async pinnedHistoryList(scope: XopcSessionHistoryScope): Promise<XopcSessionList> {
    const connection = gatewaySession.connectionRevision();
    const items: XopcSessionItem[] = [];
    const seen = new Set<string>();
    const childrenByConversationId: Record<string, XopcSidebarTaskGroup> = {};
    const filters = this.historyScopeFilters(scope) + '&status=pinned';
    let offset = 0;
    let page: XopcSessionList;
    do {
      page = await this.list('', offset, 20, '', true, filters);
      gatewaySession.assertConnection(connection);
      for (const item of page.items) {
        if (item.status === 'pinned' && item.messageCount > 0 && !seen.has(item.key)) {
          seen.add(item.key);
          items.push(item);
        }
      }
      if (page.childrenByConversationId) {
        for (const key of Object.keys(page.childrenByConversationId)) {
          childrenByConversationId[key] = page.childrenByConversationId[key];
        }
      }
      offset += page.items.length;
    } while (page.hasMore && page.items.length > 0);
    return { items, total: items.length, hasMore: false, childrenByConversationId };
  }

  async list(search: string = '', offset: number = 0, limit: number = 30, channel: string = 'webchat', roots: boolean = false, filters: string = ''): Promise<XopcSessionList> {
    const result = JSON.parse(await gatewaySession.request('/api/sessions?limit=' + limit + '&offset=' + offset
      + (channel ? '&channel=' + encodeURIComponent(channel) : '')
      + (roots ? '&rootConversationsOnly=true' : '') + filters
      + '&sortBy=updatedAt&sortOrder=desc&search=' + encodeURIComponent(search.trim()))) as XopcSessionList;
    if (!Array.isArray(result.items) || typeof result.hasMore !== 'boolean') throw new Error('INVALID_SESSION_LIST');
    if (result.items.some((item: XopcSessionItem): boolean => !item || typeof item.key !== 'string' || !item.key
      || typeof item.updatedAt !== 'string' || typeof item.messageCount !== 'number')) throw new Error('INVALID_SESSION_LIST');
    return result;
  }

  async sidebarChatList(
    includeConversationId: string = '',
    sidebarFilter: XopcSidebarSessionFilter = 'all',
  ): Promise<XopcSidebarChatListPayload> {
    const connection = gatewaySession.connectionRevision();
    let path = '/api/sidebar/chat-list?projectLimit=12&projectOffset=0&sessionPreviewLimit=5&inboxLimit=20&inboxOffset=0&staleDays=60';
    if (includeConversationId.trim()) {
      path += '&includeConversationId=' + encodeURIComponent(includeConversationId.trim());
    }
    if (sidebarFilter !== 'all') {
      path += '&sidebarFilter=' + encodeURIComponent(sidebarFilter);
    }
    const raw = JSON.parse(await gatewaySession.request(path)) as XopcSidebarChatListResponse;
    gatewaySession.assertConnection(connection);
    const projects: XopcSidebarProjectGroup[] = [];
    const rawGroups = Array.isArray(raw.projects?.items) ? raw.projects!.items! : [];
    for (const entry of rawGroups) {
      const p = entry.project;
      if (!p || typeof p.id !== 'string' || !p.id) continue;
      const info: XopcSidebarProjectInfo = {
        id: p.id,
        name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : p.id,
        status: typeof p.status === 'string' ? p.status : 'active',
        updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : 0,
        pinnedAt: typeof p.pinnedAt === 'number' && p.pinnedAt > 0 ? p.pinnedAt : undefined,
      };
      const sessions = Array.isArray(entry.sessions)
        ? entry.sessions.filter((item: XopcSessionItem): boolean => !!item && typeof item.key === 'string' && item.key.length > 0)
        : [];
      const sessionTotal = typeof entry.sessionTotal === 'number' ? entry.sessionTotal : sessions.length;
      const sessionHasMore = typeof entry.sessionHasMore === 'boolean' ? entry.sessionHasMore : sessionTotal > sessions.length;
      projects.push({ project: info, sessions, sessionTotal, sessionHasMore });
    }
    const inbox = Array.isArray(raw.inbox?.items)
      ? raw.inbox!.items!.filter((item: XopcSessionItem): boolean => !!item && typeof item.key === 'string' && item.key.length > 0)
      : [];
    const pinned = Array.isArray(raw.pinned)
      ? raw.pinned.filter((item: XopcSessionItem): boolean => !!item && typeof item.key === 'string' && item.key.length > 0)
      : [];
    const layouts: Record<string, string[]> = {};
    if (raw.layouts) {
      for (const key of Object.keys(raw.layouts)) {
        const bucket = raw.layouts[key];
        if (bucket && Array.isArray(bucket.itemIds)) {
          layouts[key] = bucket.itemIds.filter((id: string): boolean => typeof id === 'string' && id.length > 0);
        }
      }
    }
    return { projects, inbox, pinned, layouts };
  }

  async archivedList(
    offset: number = 0,
    limit: number = 20,
    sidebarFilter: XopcSidebarSessionFilter = 'all',
  ): Promise<XopcSessionList> {
    const filterParam = sidebarFilter !== 'all' ? '&sidebarFilter=' + encodeURIComponent(sidebarFilter) : '';
    return this.list('', offset, limit, '', true, filterParam + '&status=archived');
  }

  async projectSessions(
    projectId: string,
    sidebarFilter: XopcSidebarSessionFilter = 'all',
  ): Promise<XopcSessionItem[]> {
    const connection = gatewaySession.connectionRevision();
    const filterParam = sidebarFilter !== 'all' ? '&sidebarFilter=' + encodeURIComponent(sidebarFilter) : '';
    const raw = JSON.parse(await gatewaySession.request(
      '/api/projects/' + encodeURIComponent(projectId) + '/sessions?limit=100' + filterParam,
    )) as XopcProjectSessionsResponse;
    gatewaySession.assertConnection(connection);
    const list = Array.isArray(raw.sessions) ? raw.sessions : Array.isArray(raw.items) ? raw.items : [];
    return list.filter((item: XopcSessionItem): boolean =>
      !!item && typeof item.key === 'string' && item.key.length > 0 && item.status !== 'archived'
      && matchesSidebarFilter(item, sidebarFilter));
  }

  private async draftProject(projectId: string): Promise<XopcProject | undefined> {
    if (realtimeClient.currentTransportState().phase !== 'connected') return undefined;
    try {
      const result = JSON.parse(await gatewaySession.request('/api/projects/' + encodeURIComponent(projectId))) as XopcProjectResult;
      return result.project;
    } catch (error) {
      if (this.recoverableSend(error as Error)) return undefined;
      throw error as Error;
    }
  }

  async create(
    projectId?: string | null,
    agentId?: string,
    executionMode?: string,
    agentSetupLanguage?: string,
    skipProjectLookup: boolean = false,
  ): Promise<string> {
    const scope = localSessionStore.scope();
    const gatewayId = gatewaySession.currentProfile()?.gatewayId;
    const prefs: XopcNewSessionPreferences | undefined = gatewayId
      ? await newSessionPreferences.read(gatewayId)
      : undefined;
    let effectiveAgentId = agentId?.trim() || '';
    let effectiveExecutionMode = executionMode;
    if (projectId && !skipProjectLookup && (!effectiveAgentId || !effectiveExecutionMode)) {
      const project = await this.draftProject(projectId);
      if (project && (project.id !== projectId || typeof project.name !== 'string')) throw new Error('INVALID_PROJECT');
      if (!effectiveAgentId) {
        effectiveAgentId = resolveNewSessionAgentId(
          { kind: 'project', projectId },
          undefined,
          { projectDefaultAgentId: project?.defaultAgentId, selectedAgentId: prefs?.selectedAgentId, defaultAgentId: 'main' },
        );
      }
      if (!effectiveExecutionMode && project?.workspaceRoot?.trim()) effectiveExecutionMode = 'local_checkout';
    }
    effectiveAgentId = effectiveAgentId || 'main';
    const body: XopcCreateSession = { channel: 'webchat', projectId, agentId: effectiveAgentId, executionMode: effectiveExecutionMode };
    const prefModel = prefs ? modelPreferenceForAgent(prefs, effectiveAgentId) : undefined;
    if (prefModel && prefModel.modelRef) {
      body.initialAgentConfig = {
        model: prefModel.modelRef,
        thinkingLevel: thinkingForModel(prefModel, prefModel.modelRef),
      };
    } else if (gatewayId && typeof this.store.read === 'function') {
      const raw = await this.store.read('chat-model.' + gatewayId + '.' + effectiveAgentId);
      if (raw) {
        try {
          const config = JSON.parse(raw) as XopcAgentConfig;
          if (typeof config.model === 'string' && config.model) {
            body.initialAgentConfig = {
              model: config.model,
              thinkingLevel: typeof config.thinkingLevel === 'string' ? config.thinkingLevel : undefined,
            };
          }
        } catch (_) { /* Invalid preference records do not replace the Gateway defaults. */ }
      }
    }
    const id = this.uuid();
    const creation: XopcSessionCreation = { agentId: effectiveAgentId, projectId: projectId || null,
      execution: effectiveExecutionMode ? { mode: effectiveExecutionMode } : null, temporary: false,
      model: body.initialAgentConfig?.model || '', thinkingLevel: body.initialAgentConfig?.thinkingLevel || 'off' };
    if (agentSetupLanguage) {
      creation.agentSetup = true;
      creation.agentSetupLanguage = agentSetupLanguage;
    }
    await localSessionStore.save({ conversationId: id, creation, createdAt: new Date().toISOString() }, scope);
    return id;
  }

  async createRemembered(
    explicitAgentId?: string,
    agentSetupLanguage?: string,
    defaultAgentId: string = 'main',
    availableAgentIds: string[] = [],
  ): Promise<string> {
    const gatewayId = gatewaySession.currentProfile()?.gatewayId;
    const prefs = gatewayId ? await newSessionPreferences.read(gatewayId) : undefined;
    const rawSelected = prefs?.selectedAgentId;
    const validSelected = rawSelected && (availableAgentIds.length === 0 || availableAgentIds.includes(rawSelected))
      ? rawSelected
      : undefined;
    const rememberedProjectId = prefs?.lastChatScope.kind === 'project' ? prefs.lastChatScope.projectId : undefined;
    if (rememberedProjectId) {
      let project: XopcProject | undefined;
      let unavailable = false;
      try {
        project = await this.draftProject(rememberedProjectId);
        unavailable = !!project && (project.id !== rememberedProjectId || project.status === 'archived');
      } catch (error) {
        unavailable = error instanceof XopcHttpError && error.status === 404;
      }
      if (!unavailable) {
        const resolvedAgent = resolveNewSessionAgentId(
          { kind: 'remember-last' },
          explicitAgentId,
          { projectDefaultAgentId: project?.defaultAgentId, selectedAgentId: validSelected, defaultAgentId },
        );
        const resolvedMode = project?.workspaceRoot?.trim() ? 'local_checkout' : undefined;
        const id = await this.create(rememberedProjectId, resolvedAgent, resolvedMode, agentSetupLanguage, true);
        if (!agentSetupLanguage) await this.rememberSessionContext(resolvedAgent, rememberedProjectId);
        return id;
      }
      if (gatewayId) await newSessionPreferences.rememberLastChatScope(gatewayId, null);
    }
    const resolvedAgent = resolveNewSessionAgentId(
      { kind: 'none' },
      explicitAgentId,
      { selectedAgentId: validSelected, defaultAgentId },
    );
    const id = await this.create(undefined, resolvedAgent, undefined, agentSetupLanguage, true);
    if (!agentSetupLanguage) {
      await this.rememberSessionContext(resolvedAgent, null);
    }
    return id;
  }

  async rememberSessionContext(agentId?: string, projectId?: string | null): Promise<void> {
    const gatewayId = gatewaySession.currentProfile()?.gatewayId;
    if (!gatewayId) return;
    if (agentId && agentId.trim()) {
      await newSessionPreferences.rememberSelectedAgent(gatewayId, agentId);
    }
    if (projectId !== undefined) {
      await newSessionPreferences.rememberLastChatScope(gatewayId, projectId);
    }
  }
  async handoff(
    conversationId: string,
    targetAgentId: string,
    confirmRestrictedContext: boolean = true,
  ): Promise<XopcSessionHandoffResponse> {
    const body: XopcSessionHandoffRequest = {
      targetAgentId: targetAgentId.trim(),
      confirmRestrictedContext,
    };
    const result = JSON.parse(await gatewaySession.request(
      '/api/sessions/' + encodeURIComponent(conversationId) + '/handoff',
      'POST',
      JSON.stringify(body),
    )) as XopcSessionHandoffResponse;
    if (!result.ok || !result.conversationId) {
      throw new Error('HANDOFF_FAILED');
    }
    return result;
  }
  async draft(id: string): Promise<XopcLocalSession | undefined> { return localSessionStore.read(id); }
  async pendingInput(id: string): Promise<XopcSessionCommand | undefined> {
    return await localSessionStore.readCommand(id, localSessionStore.scope()) ?? (await this.draft(id))?.command;
  }
  async reconcile(id: string): Promise<void> {
    const scope = localSessionStore.scope();
    const connection = gatewaySession.connectionRevision();
    const draft = await this.draft(id);
    const pending = await localSessionStore.readCommand(id, scope);
    const commandId = pending?.clientMessageId ?? draft?.command?.clientMessageId ?? draft?.materialization?.commandId;
    if (!commandId) return;
    gatewaySession.assertConnection(connection);
    try {
      const result = JSON.parse(await gatewaySession.request('/api/sessions/' + encodeURIComponent(id)
        + '/input-receipts/' + encodeURIComponent(commandId))) as XopcPayload<XopcSessionCommandResult>;
      gatewaySession.assertConnection(connection);
      if (result.payload?.receipt.conversationId !== id || result.payload.receipt.clientMessageId !== commandId) throw new Error('INVALID_INPUT_RECEIPT');
      if (draft?.materialization && result.payload.receipt.lifecycle !== 'ready') return;
      await localSessionStore.clearCommand(id, scope);
      await localSessionStore.remove(id, scope);
    } catch (error) {
      if (error instanceof XopcHttpError && error.status === 404) return;
      throw error as Error;
    }
  }
  async materialize(id: string, purpose: string): Promise<void> {
    const scope = localSessionStore.scope();
    const connection = gatewaySession.connectionRevision();
    await this.reconcile(id);
    gatewaySession.assertConnection(connection);
    const draft = await this.draft(id);
    if (!draft) return;
    if (draft.command) throw new Error('FIRST_INPUT_PENDING');
    if (!draft.creation.model) throw new Error('SELECT_MODEL_FIRST');
    draft.materialization ??= { commandId: this.uuid(), purpose };
    await localSessionStore.save(draft, scope);
    gatewaySession.assertConnection(connection);
    const body: XopcMaterializeCommand = { commandId: draft.materialization.commandId,
      purpose: draft.materialization.purpose, creation: draft.creation };
    let raw: string;
    try {
      raw = await gatewaySession.request('/api/sessions/' + encodeURIComponent(id) + '/materialize', 'POST', JSON.stringify(body));
    } catch (error) {
      if (this.rejected(error as Error)) { draft.materialization = undefined; await localSessionStore.save(draft, scope); }
      throw error as Error;
    }
    const result = JSON.parse(raw) as XopcPayload<XopcSessionCommandResult>;
    gatewaySession.assertConnection(connection);
    if (result.payload?.receipt.conversationId !== id || result.payload.receipt.clientMessageId !== body.commandId) throw new Error('INVALID_INPUT_RECEIPT');
    if (result.payload.receipt.lifecycle !== 'ready') throw new Error('SESSION_PREPARING');
    await localSessionStore.remove(id, scope);
  }
  async history(id: string, before: string = '', transcriptId: string = '', syncToken: string = ''): Promise<XopcHistory> {
    const connection = gatewaySession.connectionRevision();
    await this.reconcile(id);
    gatewaySession.assertConnection(connection);
    const draft = await this.draft(id);
    gatewaySession.assertConnection(connection);
    if (draft) return {
      session: { key: id, agentId: draft.creation.agentId, projectId: draft.creation.projectId || undefined, messages: [] },
      pagination: { hasMore: false }, localDraft: true
    };
    const revision = chatHistoryCache.revision();
    const gatewayId = gatewaySession.currentProfile()?.gatewayId || '';
    if (before && transcriptId) {
      const cached = await chatHistoryCache.readPage(gatewayId, id, transcriptId, before);
      gatewaySession.assertConnection(connection);
      if (cached) return cached;
    }
    const query = before
      ? '&before=' + encodeURIComponent(before)
      : (syncToken ? '&syncToken=' + encodeURIComponent(syncToken) : '');
    const page = JSON.parse(await gatewaySession.request('/api/sessions/' + encodeURIComponent(id) + '/history?view=compact&limit=20'
      + query)) as XopcHistory;
    if (!before) { this.cachePage = page; this.cacheGatewayId = gatewayId; this.cacheRevision = revision; }
    else if (transcriptId && page.session?.transcriptId === transcriptId && revision === chatHistoryCache.revision()
      && gatewayId === gatewaySession.currentProfile()?.gatewayId) {
      await chatHistoryCache.writePage(gatewayId, id, transcriptId, before, page);
    }
    return page;
  }
  async cachedHistory(id: string): Promise<XopcHistory | undefined> {
    const revision = gatewaySession.connectionRevision();
    const page = await chatHistoryCache.read(gatewaySession.currentProfile()?.gatewayId || '', id);
    gatewaySession.assertConnection(revision);
    return page;
  }
  async rememberHistory(id: string, page: XopcHistory, source?: XopcHistory): Promise<void> {
    const tokenPage = source ?? page;
    if (tokenPage !== this.cachePage || this.cacheRevision !== chatHistoryCache.revision()
      || this.cacheGatewayId !== gatewaySession.currentProfile()?.gatewayId) return;
    await chatHistoryCache.write(this.cacheGatewayId, id, page);
  }
  async activeRun(id: string): Promise<XopcRun> {
    if (await this.draft(id)) return { active: false };
    const result = JSON.parse(await gatewaySession.request('/api/sessions/' + encodeURIComponent(id) + '/run')) as XopcPayload<XopcRun>;
    if (!result.payload || typeof result.payload.active !== 'boolean') throw new Error('INVALID_RUN');
    return result.payload;
  }
  async queued(): Promise<XopcQueuedInput[]> {
    return localSessionStore.queued(localSessionStore.scope());
  }

  async enqueue(item: XopcQueuedInput): Promise<void> {
    await localSessionStore.enqueue(item, localSessionStore.scope());
  }

  async removeQueued(item: XopcQueuedInput): Promise<void> {
    const scope = localSessionStore.scope();
    const pending = await localSessionStore.readCommand(item.conversationId, scope);
    if (pending?.clientMessageId === item.id) await localSessionStore.clearCommand(item.conversationId, scope);
    await localSessionStore.dequeue(item.id, scope);
  }

  async deliverQueued(item: XopcQueuedInput): Promise<string> {
    const scope = localSessionStore.scope();
    const revision = gatewaySession.connectionRevision();
    const id = item.conversationId;
    const draft = await this.draft(id);
    if (item.startsConversation ? !!item.taskId : (!item.transcriptId || !!draft)) throw new Error('SESSION_CHANGED');
    const pending = await localSessionStore.readCommand(id, scope);
    gatewaySession.assertConnection(revision);
    if (pending && (item.startsConversation ? pending.kind !== 'start' : pending.expectedTranscriptId !== item.transcriptId)) throw new Error('SESSION_CHANGED');
    if (pending && pending.clientMessageId !== item.id) throw new Error('INPUT_PENDING');
    if (item.attempted || pending) {
      try {
        const saved = JSON.parse(await gatewaySession.request('/api/sessions/' + encodeURIComponent(id)
          + '/input-receipts/' + encodeURIComponent(item.id))) as XopcPayload<XopcSessionCommandResult>;
        gatewaySession.assertConnection(revision);
        if (!saved.payload || saved.payload.receipt.conversationId !== id || saved.payload.receipt.clientMessageId !== item.id
          || !saved.payload.receipt.transcriptId || (!item.startsConversation && saved.payload.receipt.transcriptId !== item.transcriptId)) {
          throw new Error('INVALID_INPUT_RECEIPT');
        }
        if (item.startsConversation) await this.bindQueuedConversation(item, scope, saved.payload.receipt.transcriptId);
        if (pending) await localSessionStore.clearCommand(id, scope);
        await localSessionStore.dequeue(item.id, scope);
        return saved.payload.inputState.activeRunId ?? '';
      } catch (error) {
        if (!(error instanceof XopcHttpError) || error.status !== 404) throw error as Error;
      }
    }
    if (item.startsConversation) {
      if (!draft) throw new Error('SESSION_CHANGED');
      if (!draft.creation.model) {
        const catalog = await this.models(draft.creation.agentId);
        gatewaySession.assertConnection(revision);
        draft.creation.model = catalog.defaultId || (catalog.models ?? catalog.items ?? [])[0]?.id || '';
        if (!draft.creation.model) throw new Error('SELECT_MODEL_FIRST');
        await localSessionStore.save(draft, scope);
      }
    }
    item.attempted = true;
    await localSessionStore.updateQueued(item, scope);
    gatewaySession.assertConnection(revision);
    const wireReplyTo = toWireReplyTo(item.replyTo);
    const run = wireReplyTo
      ? await this.send(id, item.text, item.id, item.transcriptId, item.attachments, item.refs, item.taskId, item, wireReplyTo)
      : await this.send(id, item.text, item.id, item.transcriptId, item.attachments, item.refs, item.taskId, item);
    await localSessionStore.dequeue(item.id, scope);
    return run;
  }

  private async bindQueuedConversation(item: XopcQueuedInput, scope: string, transcript: string): Promise<void> {
    // Keep the first input until every dependent row has the accepted transcript.
    for (const next of await localSessionStore.queued(scope)) {
      if (next.id !== item.id && next.conversationId === item.conversationId && next.startsConversation) {
        next.startsConversation = false;
        next.transcriptId = transcript;
        await localSessionStore.updateQueued(next, scope);
      }
    }
    item.transcriptId = transcript;
    await localSessionStore.remove(item.conversationId, scope);
  }

  async retryQueued(item: XopcQueuedInput): Promise<void> {
    await localSessionStore.updateQueued(item, localSessionStore.scope());
  }

  async failQueued(item: XopcQueuedInput): Promise<void> {
    item.failed = true;
    await localSessionStore.updateQueued(item, localSessionStore.scope());
  }

  async send(id: string, content: string, clientMessageId: string, transcriptId?: string, attachments: XopcChatAttachment[] = [], refs: XopcContextRef[] = [], taskId: string = '', queued?: XopcQueuedInput, replyTo?: XopcMessageReplyToInput): Promise<string> {
    const scope = localSessionStore.scope();
    const connection = gatewaySession.connectionRevision();
    const draft = await this.draft(id);
    gatewaySession.assertConnection(connection);
    if ((taskId && draft) || (queued && !!draft !== !!queued.startsConversation)) throw new Error('SESSION_CHANGED');
    const normalizedReplyTo = replyTo && (replyTo.messageId || replyTo.clientMessageId) ? replyTo : undefined;
    const input: XopcSessionInputContent = { content, attachments: attachments.length ? attachments.map((item: XopcChatAttachment): XopcInputAttachment => ({
      type: item.type, name: item.name, mimeType: item.mimeType, size: item.size, data: item.data,
      workspaceRelativePath: item.workspaceRelativePath, uri: item.uri, durationSeconds: item.duration
    })) : undefined,
      contextRefs: refs.length ? refs.map((ref: XopcContextRef): XopcContextRef => ({ kind: ref.kind, sourceId: ref.sourceId, expectedVersion: ref.expectedVersion })) : undefined,
      replyTo: normalizedReplyTo };
    let body: XopcSessionCommand;
    const pending = await localSessionStore.readCommand(id, scope);
    gatewaySession.assertConnection(connection);
    let usedCachedAppendConfig = false;
    if (pending) {
      input.interactionCapabilities = pending.input.interactionCapabilities;
      if (pending.clientMessageId !== clientMessageId || JSON.stringify(pending.input) !== JSON.stringify(input)) throw new Error('INPUT_PENDING');
      body = pending;
    } else if (draft) {
      input.interactionCapabilities = draft.command ? draft.command.input.interactionCapabilities : (realtimeClient.supportsClarificationV2() ? { clarificationVersions: [1, 2] } : undefined);
      if (draft.materialization) throw new Error('SESSION_PREPARING');
      if (draft.command && (draft.command.clientMessageId !== clientMessageId || JSON.stringify(draft.command.input) !== JSON.stringify(input))) throw new Error('FIRST_INPUT_PENDING');
      body = draft.command ?? { kind: 'start', clientMessageId, creation: draft.creation, input };
      if (!draft.creation.model) throw new Error('SELECT_MODEL_FIRST');
      draft.command = body;
      await localSessionStore.save(draft, scope);
    } else {
      if (realtimeClient.supportsClarificationV2()) input.interactionCapabilities = { clarificationVersions: [1, 2] };
      const cached = this.appendConfigCache.get(this.appendConfigCacheKey(id));
      let resolvedTranscript = transcriptId;
      let resolvedConfigVersion: number | undefined;
      if (cached && (!resolvedTranscript || cached.transcriptId === resolvedTranscript)) {
        resolvedTranscript = cached.transcriptId;
        resolvedConfigVersion = cached.configVersion;
        usedCachedAppendConfig = true;
      } else {
        const config = await this.config(id);
        if (!resolvedTranscript) resolvedTranscript = config.transcriptId;
        if (!resolvedTranscript) resolvedTranscript = (await this.history(id)).session.transcriptId;
        resolvedConfigVersion = config.configVersion;
        this.rememberAppendConfig(id, resolvedTranscript, resolvedConfigVersion);
      }
      if (!resolvedTranscript || resolvedConfigVersion === undefined) throw new Error('SESSION_IDENTITY_UNAVAILABLE');
      body = { kind: 'append', clientMessageId, expectedTranscriptId: resolvedTranscript,
        configVersion: resolvedConfigVersion, delivery: 'steer', interrupt: false, input };
    }
    gatewaySession.assertConnection(connection);
    await localSessionStore.saveCommand(id, body, scope);
    gatewaySession.assertConnection(connection);
    let raw: string;
    try {
      raw = await this.submitInput(id, body, connection, taskId);
    } catch (error) {
      if (usedCachedAppendConfig && error instanceof XopcHttpError && error.status === 409) {
        this.invalidateAppendConfig(id);
        await localSessionStore.clearCommand(id, scope);
        const freshConfig = await this.config(id);
        let freshTranscript = transcriptId || freshConfig.transcriptId;
        if (!freshTranscript) freshTranscript = (await this.history(id)).session.transcriptId;
        if (!freshTranscript || freshConfig.configVersion === undefined) throw new Error('SESSION_IDENTITY_UNAVAILABLE');
        this.rememberAppendConfig(id, freshTranscript, freshConfig.configVersion);
        body = { kind: 'append', clientMessageId, expectedTranscriptId: freshTranscript,
          configVersion: freshConfig.configVersion, delivery: 'steer', interrupt: false, input };
        gatewaySession.assertConnection(connection);
        await localSessionStore.saveCommand(id, body, scope);
        gatewaySession.assertConnection(connection);
        try {
          raw = await this.submitInput(id, body, connection, taskId);
        } catch (retryError) {
          if (this.rejected(retryError as Error)) {
            await localSessionStore.clearCommand(id, scope);
          }
          throw retryError as Error;
        }
      } else {
        if (this.rejected(error as Error)) {
          this.invalidateAppendConfig(id);
          await localSessionStore.clearCommand(id, scope);
          if (draft) { draft.command = undefined; await localSessionStore.save(draft, scope); }
        }
        throw error as Error;
      }
    }
    const result = JSON.parse(raw) as XopcPayload<XopcSessionCommandResult>;
    gatewaySession.assertConnection(connection);
    if (!result.payload?.inputState || result.payload.receipt.conversationId !== id
      || result.payload.receipt.clientMessageId !== body.clientMessageId) throw new Error('INVALID_INPUT_RESPONSE');
    if (result.payload.receipt.transcriptId !== result.payload.session.transcriptId ||
      (body.expectedTranscriptId && body.expectedTranscriptId !== result.payload.receipt.transcriptId)) throw new Error('SESSION_CHANGED');
    if (queued?.startsConversation) await this.bindQueuedConversation(queued, scope, result.payload.receipt.transcriptId);
    await localSessionStore.clearCommand(id, scope);
    if (draft && !queued) await localSessionStore.remove(id, scope);
    return result.payload.inputState.activeRunId ?? '';
  }
  uuid(): string { return this.crypto.uuid(); }
  async models(agentId: string): Promise<XopcChatModels> {
    const result = JSON.parse(await gatewaySession.request('/api/models' + (agentId ? '?agentId=' + encodeURIComponent(agentId) : ''))) as XopcPayload<XopcChatModels>;
    if (!result.payload || !Array.isArray(result.payload.models ?? result.payload.items)) throw new Error('INVALID_MODELS');
    return result.payload;
  }
  async agents(locale: string = ''): Promise<XopcChatAgents> {
    const path = locale ? '/api/agents?locale=' + encodeURIComponent(locale) : '/api/agents';
    const result = JSON.parse(await gatewaySession.request(path)) as XopcPayload<XopcChatAgents>;
    if (!Array.isArray(result.payload?.agents)) throw new Error('INVALID_AGENTS');
    return result.payload;
  }
  async config(id: string): Promise<XopcAgentConfig> {
    const draft = await this.draft(id);
    if (draft) return { model: draft.creation.model, thinkingLevel: draft.creation.thinkingLevel,
      serviceTier: draft.creation.serviceTier,
      workingDirectoryLocked: true, effectiveWorkspacePath: '' };
    const result = JSON.parse(await gatewaySession.request('/api/sessions/' + encodeURIComponent(id) + '/agent-config')) as XopcPayload<XopcAgentConfig>;
    if (!result.payload) throw new Error('INVALID_AGENT_CONFIG');
    this.rememberAppendConfig(id, result.payload.transcriptId, result.payload.configVersion);
    return result.payload;
  }
  async setModel(id: string, model: string, thinkingLevel?: string, configVersion?: number): Promise<XopcAgentConfig | undefined> {
    const scope = localSessionStore.scope();
    const connection = gatewaySession.connectionRevision();
    const draft = await this.draft(id);
    gatewaySession.assertConnection(connection);
    if (draft) {
      if (draft.command || draft.materialization) throw new Error('FIRST_INPUT_PENDING');
      draft.creation.model = model;
      if (thinkingLevel !== undefined) draft.creation.thinkingLevel = thinkingLevel;
      await localSessionStore.save(draft, scope); return;
    }
    const body: XopcAgentConfig = { model, thinkingLevel, configVersion };
    const result = JSON.parse(await gatewaySession.request('/api/sessions/' + encodeURIComponent(id) + '/agent-config',
      'PATCH', JSON.stringify(body))) as XopcPayload<XopcAgentConfig>;
    gatewaySession.assertConnection(connection);
    if (!result.payload) throw new Error('INVALID_AGENT_CONFIG');
    this.invalidateAppendConfig(id);
    this.rememberAppendConfig(id, result.payload.transcriptId, result.payload.configVersion);
    return result.payload;
  }
  async setServiceTier(id: string, serviceTier: string): Promise<XopcAgentConfig | undefined> {
    const normalized = serviceTier.trim() || 'default';
    const scope = localSessionStore.scope();
    const connection = gatewaySession.connectionRevision();
    const draft = await this.draft(id);
    gatewaySession.assertConnection(connection);
    if (draft) {
      if (draft.command || draft.materialization) throw new Error('FIRST_INPUT_PENDING');
      draft.creation.serviceTier = normalized;
      await localSessionStore.save(draft, scope);
      return { model: draft.creation.model, thinkingLevel: draft.creation.thinkingLevel, serviceTier: normalized };
    }
    const body: XopcAgentConfig = { serviceTier: normalized };
    const result = JSON.parse(await gatewaySession.request('/api/sessions/' + encodeURIComponent(id) + '/agent-config',
      'PATCH', JSON.stringify(body))) as XopcPayload<XopcAgentConfig>;
    gatewaySession.assertConnection(connection);
    if (!result.payload) throw new Error('INVALID_AGENT_CONFIG');
    this.invalidateAppendConfig(id);
    this.rememberAppendConfig(id, result.payload.transcriptId, result.payload.configVersion);
    return result.payload;
  }
  async interactionPolicy(id: string): Promise<XopcSessionInteractionPolicyPayload> {
    const connection = gatewaySession.connectionRevision();
    const result = JSON.parse(
      await gatewaySession.request('/api/sessions/' + encodeURIComponent(id) + '/interaction-policy'),
    ) as XopcPayload<XopcSessionInteractionPolicyPayload>;
    gatewaySession.assertConnection(connection);
    if (!result.payload) throw new Error('INVALID_INTERACTION_POLICY');
    return result.payload;
  }
  async updateInteractionPolicy(
    id: string,
    patch: XopcSessionInteractionPolicyPatch,
  ): Promise<XopcSessionInteractionPolicyPayload> {
    const connection = gatewaySession.connectionRevision();
    const result = JSON.parse(
      await gatewaySession.request(
        '/api/sessions/' + encodeURIComponent(id) + '/interaction-policy',
        'PATCH',
        JSON.stringify(patch),
      ),
    ) as XopcPayload<XopcSessionInteractionPolicyPayload>;
    gatewaySession.assertConnection(connection);
    if (!result.payload) throw new Error('INVALID_INTERACTION_POLICY');
    return result.payload;
  }
  async revokeApprovalGrant(id: string, grantId: string): Promise<XopcSessionApprovalGrant[]> {
    const connection = gatewaySession.connectionRevision();
    const draft = await this.draft(id);
    gatewaySession.assertConnection(connection);
    if (draft) return [];
    const result = JSON.parse(
      await gatewaySession.request(
        '/api/sessions/' + encodeURIComponent(id) + '/approvals/' + encodeURIComponent(grantId),
        'DELETE',
      ),
    ) as XopcPayload<XopcSessionApprovalRevokePayload>;
    gatewaySession.assertConnection(connection);
    return Array.isArray(result.payload?.grants) ? result.payload!.grants : [];
  }
  async rememberModel(agentId: string, model: string, thinkingLevel?: string): Promise<void> {
    const gatewayId = gatewaySession.currentProfile()?.gatewayId;
    if (gatewayId && agentId) {
      await newSessionPreferences.rememberAgentModel(gatewayId, agentId, model, thinkingLevel);
      if (typeof this.store.write === 'function') {
        const config: XopcAgentConfig = { model, thinkingLevel };
        await this.store.write('chat-model.' + gatewayId + '.' + agentId, JSON.stringify(config));
      }
    }
  }
  async inputState(id: string): Promise<XopcInputState> {
    const draft = await this.draft(id);
    if (draft && !draft.materialization) return { conversationId: id };
    const result = JSON.parse(await gatewaySession.request('/api/sessions/' + encodeURIComponent(id) + '/input-state')) as XopcPayload<XopcInputState>;
    if (result.payload?.conversationId !== id) throw new Error('INVALID_INPUT_STATE');
    return result.payload;
  }
  async nextTurnSuggestion(id: string, locale: string): Promise<XopcNextTurnSuggestionResponse> {
    const path = '/api/sessions/' + encodeURIComponent(id) + '/next-turn-suggestion?locale=' + encodeURIComponent(locale);
    return JSON.parse(await gatewaySession.request(path)) as XopcNextTurnSuggestionResponse;
  }

  async retryPreparation(id: string, operationId: string, revision: number, executionMode?: string): Promise<void> {
    const body: XopcPreparationRetry = { operationId, expectedRevision: revision,
      idempotencyKey: operationId + ':' + revision.toString(), executionMode };
    await gatewaySession.request('/api/sessions/' + encodeURIComponent(id) + '/preparation/retry', 'POST', JSON.stringify(body));
  }
  async replaceLatest(id: string, turnId: string, content: string, attachments: XopcChatAttachment[], refs: XopcContextRef[]): Promise<string> {
    const connection = gatewaySession.connectionRevision();
    const config = await this.config(id);
    gatewaySession.assertConnection(connection);
    const body: XopcReplaceTurnCommand = { clientMessageId: this.uuid(), content, delivery: 'next', origin: realtimeClient.turnClaim(),
      configVersion: config.configVersion,
      attachments: attachments.length ? attachments.map((item: XopcChatAttachment): XopcInputAttachment => ({
        type: item.type, name: item.name, mimeType: item.mimeType, size: item.size, data: item.data,
        workspaceRelativePath: item.workspaceRelativePath, uri: item.uri, durationSeconds: item.duration
      })) : undefined,
      contextRefs: refs.length ? refs.map((ref: XopcContextRef): XopcContextRef => ({
        kind: ref.kind, sourceId: ref.sourceId, expectedVersion: ref.expectedVersion
      })) : undefined };
    const path = '/api/sessions/' + encodeURIComponent(id) + '/turns/' + encodeURIComponent(turnId) + '/replace';
    const result = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as XopcPayload<XopcInputResult>;
    gatewaySession.assertConnection(connection);
    if (!result.payload?.state) throw new Error('INVALID_INPUT_RESPONSE');
    return result.payload.state.activeRunId ?? '';
  }
  async abort(runId: string): Promise<boolean> {
    const body: XopcAbort = { runId };
    const raw = await gatewaySession.request('/api/agent/abort', 'POST', JSON.stringify(body));
    try {
      const parsed = JSON.parse(raw) as XopcPayload<XopcAbortResult>;
      return parsed.payload?.idle !== false;
    } catch (_) {
      return true;
    }
  }
  private removeCachedRecent(id: string): void {
    const profile = gatewaySession.currentProfile();
    if (!profile) return;
    const page = chatSessionCache.peek(profile.gatewayId, profile.deviceId);
    if (!page) return;
    const items = page.items.filter((row: XopcSessionItem): boolean => row.key !== id);
    if (items.length === page.items.length) return;
    recentLoad = undefined;
    void chatSessionCache.write(profile.gatewayId, profile.deviceId,
      { items, total: Math.max(0, page.total - 1), hasMore: page.hasMore }).catch((): void => {});
  }

  async listSecretRequests(conversationId: string): Promise<XopcSecretRequestView[]> {
    if (!conversationId || await this.draft(conversationId)) return [];
    const connection = gatewaySession.connectionRevision();
    const result = JSON.parse(await gatewaySession.request(
      '/api/sessions/' + encodeURIComponent(conversationId) + '/secret-requests',
    )) as XopcSecretRequestsListResponse;
    gatewaySession.assertConnection(connection);
    if (!result || !Array.isArray(result.requests)) throw new Error('INVALID_SECRET_REQUESTS');
    return result.requests;
  }
  async respondToSecretRequest(requestId: string, submission: XopcSecretSubmission): Promise<XopcSecretRequestView> {
    const connection = gatewaySession.connectionRevision();
    const raw = await gatewaySession.request(
      '/api/secret-requests/' + encodeURIComponent(requestId) + '/responses',
      'POST',
      JSON.stringify(submission),
    );
    gatewaySession.assertConnection(connection);
    const result = JSON.parse(raw) as XopcSecretRequestResponseResult;
    if (!result.ok || !result.request) {
      throw new Error(result.error?.message || 'INVALID_SECRET_RESPONSE');
    }
    return result.request;
  }

  private async postBrowserInteraction<T>(
    path: string,
    body?: string,
    idempotencyKey: string = '',
  ): Promise<T> {
    const connection = gatewaySession.connectionRevision();
    let raw: string;
    try {
      raw = await gatewaySession.request(path, 'POST', body ?? '', idempotencyKey);
    } catch (error) {
      const parsedErr = parseBrowserInteractionApiError(error as Error);
      if (parsedErr) throw parsedErr;
      throw error as Error;
    }
    gatewaySession.assertConnection(connection);
    const envelope = JSON.parse(raw) as XopcBrowserInteractionEnvelope<T>;
    if (!envelope.ok || envelope.payload === undefined) {
      let code = typeof envelope.code === 'string' ? envelope.code : '';
      let message = '';
      if (typeof envelope.error === 'string') {
        message = envelope.error;
      } else if (envelope.error && typeof envelope.error === 'object') {
        if (!code && typeof envelope.error.code === 'string') code = envelope.error.code;
        if (typeof envelope.error.message === 'string') message = envelope.error.message;
      }
      throw new XopcBrowserInteractionApiError(
        code || 'REQUEST_FAILED',
        message || 'BROWSER_INTERACTION_FAILED',
        0,
        envelope.fieldKey,
      );
    }
    return envelope.payload;
  }

  async listBrowserInteractions(conversationId: string): Promise<XopcBrowserInteractionsPayload> {
    if (!conversationId || await this.draft(conversationId)) {
      return { inputForms: [], takeovers: [] };
    }
    const connection = gatewaySession.connectionRevision();
    const raw = await gatewaySession.request(
      '/api/browser/conversations/' + encodeURIComponent(conversationId) + '/interactions',
    );
    gatewaySession.assertConnection(connection);
    const envelope = JSON.parse(raw) as XopcBrowserInteractionEnvelope<XopcBrowserInteractionsPayload>;
    if (!envelope.ok || !envelope.payload) {
      return { inputForms: [], takeovers: [] };
    }
    return {
      inputForms: Array.isArray(envelope.payload.inputForms) ? envelope.payload.inputForms : [],
      takeovers: Array.isArray(envelope.payload.takeovers) ? envelope.payload.takeovers : [],
    };
  }

  async peekBrowserInputForm(formId: string): Promise<XopcBrowserInputFormStartData> {
    return this.postBrowserInteraction<XopcBrowserInputFormStartData>(
      '/api/browser/input-forms/' + encodeURIComponent(formId) + '/peek',
    );
  }

  async startBrowserInputForm(formId: string): Promise<XopcBrowserInputFormStartData> {
    return this.postBrowserInteraction<XopcBrowserInputFormStartData>(
      '/api/browser/input-forms/' + encodeURIComponent(formId) + '/start',
    );
  }

  async stageBrowserInputFormPage(
    formId: string,
    pageId: string,
    values: Record<string, string>,
    saveToVault?: boolean,
  ): Promise<XopcBrowserInputStageResponse> {
    const body: XopcBrowserInputStageBody = { pageId, values };
    if (saveToVault !== undefined) body.saveToVault = saveToVault;
    return this.postBrowserInteraction<XopcBrowserInputStageResponse>(
      '/api/browser/input-forms/' + encodeURIComponent(formId) + '/stage',
      JSON.stringify(body),
    );
  }

  async submitBrowserInputForm(
    formId: string,
    payload: XopcBrowserInputSubmitPayload,
    idempotencyKey: string = generateUuidV4(),
  ): Promise<XopcBrowserInputSubmitResponse> {
    return this.postBrowserInteraction<XopcBrowserInputSubmitResponse>(
      '/api/browser/input-forms/' + encodeURIComponent(formId) + '/submit',
      JSON.stringify(payload),
      idempotencyKey,
    );
  }

  async openBrowserTakeover(
    assistanceId: string,
    conversationId: string,
    clientId?: string,
    autoAcquireControl: boolean = true,
  ): Promise<XopcBrowserTakeoverOpenResponse> {
    const body: XopcBrowserTakeoverOpenBody = { conversationId, autoAcquireControl };
    if (clientId) body.clientId = clientId;
    return this.postBrowserInteraction<XopcBrowserTakeoverOpenResponse>(
      '/api/browser/takeover/' + encodeURIComponent(assistanceId) + '/open',
      JSON.stringify(body),
    );
  }

  async dismissBrowserTakeover(
    assistanceId: string,
    conversationId: string,
    clientId?: string,
  ): Promise<XopcBrowserTakeoverDismissResponse> {
    const body: XopcBrowserTakeoverActionBody = { conversationId };
    if (clientId) body.clientId = clientId;
    return this.postBrowserInteraction<XopcBrowserTakeoverDismissResponse>(
      '/api/browser/takeover/' + encodeURIComponent(assistanceId) + '/dismiss',
      JSON.stringify(body),
    );
  }

  async completeBrowserTakeover(
    assistanceId: string,
    conversationId: string,
    clientId?: string,
  ): Promise<XopcBrowserTakeoverCompleteResponse> {
    const body: XopcBrowserTakeoverActionBody = { conversationId };
    if (clientId) body.clientId = clientId;
    return this.postBrowserInteraction<XopcBrowserTakeoverCompleteResponse>(
      '/api/browser/takeover/' + encodeURIComponent(assistanceId) + '/complete',
      JSON.stringify(body),
    );
  }
  async rename(id: string, name: string): Promise<void> {
    const body: XopcRename = { name };
    const connection = gatewaySession.connectionRevision();
    await gatewaySession.request('/api/sessions/' + encodeURIComponent(id) + '/rename', 'POST', JSON.stringify(body));
    gatewaySession.assertConnection(connection);
    recentLoad = undefined;
  }
  async action(id: string, action: string): Promise<void> {
    if (!['pin', 'unpin', 'archive', 'unarchive', 'reset', 'delete'].includes(action)) throw new Error('INVALID_ACTION');
    const gatewayId = gatewaySession.currentProfile()?.gatewayId || '';
    const connection = gatewaySession.connectionRevision();
    if (gatewayId && action === 'reset') await chatHistoryCache.remove(gatewayId, id);
    const path = '/api/sessions/' + encodeURIComponent(id);
    gatewaySession.assertConnection(connection);
    try {
      const raw = await gatewaySession.request(action === 'delete' ? path : path + '/' + action,
        action === 'delete' ? 'DELETE' : 'POST', action === 'delete' ? '' : '{}');
      gatewaySession.assertConnection(connection);
      if (action === 'delete' && (JSON.parse(raw) as XopcConversationDeleteResponse).deleted !== true) {
        throw new Error('DELETE_FAILED');
      }
      if (action === 'pin' || action === 'unpin' || action === 'delete' || action === 'unarchive') recentLoad = undefined;
      if (action === 'delete' || action === 'archive' || action === 'reset') this.removeCachedRecent(id);
    } finally {
      if (gatewayId && action === 'delete') {
        void chatHistoryCache.remove(gatewayId, id).catch((): void => {});
      }
      if (gatewayId && action === 'reset') await chatHistoryCache.remove(gatewayId, id);
    }
  }
}
