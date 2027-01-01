import { XopcChatRepository } from '../repository/chatRepository';
import { realtimeClient } from '../service/realtimeClient';
import { gatewaySession } from '../service/gatewaySession';
import {
  XopcQueuedInput, XopcAgentReaction, XopcChatRow, XopcStreamEvent, XopcChatAttachment, XopcContextRef, XopcInputState,
  XopcHistoryMedia, XopcMessage, XopcHistory, XopcStreamPayload, XopcNextTurnSuggestion,
  XopcSessionHandoffFromMeta, XopcSessionHandoffLinkMeta, XopcSecretRequestView, XopcSecretSubmission,
  XopcSecretStreamPayload, XopcComposerReplyTarget, extractSecretRequestErrorMessage, sanitizeSecretRequestView, upsertSecretRequest,
  streamErrorMessage, streamUserMessage, streamUserMessageText, streamUserMessageRawMedia
} from '../model/chat';
import {
  XopcBrowserInputFormStartData,
  XopcBrowserInputFormView,
  XopcBrowserInputStageResponse,
  XopcBrowserInputSubmitPayload,
  XopcBrowserInputSubmitResponse,
  XopcBrowserTakeoverView,
  isActiveBrowserTakeoverPhase,
  upsertBrowserInputForm,
  upsertBrowserTakeover,
} from '../model/browserInteraction';
import { normalizeMessageReplyTo, toOptimisticReplyTo, toWireReplyTo } from '../common/swipeToReply';
import { dedupeChatHistory, chatHistoryOverlap } from '../common/chatHistory';
import { XopcEvent } from '../model/realtime';
import { SubscriptionSyncState, XopcSubscriptionState, XopcTransportState } from '../common/realtimeProtocol';
import { historyRows } from '../common/chatProtocol';
import { mergeAssistantRows, chatAnswerText, chatAttachments, refreshChatRow } from '../common/chatRichContent';
import { chatPresentationRows } from '../common/chatPresentation';
import { reduceChatStream } from '../common/chatStream';
import { XopcChatStreamBuffer } from '../common/chatStreamBuffer';
import { reduceChatSnapshotActivity } from '../common/chatLiveActivity';
import { XopcInputAttachment } from '../model/sessionCommand';
import { classifyUserError } from '../common/userErrorClassifier';
import { chatA2uiDeliveries, chatA2uiSurfaces, chatA2uiUpdate, mergeChatA2uiUpdates } from '../common/chatA2ui';
import { chatMcpAppSurfaces, chatPreviewSurfaces, hasRichUiContent, richUiDeliveries } from '../common/chatRichUi';

const CONNECTION_OFFLINE_NOTICE_DELAY_MS = 1500;
const CONNECTION_NOTICE_DELAY_MS = 3000;
const CONNECTION_RETRY_DELAY_MS = 12000;

interface XopcPendingChatSend {
  scope: string;
  conversationId: string;
  transcriptId?: string;
  row: XopcChatRow;
  attachments: XopcChatAttachment[];
  refs: XopcContextRef[];
  replyTo?: XopcComposerReplyTarget;
  durable?: XopcQueuedInput;
}

interface XopcChatHttpFailure { status?: number; }
interface XopcReactionPreference { enabled: boolean; }
interface XopcSecretRequestGatewayEvent { conversationId?: string; request?: XopcSecretRequestView; }

@ObservedV2
export class XopcChatViewModel {
  private static owner?: XopcChatViewModel;
  @Trace rows: XopcChatRow[] = [];
  @Trace selectedId: string = '';
  @Trace title: string = '';
  @Trace agentId: string = '';
  @Trace projectId: string = '';
  @Trace taskId: string = '';
  @Trace status: string = '';
  @Trace loading: boolean = false;
  @Trace cachedHistory: boolean = false;
  @Trace sending: boolean = false;
  @Trace stopping: boolean = false;
  @Trace error: string = '';
  @Trace connection: string = 'connecting';
  @Trace connectionNotice: string = '';
  @Trace connectionError: string = '';
  @Trace subscriptionSyncState: SubscriptionSyncState = 'empty';
  @Trace runId: string = '';
  @Trace settledRunStatus: string = '';
  @Trace liveReaction?: XopcAgentReaction;
  @Trace animatedReactionEntry: string = '';
  @Trace reactionsAvailable?: boolean;
  @Trace reactionsAllowed: boolean = true;
  private firstAnswerRun: string = '';
  @Trace streaming: string = '';
  @Trace thinking: string = '';
  @Trace tool: string = '';
  @Trace liveRow?: XopcChatRow;
  @Trace liveActivityRow?: XopcChatRow;
  @Trace localDraft: boolean = false;
  @Trace handoffFrom?: XopcSessionHandoffFromMeta;
  @Trace handoffs: XopcSessionHandoffLinkMeta[] = [];
  @Trace handoffSubmitting: boolean = false;
  @Trace secretRequests: XopcSecretRequestView[] = [];
  @Trace secretRequestBusy: boolean = false;
  @Trace secretRequestError: string = '';
  @Trace browserInputForms: XopcBrowserInputFormView[] = [];
  @Trace browserTakeovers: XopcBrowserTakeoverView[] = [];
  @Trace hasOlder: boolean = false;
  @Trace auxiliaryRevision: number = 0;
  @Trace suggestionRevision: number = 0;
  @Trace nextTurnSuggestion?: XopcNextTurnSuggestion;
  private suggestionGeneration: number = 0;
  private suggestionTimer: number = -1;
  private predictionScope: string = '';
  private consumedPrediction: string = '';
  @Trace musicJobsRevision: number = 0;
  private repository: XopcChatRepository;
  private creating: boolean = false;
  private inFlightSendsByConv: Map<string, number> = new Map<string, number>();
  private sendChainByConv: Map<string, Promise<void>> = new Map<string, Promise<void>>();
  private frozenSegments: Map<string, string> = new Map<string, string>();
  private selection: number = 0;

  private syncSendingForSelected(): void {
    this.sending = (this.inFlightSendsByConv.get(this.selectedId) || 0) > 0;
  }
  private historyRequest: number = 0;
  private secretSessionTopic: string = '';
  private secretRefreshRequest: number = 0;
  private browserInteractionsRefreshRequest: number = 0;

  get activeSecretRequest(): XopcSecretRequestView | undefined {
    return this.secretRequests.find((item: XopcSecretRequestView): boolean => item.status === 'pending');
  }

  get answeredSecretRequests(): XopcSecretRequestView[] {
    return this.secretRequests.filter((item: XopcSecretRequestView): boolean => item.status !== 'pending');
  }
  private historyMessages: XopcMessage[] = [];
  private outbox: Map<string, XopcPendingChatSend> = new Map<string, XopcPendingChatSend>();
  private olderPending: boolean = false;
  private prefetchKey: string = '';
  private prefetchedHistory?: Promise<XopcHistory | undefined>;
  @Trace transcriptId?: string;
  @Trace historyLastSeq: number = 0;
  private historySyncToken: string = '';
  private before: string = '';
  private snapshotMode: boolean = false;
  private refreshTimer: number = -1;
  private streamTimer: number = -1;
  private streamBuffer: XopcChatStreamBuffer = new XopcChatStreamBuffer();
  private onUnavailable?: (id: string) => void;
  private disposed: boolean = false;
  private recoveryRequest: number = 0;
  private queueTimer: number = -1;
  private syncRetryTimer: number = -1;
  private syncRetryDelay: number = 2000;
  private static delivering: boolean = false;
  private queueDelay: number = 1000;
  private recoverAfterLoad: boolean = false;
  private connectionNoticeTimer: number = -1;
  private hasNetworkHistory: boolean = false;
  private completedActivityRunId: string = '';
  private executionInputIds: Set<string> = new Set<string>();
  private executionAssistantIds: Set<string> = new Set<string>();

  constructor(repository: XopcChatRepository = new XopcChatRepository()) {
    this.repository = repository;
  }

  start(initialId: string, onUnavailable?: (id: string) => void, active: boolean = true): void {
    this.onUnavailable = onUnavailable;
    if (active) this.activate();
    void this.open(initialId);
  }

  activate(): void {
    if (this.disposed || XopcChatViewModel.owner === this) return;
    XopcChatViewModel.owner?.deactivate();
    XopcChatViewModel.owner = this;
    realtimeClient.onTransportState = (state: XopcTransportState): void => { this.updateTransportState(state); };
    realtimeClient.onEvent = (event: XopcEvent): boolean => { return this.event(event); };
    realtimeClient.onSubscriptionState = (subState: XopcSubscriptionState): void => {
      this.handleSubscriptionState(subState);
    };
    realtimeClient.onGap = (topic: string): void => {
      if (topic === 'sessions') {
        this.observeNextTurnSuggestion('');
        this.suggestionRevision++;
      }
      if (topic === 'sessions' || (this.runId && topic === 'run:' + this.runId)) {
        this.subscriptionSyncState = 'synchronizing';
      }
      if (this.selectedId && topic === 'session:' + this.selectedId) {
        void this.refreshSecretRequests();
        void this.refreshBrowserInteractions();
      }
      if (!this.loading) this.recover(topic === 'run:' + this.runId);
    };
    if (realtimeClient.currentTransportState().phase !== 'blocked') {
      realtimeClient.start();
    }
    this.updateTransportState(realtimeClient.currentTransportState(), false);
    realtimeClient.subscribe('gateway'); realtimeClient.subscribe('sessions');
    if (this.selectedId && !this.localDraft) this.trackSession(this.selectedId);
    if (this.selectedId && !this.loading) this.recover();
  }

  deactivate(): void {
    this.resetSyncRetry();
    clearTimeout(this.queueTimer); this.queueTimer = -1;
    this.flushStream();
    clearTimeout(this.refreshTimer); this.refreshTimer = -1;
    this.observeNextTurnSuggestion('');
    this.clearConnectionNotice();
    this.recoverAfterLoad = false;
    if (XopcChatViewModel.owner !== this) return;
    if (this.runId) realtimeClient.unsubscribe('run:' + this.runId);
    if (this.secretSessionTopic) {
      realtimeClient.unsubscribe(this.secretSessionTopic);
      this.secretSessionTopic = '';
    }
    realtimeClient.onTransportState = (_state: XopcTransportState): void => {};
    realtimeClient.onEvent = (_event: XopcEvent): boolean => false;
    realtimeClient.onSubscriptionState = (_state: XopcSubscriptionState): void => {};
    realtimeClient.onGap = (_topic: string): void => {};
    XopcChatViewModel.owner = undefined;
  }

  reconnect(): void {
    if (this.connectionNotice === 'retry') this.showConnectionProgress();
    realtimeClient.reconnect();
  }

  private updateTransportState(transport: XopcTransportState, recover: boolean = true): void {
    const state = this.mapTransportToConnection(transport);
    this.updateConnection(state, recover);
  }

  private mapTransportToConnection(transport: XopcTransportState): string {
    if (transport.phase === 'connected') return 'connected';
    if (transport.phase === 'offline') return 'network_offline';
    if (transport.phase === 'backoff') return 'reconnecting';
    if (transport.phase === 'connecting') {
      return transport.recovering || transport.attempt > 0 ? 'reconnecting' : 'connecting';
    }
    if (transport.phase === 'blocked') {
      if (transport.blockedReason === 'authentication') return 'unauthorized';
      if (transport.blockedReason === 'unsupported') {
        return transport.lastError === 'CLIENT_UPDATE_REQUIRED' ? 'client_update_required' : 'gateway_update_required';
      }
      return 'offline';
    }
    return 'offline';
  }

  private updateConnection(state: string, recover: boolean = true): void {
    const previous = this.connection;
    this.connection = state;
    if (state === 'connecting' || state === 'reconnecting' || state === 'network_offline') {
      if (typeof gatewaySession.isForeground === 'function' && !gatewaySession.isForeground()) {
        this.clearConnectionNotice();
        return;
      }
      if (previous === 'network_offline' && state === 'reconnecting' && this.connectionNotice) {
        this.showConnectionProgress();
      } else if (!this.connectionNotice && this.connectionNoticeTimer === -1) {
        const delayMs = state === 'network_offline' ? CONNECTION_OFFLINE_NOTICE_DELAY_MS : CONNECTION_NOTICE_DELAY_MS;
        this.connectionNoticeTimer = setTimeout((): void => { this.showConnectionProgress(delayMs); },
          delayMs);
      }
      return;
    }
    this.clearConnectionNotice();
    if (state === 'connected') this.wakeQueue();
    if (recover && state === 'connected' && this.selectedId) {
      if (this.loading) this.recoverAfterLoad = true;
      else this.recoverConnection();
    }
  }

  private recoverConnection(): void {
    if (this.error === this.connectionError) this.error = '';
    this.connectionError = '';
    void this.recover();
  }

  private showConnectionProgress(elapsed: number = 0): void {
    clearTimeout(this.connectionNoticeTimer);
    this.connectionNotice = 'progress';
    this.connectionNoticeTimer = setTimeout((): void => {
      this.connectionNoticeTimer = -1;
      this.connectionNotice = 'retry';
    }, CONNECTION_RETRY_DELAY_MS - elapsed);
  }

  private clearConnectionNotice(): void {
    clearTimeout(this.connectionNoticeTimer); this.connectionNoticeTimer = -1;
    this.connectionNotice = '';
  }

  private hasVisibleHistoryData(): boolean {
    return this.cachedHistory || this.hasNetworkHistory || this.rows.length > 0;
  }

  private handleSubscriptionState(subState: XopcSubscriptionState): void {
    const activeRunTopic = this.runId ? 'run:' + this.runId : '';
    const relevant = subState.topic === 'sessions'
      || subState.topic === 'gateway'
      || (!!activeRunTopic && subState.topic === activeRunTopic);
    if (!relevant) return;
    if (subState.syncState === 'synchronizing') {
      this.subscriptionSyncState = 'synchronizing';
      return;
    }
    if (subState.syncState === 'live') {
      if (!this.connectionError && !this.cachedHistory && (this.hasNetworkHistory || this.localDraft || subState.topic === activeRunTopic)) {
        this.subscriptionSyncState = 'live';
      }
      return;
    }
    if (subState.error) {
      this.subscriptionSyncState = this.hasVisibleHistoryData() ? 'cached' : 'empty';
      this.error = subState.error;
    }
  }

  private resetSyncRetry(): void {
    clearTimeout(this.syncRetryTimer);
    this.syncRetryTimer = -1;
    this.syncRetryDelay = 2000;
  }

  private scheduleSyncRetry(): void {
    if (!this.connectionError || this.disposed || this.connection !== 'connected' || !this.selectedId
      || XopcChatViewModel.owner !== this || this.syncRetryTimer !== -1) return;
    this.syncRetryTimer = setTimeout((): void => {
      this.syncRetryTimer = -1;
      if (!this.connectionError || this.disposed || this.connection !== 'connected' || XopcChatViewModel.owner !== this) return;
      if (this.loading || this.sending) { this.scheduleSyncRetry(); return; }
      this.syncRetryDelay = Math.min(15000, this.syncRetryDelay * 2);
      void this.recover();
    }, this.syncRetryDelay);
  }

  private setSyncError(raw: string): void {
    this.connectionError = classifyUserError(raw) === 'offline' || /^HTTP_50[234]$/.test(raw) ? raw : '';
    this.error = raw;
    this.scheduleSyncRetry();
    this.subscriptionSyncState = this.hasVisibleHistoryData() ? 'cached' : 'empty';
  }

  private finishLoading(): void {
    this.loading = false;
    this.wakeQueue();
    const recover = this.recoverAfterLoad;
    this.recoverAfterLoad = false;
    if (recover && this.connection === 'connected' && this.connectionError && this.error === this.connectionError) {
      this.recoverConnection();
    }
  }

  resume(): void {
    if (this.disposed) return;
    const owned = XopcChatViewModel.owner === this;
    this.activate();
    if (realtimeClient.currentTransportState().phase !== 'blocked') {
      realtimeClient.start();
    }
    if (owned && this.selectedId && !this.loading) this.recover();
  }

  pause(): void { this.flushStream(); clearTimeout(this.refreshTimer); this.refreshTimer = -1; }

  dispose(): void {
    this.prefetchKey = ''; this.prefetchedHistory = undefined;
    this.deactivate(); this.disposed = true;
    this.selection++; clearTimeout(this.refreshTimer);
  }

  async create(agentId: string = this.agentId, projectId: string | null = this.projectId || null, executionMode?: string,
    onCreated?: (id: string) => void): Promise<void> {
    if (this.creating || this.handoffSubmitting || this.sending || this.disposed) return;
    this.creating = true;
    const selection = this.selection;
    try {
      const id = await this.repository.create(projectId, agentId || undefined, executionMode);
      if (this.disposed || selection !== this.selection || this.sending) return;
      onCreated?.(id);
      await this.open(id);
    } catch (error) { if (!this.disposed && selection === this.selection) this.error = (error as Error).message; }
    finally { this.creating = false; }
  }

  async handoff(targetAgentId: string, onCreated?: (id: string) => void): Promise<boolean> {
    if (this.creating || this.loading || this.sending || this.handoffSubmitting || this.disposed || !this.selectedId || this.localDraft) {
      return false;
    }
    this.handoffSubmitting = true;
    const selection = this.selection;
    const sourceId = this.selectedId;
    try {
      const result = await this.repository.handoff(sourceId, targetAgentId, true);
      if (this.disposed || selection !== this.selection) return false;
      this.handoffSubmitting = false;
      onCreated?.(result.conversationId);
      await this.open(result.conversationId);
      return true;
    } catch (error) {
      if (!this.disposed && selection === this.selection) {
        this.error = (error as Error).message;
      }
      return false;
    } finally {
      if (!this.disposed && selection === this.selection) {
        this.handoffSubmitting = false;
      }
    }
  }

  async open(id: string): Promise<void> {
    this.flushStream();
    if (this.sending || this.disposed || !id) return;
    clearTimeout(this.refreshTimer); this.refreshTimer = -1;
    this.prefetchKey = ''; this.prefetchedHistory = undefined;
    if (this.runId && XopcChatViewModel.owner === this) realtimeClient.unsubscribe('run:' + this.runId);
    if (this.secretSessionTopic && XopcChatViewModel.owner === this) {
      realtimeClient.unsubscribe(this.secretSessionTopic);
      this.secretSessionTopic = '';
    }
    this.resetSyncRetry();
    this.selection++; this.historyRequest++; this.olderPending = false;
    this.observeNextTurnSuggestion('');
    this.settledRunStatus = '';
    this.selectedId = id; this.rows = []; this.runId = ''; this.stopping = false; this.streaming = ''; this.thinking = ''; this.tool = '';
    this.frozenSegments.clear();
    this.syncSendingForSelected();
    this.liveReaction = undefined; this.animatedReactionEntry = ''; this.firstAnswerRun = '';
    this.reactionsAvailable = undefined; this.reactionsAllowed = true;
    this.liveRow = undefined; this.liveActivityRow = undefined; this.historyMessages = []; this.rows = this.pendingRows();
    this.completedActivityRunId = ''; this.snapshotMode = false;
    this.executionInputIds.clear(); this.executionAssistantIds.clear();
    this.cachedHistory = false; this.hasNetworkHistory = false; this.localDraft = false;
    this.subscriptionSyncState = 'empty';
    this.handoffFrom = undefined; this.handoffs = [];
    this.secretRequests = []; this.secretRequestBusy = false; this.secretRequestError = ''; this.secretRefreshRequest++;
    this.browserInputForms = []; this.browserTakeovers = []; this.browserInteractionsRefreshRequest++;
    this.transcriptId = undefined; this.historyLastSeq = 0; this.historySyncToken = '';
    this.title = ''; this.agentId = ''; this.projectId = ''; this.status = ''; this.hasOlder = false;
    this.before = ''; this.error = ''; this.connectionError = ''; this.loading = true;
    this.recoverAfterLoad = false;
    const selection = this.selection;
    try {
      void this.restoreCachedHistory(id, selection);
      const local = await this.repository.draft(id);
      if (this.disposed || selection !== this.selection) return;
      if (local) { this.agentId = local.creation.agentId; this.projectId = local.creation.projectId || ''; }
      await this.restoreQueued(id, selection);
      await this.restorePendingInput(id, selection);
      if (this.disposed || selection !== this.selection) return;
      await this.repository.reconcile(id);
      const draft = await this.repository.draft(id);
      if (this.disposed || selection !== this.selection) return;
      if (draft) { this.localDraft = true; return; }
      this.trackSession(id);
      await this.recover();
    } catch (error) {
      if (!this.disposed && selection === this.selection) {
        this.setSyncError((error as Error).message);
        await this.restoreCachedHistory(id, selection);
      }
    } finally {
      if (!this.disposed && selection === this.selection) this.finishLoading();
    }
  }

  private async restoreCachedHistory(id: string, selection: number): Promise<void> {
    try {
      const page = await this.repository.cachedHistory(id);
      if (!page || this.disposed || selection !== this.selection || this.hasNetworkHistory) return;
      const rows = mergeAssistantRows(historyRows(page));
      this.historyMessages = page.session.messages;
      this.rows = rows.concat(this.pendingRows().filter((row: XopcChatRow): boolean => !rows.some((saved: XopcChatRow): boolean => saved.id === row.id)));
      this.title = page.session.name || ''; this.transcriptId = page.session.transcriptId;
      this.handoffFrom = page.session.customData?.handoffFrom;
      this.handoffs = page.session.customData?.handoffs ?? [];
      this.reactionsAvailable = page.session.agentReactions?.available;
      this.reactionsAllowed = page.session.agentReactions?.enabled ?? true;
      this.before = page.pagination.nextBeforeCursor || ''; this.hasOlder = page.pagination.hasMore && !!this.before;
      this.historySyncToken = page.pagination.syncToken || '';
      this.cachedHistory = true;
      if (this.subscriptionSyncState !== 'live') this.subscriptionSyncState = 'cached';
    } catch (_) { /* Cache is optional; network recovery remains authoritative. */ }
  }

  private async recover(gap: boolean = false): Promise<void> {
    this.flushStream();
    const id = this.selectedId; const selection = this.selection;
    if (!id) return;
    const request = ++this.recoveryRequest;
    this.subscriptionSyncState = 'synchronizing';
    if (gap) this.snapshotMode = true;
    const previousRun = this.runId;
    try {
      await this.loadHistory(false, (): void => {}, !!this.onUnavailable);
      if (request !== this.recoveryRequest || selection !== this.selection || this.disposed) return;
      if (!this.localDraft) {
        this.trackSession(id);
        void this.refreshSecretRequests();
        void this.refreshBrowserInteractions();
      }
      const run = await this.repository.activeRun(id);
      if (request !== this.recoveryRequest || selection !== this.selection || this.disposed) return;
      if (!this.connectionError) this.resetSyncRetry();
      // A terminal event received during recovery must not resurrect its run.
      if (this.runId !== previousRun) return;
      if (!run.active && previousRun) {
        const live = this.liveRow || this.liveActivityRow;
        if (live?.generatedMediaIds?.length) this.liveRow = reduceChatStream(live, 'run_end', {}, previousRun);
        this.completedActivityRunId = previousRun;
        this.snapshotMode = true;
        this.trackRun('');
        this.stopping = false;
        this.streaming = ''; this.thinking = ''; this.tool = '';
        await this.refreshCompletedHistory(previousRun);
      } else {
        if (run.active && run.runId !== previousRun) {
          this.liveRow = undefined; this.streaming = ''; this.thinking = ''; this.tool = '';
          this.stopping = false;
          this.snapshotMode = gap;
        } else if (!run.active) {
          this.stopping = false;
        }
        this.trackRun(run.active ? run.runId ?? '' : '');
      }
    } catch (error) {
      if (request === this.recoveryRequest && selection === this.selection && !this.disposed) {
        this.setSyncError((error as Error).message);
      }
    }
  }

  async retryHistory(): Promise<void> {
    if (this.loading || this.disposed || !this.selectedId) return;
    this.error = ''; this.connectionError = '';
    this.loading = true;
    const selection = this.selection;
    try { await this.recover(); }
    finally { if (!this.disposed && selection === this.selection) this.finishLoading(); }
  }

  private async refreshCompletedHistory(runId: string, attempt: number = 0): Promise<void> {
    const selection = this.selection;
    clearTimeout(this.refreshTimer); this.refreshTimer = -1;
    await this.loadHistory(false);
    if (this.disposed || selection !== this.selection || this.runId || this.completedActivityRunId !== runId || attempt >= 3) return;
    this.refreshTimer = setTimeout((): void => {
      if (selection === this.selection && !this.runId && this.completedActivityRunId === runId) {
        void this.refreshCompletedHistory(runId, attempt + 1);
      } else this.refreshTimer = -1;
    }, 250 * (attempt + 1));
  }

  private olderPageKey(): string {
    return JSON.stringify([this.selection, this.selectedId, this.transcriptId || '', this.before]);
  }

  prefetchOlder(): void {
    if (this.disposed || this.loading || this.cachedHistory || !this.hasOlder || !this.before || !this.transcriptId || this.connection !== 'connected') return;
    const key = this.olderPageKey();
    if (key === this.prefetchKey) return;
    this.prefetchKey = key;
    // Keep one page ahead without modifying visible rows or showing a loading state.
    this.prefetchedHistory = this.repository.history(this.selectedId, this.before, this.transcriptId)
      .catch((_error: Error): undefined => undefined);
  }

  async loadHistory(older: boolean, beforePrepend: () => void = (): void => {}, handleMissing: boolean = false): Promise<void> {
    if (!this.selectedId || (older && (this.olderPending || !this.hasOlder))) return;
    if (older) this.olderPending = true;
    const request = ++this.historyRequest;
    const selection = this.selection; const before = older ? this.before : '';
    const previousError = this.connectionError;
    try {
      const prefetched = older && this.prefetchKey === this.olderPageKey() ? this.prefetchedHistory : undefined;
      const prepared = prefetched ? await prefetched : undefined;
      if (selection !== this.selection || request !== this.historyRequest) return;
      const syncToken = !older && this.historySyncToken && this.historyMessages.length > 0 ? this.historySyncToken : '';
      const result = prepared || (syncToken
        ? await this.repository.history(this.selectedId, before, '', syncToken)
        : await this.repository.history(this.selectedId, before, older ? this.transcriptId ?? '' : ''));
      if (selection !== this.selection || request !== this.historyRequest) return;
      this.flushStream();
      // Validate before touching retained pages or their cursor.
      historyRows(result, before || 'latest');
      if (result.session.key !== this.selectedId) throw new Error('INVALID_HISTORY_SESSION');
      if (older) beforePrepend();
      if (!older) {
        if (previousError && this.connectionError === previousError) {
          if (this.error === previousError) this.error = '';
          this.connectionError = '';
        }
        const wasLocalDraft = this.localDraft;
        this.localDraft = result.localDraft === true;
        this.hasNetworkHistory = !this.localDraft;
        this.cachedHistory = false;
        this.subscriptionSyncState = 'live';
        if (wasLocalDraft && !this.localDraft && this.selectedId) {
          this.trackSession(this.selectedId);
          void this.refreshSecretRequests();
          void this.refreshBrowserInteractions();
        }
        if (this.hasNetworkHistory && this.connection === 'unauthorized') {
          realtimeClient.notifyCredentialsChanged();
        }
        this.reactionsAvailable = result.session.agentReactions?.available;
        this.reactionsAllowed = result.session.agentReactions?.enabled ?? true;
      }
      const sameTranscript = !!this.transcriptId && this.transcriptId === result.session.transcriptId;
      if (!older && this.transcriptId && !sameTranscript) {
        this.executionInputIds.clear(); this.executionAssistantIds.clear();
        this.liveReaction = undefined; this.animatedReactionEntry = '';
        if (this.completedActivityRunId && !this.runId) this.completedActivityRunId = '';
        this.secretRequests = [];
        void this.refreshSecretRequests();
        this.browserInputForms = [];
        this.browserTakeovers = [];
        void this.refreshBrowserInteractions();
      }
      if (result.session.transcriptId) {
        this.outbox.forEach((input: XopcPendingChatSend, id: string): void => {
          if (!input.durable && input.conversationId === this.selectedId && input.transcriptId && input.transcriptId !== result.session.transcriptId) this.outbox.delete(id);
        });
      }
      const syncMode = !older ? result.pagination.syncMode : undefined;
      const isIncremental = sameTranscript && (syncMode === 'unchanged' || syncMode === 'delta');
      const overlap = !older && sameTranscript && !isIncremental ? chatHistoryOverlap(this.historyMessages, result.session.messages) : -1;
      const preserveCursor = !older && (isIncremental || overlap >= 0);
      const canReuseUnchangedRows = !older && sameTranscript && syncMode === 'unchanged'
        && !this.completedActivityRunId && !this.liveRow
        && this.pendingRows().length === 0
        && (this.rows.length > 0 || this.historyMessages.length === 0);
      if (canReuseUnchangedRows) {
        const nextSeq = result.pagination.revision ?? 0;
        if (this.historyLastSeq !== nextSeq) this.historyLastSeq = nextSeq;
        this.historySyncToken = result.pagination.syncToken ?? '';
      } else {
        this.historyMessages = syncMode === 'unchanged' && sameTranscript
          ? this.historyMessages
          : dedupeChatHistory(
              older && sameTranscript
                ? result.session.messages.concat(this.historyMessages)
                : syncMode === 'delta' && sameTranscript
                  ? this.historyMessages.concat(result.session.messages)
                  : preserveCursor ? this.historyMessages.slice(0, overlap).concat(result.session.messages) : result.session.messages,
            );
        const combined: XopcHistory = { session: { key: result.session.key, messages: this.historyMessages }, pagination: result.pagination };
        const confirmed = mergeAssistantRows(historyRows(combined));
        confirmed.forEach((row: XopcChatRow): void => {
          if (this.executionAssistantIds.has(row.id)) row.executionActivity = true;
          if (row.role === 'assistant' && row.turnId) {
            const previous = this.liveRow?.turnId === row.turnId ? this.liveRow
              : this.rows.find((item: XopcChatRow): boolean => item.role === 'assistant' && item.turnId === row.turnId);
            row.runStatus = previous?.runStatus;
          }
        });
        this.executionInputIds.forEach((inputId: string): void => {
          const userIndex = confirmed.findIndex((row: XopcChatRow): boolean => row.role === 'user' && row.id === inputId);
          if (userIndex < 0) return;
          for (let index = userIndex + 1; index < confirmed.length && confirmed[index].role !== 'user'; index++) {
            if (confirmed[index].role === 'assistant') {
              confirmed[index].executionActivity = true;
              this.executionAssistantIds.add(confirmed[index].id);
              break;
            }
          }
        });
        if (!older && this.completedActivityRunId) {
          const liveAnswer = this.liveRow ? chatAnswerText(this.liveRow) : '';
          const completed = confirmed.find((row: XopcChatRow): boolean =>
            row.role === 'assistant' && (row.turnId === this.completedActivityRunId || row.outcome?.runId === this.completedActivityRunId));
          const tail = confirmed[confirmed.length - 1];
          const saved = completed ?? (tail?.role === 'assistant' && !tail.turnId && !tail.outcome?.runId
            && (!liveAnswer || chatAnswerText(tail).startsWith(liveAnswer)) ? tail : undefined);
          const savedAnswer = saved ? chatAnswerText(saved) : '';
          // A snapshot may only contain activity or a prefix of the answer when the run ends.
          const partial = !!liveAnswer && savedAnswer !== liveAnswer && liveAnswer.startsWith(savedAnswer);
          const hasCompletion = !!savedAnswer || this.liveRow?.runStatus === 'cancelled' || this.liveRow?.runStatus === 'suspended'
            || !!saved?.outcome || !!saved?.media?.length || !!saved?.deliveries?.length || !!saved?.generatedMediaIds?.length
            || !!saved?.blocks?.some((block): boolean => block.kind === 'review');
          const mediaSaved = (this.liveRow?.generatedMediaIds ?? []).every((id: string): boolean =>
            saved?.generatedMediaIds?.includes(id) === true);
          const savedSurfaces = saved ? chatA2uiSurfaces(saved) : [];
          const surfacesSaved = !this.liveRow || chatA2uiSurfaces(this.liveRow).every(surface =>
            savedSurfaces.some(item => item.surfaceId === surface.surfaceId));
          const savedPreviews = saved ? chatPreviewSurfaces(saved) : [];
          const previewsSaved = !this.liveRow || chatPreviewSurfaces(this.liveRow).every(preview =>
            savedPreviews.some(item => item.id === preview.id && item.sourceHash === preview.sourceHash));
          const savedMcpApps = saved ? chatMcpAppSurfaces(saved) : [];
          const mcpAppsSaved = !this.liveRow || chatMcpAppSurfaces(this.liveRow).every(app =>
            savedMcpApps.some(item => item.surfaceId === app.surfaceId));
          if (saved && hasCompletion && !partial && mediaSaved && surfacesSaved && previewsSaved && mcpAppsSaved) {
            saved.executionActivity = true;
            this.executionAssistantIds.add(saved.id);
            this.completedActivityRunId = '';
          }
        }
        confirmed.forEach((row: XopcChatRow): void => {
          if (row.role !== 'user') return;
          this.outbox.delete(row.id);
          if (row.agentReaction) this.outbox.delete(row.agentReaction.clientMessageId);
        });
        this.rows = this.mergePendingRows(confirmed);
        if (!older) {
          const nextSeq = result.pagination.revision ?? 0;
          if (this.historyLastSeq !== nextSeq) this.historyLastSeq = nextSeq;
          this.historySyncToken = result.pagination.syncToken ?? '';
        }
        const liveAlreadySaved = !older && !this.runId && !!this.liveRow && !this.completedActivityRunId
          && this.isLiveRowSavedInHistory(this.liveRow, confirmed);
        if (!older && !this.runId && ((this.snapshotMode && !this.completedActivityRunId) || liveAlreadySaved)) {
          this.liveRow = undefined; this.streaming = ''; this.thinking = ''; this.tool = '';
        }
        if (!older && this.liveRow?.blocks && this.runId && !this.snapshotMode) {
          const savedIds = new Set<string>();
          confirmed.forEach((row: XopcChatRow): void => {
            (row.sourceIds || [row.id]).forEach((id: string): void => { savedIds.add(id); });
          });
          this.liveRow.blocks = this.liveRow.blocks.filter((block): boolean => !block.segmentId || !savedIds.has(block.segmentId));
          this.liveRow = refreshChatRow(this.liveRow); this.streaming = this.liveRow.text;
        }
      }
      if (!older && this.hasNetworkHistory && !this.runId && !this.completedActivityRunId && !canReuseUnchangedRows) {
        if (isIncremental) {
          const mergedCachePage: XopcHistory = {
            session: {
              key: result.session.key,
              transcriptId: result.session.transcriptId,
              name: result.session.name,
              status: result.session.status,
              agentId: result.session.agentId,
              projectId: result.session.projectId,
              messages: this.historyMessages,
              agentReactions: result.session.agentReactions,
              customData: result.session.customData,
            },
            pagination: {
              hasMore: this.hasOlder,
              nextBeforeCursor: this.before || undefined,
              revision: result.pagination.revision,
              syncMode: 'snapshot',
              syncToken: this.historySyncToken || undefined,
            },
          };
          this.repository.rememberHistory(this.selectedId, mergedCachePage, result).catch((_error: Error): void => {});
        } else {
          this.repository.rememberHistory(this.selectedId, result).catch((_error: Error): void => {});
        }
      }
      const nextTitle = result.session.name ?? '';
      if (this.title !== nextTitle) this.title = nextTitle;
      // A local draft can be reconciled between the initial identity read and this history read.
      // Compact history may omit agentId, so do not erase the authoritative draft identity.
      if (result.session.agentId && this.agentId !== result.session.agentId) this.agentId = result.session.agentId;
      const nextProjectId = result.session.projectId ?? '';
      if (this.projectId !== nextProjectId) this.projectId = nextProjectId;
      const nextStatus = result.session.status ?? '';
      if (this.status !== nextStatus) this.status = nextStatus;
      if (this.transcriptId !== result.session.transcriptId) this.transcriptId = result.session.transcriptId;
      if (!older) {
        const nextHandoffFrom = result.session.customData?.handoffFrom;
        if (JSON.stringify(this.handoffFrom ?? null) !== JSON.stringify(nextHandoffFrom ?? null)) {
          this.handoffFrom = nextHandoffFrom;
        }
        const nextHandoffs = result.session.customData?.handoffs ?? [];
        if (this.handoffs.length > 0 || nextHandoffs.length > 0) {
          if (JSON.stringify(this.handoffs) !== JSON.stringify(nextHandoffs)) {
            this.handoffs = nextHandoffs;
          }
        }
      }
      if (!preserveCursor) {
        this.before = result.pagination.nextBeforeCursor ?? '';
        this.hasOlder = result.pagination.hasMore && this.before.length > 0;
      }
    } catch (error) {
      if (selection === this.selection && request === this.historyRequest && !this.disposed) {
        this.setSyncError((error as Error).message);
        if (handleMissing && (error as XopcChatHttpFailure).status === 404) {
          this.onUnavailable?.(this.selectedId);
          throw error as Error;
        }
      }
    }
    finally { if (older && selection === this.selection) this.olderPending = false; }
  }

  private trackRun(id: string): void {
    if (this.runId !== id) {
      this.frozenSegments.clear();
      if (id) this.settledRunStatus = '';
      if (!id) this.flushStream();
      else { clearTimeout(this.streamTimer); this.streamTimer = -1; this.streamBuffer.drain(); }
    }
    if (this.runId && this.runId !== id && XopcChatViewModel.owner === this) realtimeClient.unsubscribe('run:' + this.runId);
    if (this.runId !== id) this.liveActivityRow = undefined;
    this.runId = id;
    if (id && XopcChatViewModel.owner === this) realtimeClient.subscribe('run:' + id);
  }

  private trackSession(id: string): void {
    const nextTopic = id && !this.localDraft ? 'session:' + id : '';
    if (this.secretSessionTopic && this.secretSessionTopic !== nextTopic && XopcChatViewModel.owner === this) {
      realtimeClient.unsubscribe(this.secretSessionTopic);
    }
    this.secretSessionTopic = nextTopic;
    if (nextTopic && XopcChatViewModel.owner === this) {
      realtimeClient.subscribe(nextTopic);
    }
  }

  async refreshSecretRequests(): Promise<void> {
    const id = this.selectedId;
    if (!id || this.localDraft || this.disposed) return;
    const selection = this.selection;
    const request = ++this.secretRefreshRequest;
    try {
      const items = await this.repository.listSecretRequests(id);
      if (this.disposed || selection !== this.selection || request !== this.secretRefreshRequest || id !== this.selectedId) return;
      const sanitized = items.map((item: XopcSecretRequestView): XopcSecretRequestView => sanitizeSecretRequestView(item));
      if (sanitized.length > 0 || this.secretRequests.length > 0) {
        if (JSON.stringify(this.secretRequests) !== JSON.stringify(sanitized)) {
          this.secretRequests = sanitized;
        }
      }
    } catch (_error) {
      // Transient fetch failures or gateways without secret-request support must not break chat sync.
    }
  }

  async refreshBrowserInteractions(): Promise<void> {
    const id = this.selectedId;
    if (!id || this.localDraft || this.disposed) return;
    if (typeof this.repository.listBrowserInteractions !== 'function') return;
    const selection = this.selection;
    const request = ++this.browserInteractionsRefreshRequest;
    try {
      const payload = await this.repository.listBrowserInteractions(id);
      if (
        this.disposed
        || selection !== this.selection
        || request !== this.browserInteractionsRefreshRequest
        || id !== this.selectedId
      ) {
        return;
      }
      let nextForms = this.browserInputForms;
      for (let i = 0; i < payload.inputForms.length; i++) {
        nextForms = upsertBrowserInputForm(nextForms, payload.inputForms[i]);
      }
      nextForms = nextForms.slice().sort(
        (a: XopcBrowserInputFormView, b: XopcBrowserInputFormView): number => a.createdAt - b.createdAt,
      );
      if (nextForms.length > 0 || this.browserInputForms.length > 0) {
        if (JSON.stringify(this.browserInputForms) !== JSON.stringify(nextForms)) {
          this.browserInputForms = nextForms;
        }
      }

      const serverTakeoverIds: Set<string> = new Set<string>();
      for (let i = 0; i < payload.takeovers.length; i++) {
        const tk = payload.takeovers[i];
        if (tk && tk.assistanceId) serverTakeoverIds.add(tk.assistanceId);
      }
      let nextTakeovers: XopcBrowserTakeoverView[] = this.browserTakeovers.map(
        (item: XopcBrowserTakeoverView): XopcBrowserTakeoverView => {
          if (isActiveBrowserTakeoverPhase(item.phase) && !serverTakeoverIds.has(item.assistanceId)) {
            return {
              assistanceId: item.assistanceId,
              conversationId: item.conversationId,
              runId: item.runId,
              toolCallId: item.toolCallId,
              revision: item.revision,
              kind: item.kind,
              title: item.title,
              message: item.message,
              amountText: item.amountText,
              phase: 'expired',
              site: item.site,
              url: item.url,
              driver: item.driver,
              browserSessionId: item.browserSessionId,
              expiresAt: item.expiresAt,
              createdAt: item.createdAt,
              updatedAt: Date.now(),
            };
          }
          return item;
        },
      );
      for (let i = 0; i < payload.takeovers.length; i++) {
        nextTakeovers = upsertBrowserTakeover(nextTakeovers, payload.takeovers[i]);
      }
      nextTakeovers = nextTakeovers.slice().sort(
        (a: XopcBrowserTakeoverView, b: XopcBrowserTakeoverView): number => a.createdAt - b.createdAt,
      );
      if (nextTakeovers.length > 0 || this.browserTakeovers.length > 0) {
        if (JSON.stringify(this.browserTakeovers) !== JSON.stringify(nextTakeovers)) {
          this.browserTakeovers = nextTakeovers;
        }
      }
    } catch (_error) {
      // Best-effort hydration; realtime updates continue independently.
    }
  }

  async peekBrowserInputForm(formId: string): Promise<XopcBrowserInputFormStartData> {
    return this.repository.peekBrowserInputForm(formId);
  }

  async startBrowserInputForm(formId: string): Promise<XopcBrowserInputFormStartData> {
    return this.repository.startBrowserInputForm(formId);
  }

  async stageBrowserInputFormPage(
    formId: string,
    pageId: string,
    values: Record<string, string>,
    saveToVault?: boolean,
  ): Promise<XopcBrowserInputStageResponse> {
    return this.repository.stageBrowserInputFormPage(formId, pageId, values, saveToVault);
  }

  async submitBrowserInputForm(
    formId: string,
    payload: XopcBrowserInputSubmitPayload,
    idempotencyKey?: string,
  ): Promise<XopcBrowserInputSubmitResponse> {
    const selection = this.selection;
    const conversationId = this.selectedId;
    const res = await this.repository.submitBrowserInputForm(formId, payload, idempotencyKey);
    if (!this.disposed && selection === this.selection && conversationId === this.selectedId && res.view) {
      this.browserInputForms = upsertBrowserInputForm(this.browserInputForms, res.view);
      this.auxiliaryRevision++;
    }
    return res;
  }

  markBrowserInputFormExpired(formId: string): void {
    const existing = this.browserInputForms.find((item: XopcBrowserInputFormView): boolean => item.formId === formId);
    if (!existing) return;
    const expired: XopcBrowserInputFormView = {
      formId: existing.formId,
      conversationId: existing.conversationId,
      runId: existing.runId,
      toolCallId: existing.toolCallId,
      revision: existing.revision,
      title: existing.title,
      message: existing.message,
      siteOrigin: existing.siteOrigin,
      siteHost: existing.siteHost,
      category: existing.category,
      mode: existing.mode,
      status: 'expired',
      outcome: existing.outcome,
      saveOffered: existing.saveOffered,
      pickedSummary: existing.pickedSummary,
      expiresAt: existing.expiresAt,
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
    };
    this.browserInputForms = upsertBrowserInputForm(this.browserInputForms, expired);
    this.auxiliaryRevision++;
    void this.refreshBrowserInteractions();
  }

  async openBrowserTakeover(
    assistanceId: string,
    conversationId: string = this.selectedId,
    clientId?: string,
    autoAcquireControl: boolean = false,
  ): Promise<XopcBrowserTakeoverView> {
    const selection = this.selection;
    const res = await this.repository.openBrowserTakeover(assistanceId, conversationId, clientId, autoAcquireControl);
    if (!this.disposed && selection === this.selection && conversationId === this.selectedId && res.takeover) {
      this.browserTakeovers = upsertBrowserTakeover(this.browserTakeovers, res.takeover);
      this.auxiliaryRevision++;
    }
    return res.takeover;
  }

  async dismissBrowserTakeover(
    assistanceId: string,
    conversationId: string = this.selectedId,
    clientId?: string,
  ): Promise<XopcBrowserTakeoverView | null> {
    const selection = this.selection;
    const res = await this.repository.dismissBrowserTakeover(assistanceId, conversationId, clientId);
    if (!this.disposed && selection === this.selection && conversationId === this.selectedId && res.takeover) {
      this.browserTakeovers = upsertBrowserTakeover(this.browserTakeovers, res.takeover);
      this.auxiliaryRevision++;
    }
    return res.takeover;
  }

  async completeBrowserTakeover(
    assistanceId: string,
    conversationId: string = this.selectedId,
    clientId?: string,
  ): Promise<XopcBrowserTakeoverView> {
    const selection = this.selection;
    const res = await this.repository.completeBrowserTakeover(assistanceId, conversationId, clientId);
    if (!this.disposed && selection === this.selection && conversationId === this.selectedId && res.takeover) {
      this.browserTakeovers = upsertBrowserTakeover(this.browserTakeovers, res.takeover);
      this.auxiliaryRevision++;
    }
    return res.takeover;
  }

  private findActiveTakeoverForSync(assistanceId?: string): XopcBrowserTakeoverView | undefined {
    if (assistanceId) {
      const exact = this.browserTakeovers.find((item: XopcBrowserTakeoverView): boolean =>
        item.assistanceId === assistanceId && isActiveBrowserTakeoverPhase(item.phase));
      if (exact) return exact;
    }
    return this.browserTakeovers.find((item: XopcBrowserTakeoverView): boolean =>
      isActiveBrowserTakeoverPhase(item.phase));
  }

  applySyncedBrowserTakeover(takeover: XopcBrowserTakeoverView): void {
    if (this.disposed || !takeover || takeover.conversationId !== this.selectedId) return;
    this.browserTakeovers = upsertBrowserTakeover(this.browserTakeovers, takeover);
    this.auxiliaryRevision++;
  }

  async notifyTakeoverPaused(conversationId: string, clientId?: string, assistanceId?: string): Promise<void> {
    if (this.disposed || !conversationId || conversationId !== this.selectedId) return;
    const active = this.findActiveTakeoverForSync(assistanceId);
    if (!active) return;
    try {
      await this.dismissBrowserTakeover(active.assistanceId, conversationId, clientId);
    } catch (_error) {
      // Best-effort sync; gateway realtime event remains authoritative.
    }
  }

  async notifyTakeoverCompleted(conversationId: string, clientId?: string, assistanceId?: string): Promise<void> {
    if (this.disposed || !conversationId || conversationId !== this.selectedId) return;
    const active = this.findActiveTakeoverForSync(assistanceId);
    if (!active) return;
    try {
      await this.completeBrowserTakeover(active.assistanceId, conversationId, clientId);
    } catch (_error) {
      // Best-effort sync; gateway realtime event remains authoritative.
    }
  }

  clearSecretRequestError(): void {
    this.secretRequestError = '';
  }

  async respondSecret(requestId: string, submission: XopcSecretSubmission, zh: boolean = false): Promise<boolean> {
    if (this.disposed || this.secretRequestBusy || !requestId) return false;
    const selection = this.selection;
    const conversationId = this.selectedId;
    this.secretRequestBusy = true;
    this.secretRequestError = '';
    try {
      const updated = await this.repository.respondToSecretRequest(requestId, submission);
      if (this.disposed || selection !== this.selection || conversationId !== this.selectedId) return false;
      this.secretRequests = upsertSecretRequest(this.secretRequests, updated, false);
      this.secretRequestError = '';
      this.auxiliaryRevision++;
      return true;
    } catch (error) {
      if (!this.disposed && selection === this.selection && conversationId === this.selectedId) {
        this.secretRequestError = extractSecretRequestErrorMessage(error as Error, zh);
        const status = (error as XopcChatHttpFailure).status;
        if (status === 409 || status === 404) {
          void this.refreshSecretRequests();
        }
      }
      return false;
    } finally {
      if (!this.disposed && selection === this.selection && conversationId === this.selectedId) {
        this.secretRequestBusy = false;
      }
    }
  }

  canQueue(content: string): boolean {
    return (this.localDraft ? !this.taskId : !!this.transcriptId) && !content.trimStart().startsWith('/')
      && realtimeClient.currentTransportState().phase !== 'blocked';
  }

  private async restoreQueued(id: string, selection: number): Promise<void> {
    const scope = this.suggestionScope();
    let queued: XopcQueuedInput[] = [];
    try { queued = await this.repository.queued(); }
    catch (_) { return; }
    if (this.disposed || selection !== this.selection || scope !== this.suggestionScope()) return;
    for (const item of queued) {
      if (item.conversationId !== id) continue;
      const media = item.attachments.map((file: XopcChatAttachment, index: number): XopcHistoryMedia => ({
        id: item.id + ':attachment:' + index, name: file.name, type: file.type, mimeType: file.mimeType,
        size: file.size, uri: file.uri || '', data: file.data, workspaceRelativePath: file.workspaceRelativePath, duration: file.duration }));
      const row: XopcChatRow = { id: item.id, role: 'user', text: item.text, media: chatAttachments(media, item.id),
        refs: item.refs, replyTo: toOptimisticReplyTo(item.replyTo), timestampMs: item.timestampMs, sendState: item.failed ? 'failed' : 'queued' };
      this.outbox.set(item.id, { scope, conversationId: id, transcriptId: item.transcriptId, row, attachments: item.attachments,
        refs: item.refs, replyTo: item.replyTo, durable: item });
      if (!this.rows.some((saved: XopcChatRow): boolean => saved.id === item.id)) this.rows = this.rows.concat([row]);
    }
  }

  private async queueInput(input: XopcPendingChatSend, attempted: boolean): Promise<boolean> {
    const item: XopcQueuedInput = { id: input.row.id, conversationId: input.conversationId,
      transcriptId: input.transcriptId || '', startsConversation: this.localDraft, taskId: this.taskId || undefined, text: input.row.text, attachments: input.attachments,
      refs: input.refs, replyTo: input.replyTo, timestampMs: input.row.timestampMs, attempted, failed: false };
    try {
      await this.repository.enqueue(item);
      input.durable = item;
      this.updateSendState(input, 'queued');
      this.wakeQueue();
      return true;
    } catch (error) {
      this.error = (error as Error).message;
      this.updateSendState(input, 'failed');
      return false;
    }
  }

  private wakeQueue(delayMs: number = 0): void {
    if (this.disposed || XopcChatViewModel.owner !== this || this.connection !== 'connected') return;
    clearTimeout(this.queueTimer);
    this.queueTimer = setTimeout((): void => {
      this.queueTimer = -1;
      void this.flushQueue();
    }, delayMs);
  }

  private async flushQueue(): Promise<void> {
    if (this.disposed || XopcChatViewModel.owner !== this || this.connection !== 'connected') return;
    if (this.sending || this.loading || XopcChatViewModel.delivering) { this.wakeQueue(500); return; }
    XopcChatViewModel.delivering = true;
    const scope = this.suggestionScope();
    try {
      const queued = await this.repository.queued();
      if (this.disposed || XopcChatViewModel.owner !== this || scope !== this.suggestionScope() || this.connection !== 'connected') return;
      const blocked: Set<string> = new Set<string>();
      for (const item of queued) {
        if (item.failed) blocked.add(item.conversationId);
        if (blocked.has(item.conversationId)) continue;
        const input = this.outbox.get(item.id);
        try {
          const run = await this.repository.deliverQueued(item);
          if (scope !== this.suggestionScope()) return;
          if (input) { input.durable = undefined; this.updateSendState(input, 'sent'); }
          if (!this.disposed && this.selectedId === item.conversationId && XopcChatViewModel.owner === this) {
            if (item.startsConversation) {
              this.localDraft = false;
              this.transcriptId = item.transcriptId;
              this.trackSession(item.conversationId);
            }
            if (run && item.transcriptId === this.transcriptId) this.trackRun(run);
            void this.recover();
          }
        } catch (error) {
          if (scope !== this.suggestionScope()) return;
          if (this.repository.recoverableSend(error as Error) || this.connection !== 'connected'
            || classifyUserError((error as Error).message) === 'offline') throw error as Error;
          await this.repository.failQueued(item);
          if (input) { input.durable = item; this.updateSendState(input, 'failed'); }
        }
        this.queueDelay = 1000;
        this.wakeQueue();
        return;
      }
    } catch (_) {
      this.wakeQueue(this.queueDelay);
      this.queueDelay = Math.min(15000, this.queueDelay * 2);
    } finally { XopcChatViewModel.delivering = false; }
  }

  private async restorePendingInput(id: string, selection: number): Promise<void> {
    const scope = this.suggestionScope();
    const command = await this.repository.pendingInput(id);
    if (!command || scope !== this.suggestionScope() || this.disposed || selection !== this.selection || this.outbox.has(command.clientMessageId)) return;
    const attachments = (command.input.attachments || []).map((file: XopcInputAttachment): XopcChatAttachment => ({
      type: file.type, name: file.name, mimeType: file.mimeType, size: file.size, data: file.data,
      uri: file.uri, workspaceRelativePath: file.workspaceRelativePath, duration: file.durationSeconds }));
    const media = attachments.map((file: XopcChatAttachment, index: number): XopcHistoryMedia => ({
      id: command.clientMessageId + ':attachment:' + index, name: file.name, type: file.type, mimeType: file.mimeType,
      size: file.size, uri: file.uri || '', data: file.data, workspaceRelativePath: file.workspaceRelativePath, duration: file.duration }));
    const refs = command.input.contextRefs || [];
    const pendingReplyTo: XopcComposerReplyTarget | undefined = command.input.replyTo
      && (command.input.replyTo.messageId || command.input.replyTo.clientMessageId)
      ? {
        messageId: command.input.replyTo.messageId,
        clientMessageId: command.input.replyTo.clientMessageId,
        role: 'assistant',
        preview: '',
      }
      : undefined;
    const row: XopcChatRow = { id: command.clientMessageId, role: 'user', text: command.input.content,
      media: chatAttachments(media, command.clientMessageId), refs, sendState: 'failed' };
    this.outbox.set(row.id, { scope, conversationId: id, transcriptId: command.expectedTranscriptId,
      row, attachments, refs, replyTo: pendingReplyTo });
    this.rows = this.rows.concat([row]);
  }

  private pendingRows(): XopcChatRow[] {
    const rows: XopcChatRow[] = [];
    const scope = this.suggestionScope();
    this.outbox.forEach((input: XopcPendingChatSend): void => {
      if (input.scope === scope && input.conversationId === this.selectedId) rows.push(input.row);
    });
    return rows;
  }

  private mergePendingRows(confirmed: XopcChatRow[]): XopcChatRow[] {
    const merged = confirmed.slice();
    for (const pending of this.pendingRows()) {
      const previousIndex = this.rows.findIndex((row: XopcChatRow): boolean => row.id === pending.id);
      let insertAt = -1;
      if (previousIndex >= 0) {
        for (let index = previousIndex + 1; index < this.rows.length; index++) {
          insertAt = merged.findIndex((row: XopcChatRow): boolean => row.id === this.rows[index].id);
          if (insertAt >= 0) break;
        }
      }
      if (insertAt >= 0) merged.splice(insertAt, 0, pending); else merged.push(pending);
    }
    return merged;
  }

  private updateSendState(input: XopcPendingChatSend, state: string): void {
    if (!this.outbox.has(input.row.id)) return;
    input.row = { id: input.row.id, role: 'user', text: input.row.text, media: input.row.media, refs: input.refs,
      replyTo: input.row.replyTo, sendState: state, timestampMs: input.row.timestampMs };
    if (input.conversationId === this.selectedId && !this.disposed) {
      this.rows = this.rows.map((row: XopcChatRow): XopcChatRow => row.id === input.row.id ? input.row : row);
    }
  }

  private nextLocalTimestampMs(): number {
    let latest: number = 0;
    this.rows.forEach((row: XopcChatRow): void => {
      if (row.timestampMs !== undefined && row.timestampMs > latest) latest = row.timestampMs;
    });
    return Math.max(Date.now(), latest);
  }

  private suggestionScope(): string {
    const profile = gatewaySession.currentProfile();
    return profile ? JSON.stringify([profile.gatewayId, profile.deviceId]) : '';
  }

  observeNextTurnSuggestion(locale: string): void {
    this.suggestionGeneration++;
    clearTimeout(this.suggestionTimer);
    this.nextTurnSuggestion = undefined;
    if (locale && this.selectedId && this.transcriptId) {
      void this.loadNextTurnSuggestion(this.selectedId, this.transcriptId, locale,
        this.suggestionScope(), this.suggestionGeneration);
    }
  }

  private async loadNextTurnSuggestion(id: string, transcriptId: string, locale: string,
    scope: string, generation: number): Promise<void> {
    if (this.disposed || generation !== this.suggestionGeneration || scope !== this.suggestionScope()) return;
    try {
      const result = await this.repository.nextTurnSuggestion(id, locale);
      if (this.disposed || generation !== this.suggestionGeneration || scope !== this.suggestionScope()
        || id !== this.selectedId || transcriptId !== this.transcriptId || this.connection !== 'connected'
        || this.sending || this.runId) return;
      const item = result.suggestion;
      if (result.status === 'ready' && item && item.conversationId === id && item.transcriptId === transcriptId
        && item.locale === locale && (!this.agentId || item.agentId === this.agentId)
        && item.expiresAt > Date.now() && item.prompt.trim()) {
        if (item.id === this.consumedPrediction) return;
        this.predictionScope = scope;
        this.nextTurnSuggestion = item;
        this.suggestionTimer = setTimeout((): void => { this.nextTurnSuggestion = undefined; }, item.expiresAt - Date.now());
      }
    } catch (_error) { /* The ordinary placeholder covers unavailable Gateways. */ }
  }

  acceptNextTurnSuggestion(id: string): string {
    const item = this.nextTurnSuggestion;
    if (!item || item.id !== id
      || item.expiresAt <= Date.now() || item.conversationId !== this.selectedId
      || item.transcriptId !== this.transcriptId || this.predictionScope !== this.suggestionScope()) return '';
    this.consumedPrediction = item.id;
    this.nextTurnSuggestion = undefined;
    return item.prompt;
  }

  private freezeLiveRowIntoRows(): void {
    this.flushStream();
    const priorLive = this.liveRow;
    if (!priorLive) return;
    const savedAlready = this.isLiveRowSavedInHistory(priorLive, this.rows);
    let frozenRowId = priorLive.id;
    if (!savedAlready) {
      const hasVisible = !!chatAnswerText(priorLive) || !!priorLive.text.trim()
        || (priorLive.generatedMediaIds?.length ?? 0) > 0 || hasRichUiContent(priorLive);
      if (hasVisible) {
        priorLive.live = false;
        const mergedTail = chatPresentationRows(this.rows.slice(-1), priorLive, '');
        frozenRowId = mergedTail[mergedTail.length - 1]?.id || priorLive.id;
        this.rows = this.rows.slice(0, -1).concat(mergedTail);
      }
    }
    if (this.runId) {
      this.frozenSegments.set(priorLive.id, frozenRowId);
      const blocks = priorLive.blocks || [];
      for (let i = 0; i < blocks.length; i++) {
        const seg = blocks[i].segmentId;
        if (seg) this.frozenSegments.set(seg, frozenRowId);
      }
      clearTimeout(this.streamTimer);
      this.streamTimer = -1;
      this.streamBuffer.drain();
    }
    this.liveRow = undefined;
    this.streaming = '';
  }

  private ensurePendingLiveRowAfterSteer(): void {
    if (!this.runId || this.liveRow) return;
    this.liveRow = {
      id: 'live:' + this.runId + ':steer:' + Date.now().toString(36),
      role: 'assistant',
      text: '',
      turnId: this.runId,
      live: true,
    };
  }

  private applyTrailingDeltaToFrozenRow(segment: string, payload: XopcStreamPayload): boolean {
    const rowId = this.frozenSegments.get(segment);
    if (!rowId) return false;
    const index = this.rows.findIndex((row: XopcChatRow): boolean => row.id === rowId);
    if (index < 0) return true;
    const updated = reduceChatStream(this.rows[index], 'assistant_delta', payload, this.runId);
    updated.live = false;
    const nextRows = this.rows.slice();
    nextRows[index] = updated;
    this.rows = nextRows;
    return true;
  }

  async send(content: string, attachments: XopcChatAttachment[] = [], refs: XopcContextRef[] = [],
    onEnqueued: (rowId: string) => void = (_rowId: string): void => {}, replyTo?: XopcComposerReplyTarget): Promise<boolean> {
    const queue = this.canQueue(content) && (this.connection !== 'connected' ||
      this.pendingRows().some((row: XopcChatRow): boolean => !!this.outbox.get(row.id)?.durable));
    if (this.disposed || this.creating || this.loading || (this.cachedHistory && !queue) || !this.selectedId || (!content.trim() && !attachments.length && !refs.length)) return false;
    const id = this.repository.uuid();
    const media = attachments.map((file: XopcChatAttachment, index: number): XopcHistoryMedia => ({
      id: id + ':attachment:' + index, name: file.name, type: file.type, mimeType: file.mimeType,
      size: file.size, uri: file.uri || '', data: file.data, workspaceRelativePath: file.workspaceRelativePath, duration: file.duration }));
    const row: XopcChatRow = { id, role: 'user', text: content, media: chatAttachments(media, id), refs: refs.slice(),
      replyTo: toOptimisticReplyTo(replyTo), sendState: 'sending', turnId: this.runId || undefined, timestampMs: this.nextLocalTimestampMs() };
    const convId = this.selectedId;
    const input: XopcPendingChatSend = { scope: this.suggestionScope(), conversationId: convId, transcriptId: this.transcriptId,
      row, attachments: attachments.slice(), refs: refs.slice(), replyTo };
    this.outbox.set(id, input);
    if (this.liveRow) {
      this.freezeLiveRowIntoRows();
    }
    if (!this.runId && this.liveActivityRow) {
      this.snapshotMode = false;
      this.liveActivityRow = undefined;
      this.completedActivityRunId = '';
      this.streaming = '';
      this.thinking = '';
      this.tool = '';
    }
    this.rows = this.rows.concat([row]);
    if (this.runId) {
      this.ensurePendingLiveRowAfterSteer();
    }
    this.historyRequest++; this.recoveryRequest++; this.olderPending = false;
    if (queue) {
      this.inFlightSendsByConv.set(convId, (this.inFlightSendsByConv.get(convId) || 0) + 1);
      this.syncSendingForSelected();
      try {
        const saved = await this.queueInput(input, false);
        if (saved && this.selectedId === input.conversationId && !this.disposed) onEnqueued(id);
        return saved;
      } finally {
        const remaining = Math.max(0, (this.inFlightSendsByConv.get(convId) || 1) - 1);
        if (remaining === 0) this.inFlightSendsByConv.delete(convId);
        else this.inFlightSendsByConv.set(convId, remaining);
        this.syncSendingForSelected();
      }
    }
    onEnqueued(id);
    return this.enqueueDelivery(input);
  }

  private enqueueDelivery(input: XopcPendingChatSend): Promise<boolean> {
    const convId = input.conversationId;
    this.inFlightSendsByConv.set(convId, (this.inFlightSendsByConv.get(convId) || 0) + 1);
    this.syncSendingForSelected();
    const previous = this.sendChainByConv.get(convId) || Promise.resolve();
    let release: () => void = (): void => {};
    const current = new Promise<void>((resolve: () => void): void => { release = resolve; });
    this.sendChainByConv.set(convId, current);
    return previous.then(async (): Promise<boolean> => {
      try {
        return await this.deliver(input);
      } finally {
        const remaining = Math.max(0, (this.inFlightSendsByConv.get(convId) || 1) - 1);
        if (remaining === 0) this.inFlightSendsByConv.delete(convId);
        else this.inFlightSendsByConv.set(convId, remaining);
        if (this.sendChainByConv.get(convId) === current) {
          this.sendChainByConv.delete(convId);
        }
        this.syncSendingForSelected();
        release();
      }
    });
  }

  failedQueued(id: string): XopcQueuedInput | undefined {
    const input = this.outbox.get(id);
    if (!input || input.scope !== this.suggestionScope()) return undefined;
    const item = input.durable;
    return item && item.failed && item.conversationId === this.selectedId ? item : undefined;
  }

  async removeRestored(id: string): Promise<void> {
    const item = this.failedQueued(id);
    if (!item) return;
    await this.repository.removeQueued(item);
    this.outbox.delete(id);
    this.rows = this.rows.filter((row: XopcChatRow): boolean => row.id !== id);
    this.wakeQueue();
  }

  async retrySend(id: string): Promise<boolean> {
    const input = this.outbox.get(id);
    if (!input || input.scope !== this.suggestionScope() || input.conversationId !== this.selectedId || input.row.sendState !== 'failed' || this.sending || this.disposed || this.loading || this.cachedHistory) return false;
    if (input.durable) {
      if (input.transcriptId !== this.transcriptId) { this.error = 'SESSION_CHANGED'; return false; }
      input.durable.failed = false;
      await this.repository.retryQueued(input.durable);
      this.updateSendState(input, 'queued');
      this.wakeQueue();
      return true;
    }
    return this.enqueueDelivery(input);
  }

  async replaceLatest(turnId: string, content: string, attachments: XopcChatAttachment[] = [], refs: XopcContextRef[] = []): Promise<boolean> {
    if (this.disposed || this.loading || this.sending || this.cachedHistory || this.runId || !this.selectedId || !turnId
      || (!content.trim() && !attachments.length && !refs.length)) return false;
    this.sending = true; this.error = '';
    const selection = this.selection;
    try {
      const run = await this.repository.replaceLatest(this.selectedId, turnId, content, attachments, refs);
      if (selection !== this.selection) return false;
      this.historyMessages = []; this.before = ''; this.hasOlder = false; this.historySyncToken = '';
      await this.loadHistory(false);
      if (selection !== this.selection) return false;
      this.trackRun(run);
      if (!run) await this.recover();
      return true;
    } catch (error) {
      if (selection === this.selection) this.error = (error as Error).message;
      return false;
    } finally { this.sending = false; }
  }

  private async deliver(input: XopcPendingChatSend): Promise<boolean> {
    this.error = '';
    this.executionInputIds.add(input.row.id);
    const selection = this.selection;
    this.updateSendState(input, 'sending');
    try {
      if (this.connection !== 'connected') throw new Error('OFFLINE');
      const alreadyRunning = !!this.runId;
      const wireReplyTo = toWireReplyTo(input.replyTo);
      const run = wireReplyTo
        ? await this.repository.send(input.conversationId, input.row.text, input.row.id, input.transcriptId,
          input.attachments, input.refs, this.taskId, undefined, wireReplyTo)
        : await this.repository.send(input.conversationId, input.row.text, input.row.id, input.transcriptId,
          input.attachments, input.refs, this.taskId);
      if (selection !== this.selection) return false;
      // In-flight reads predate this acceptance and must not roll back the visible input or run.
      this.historyRequest++; this.recoveryRequest++; this.olderPending = false;
      if (this.localDraft) {
        this.localDraft = false;
        this.trackSession(input.conversationId);
      }
      this.hasNetworkHistory = true;
      this.updateSendState(input, 'sent');
      if (!alreadyRunning) { this.snapshotMode = false; this.streaming = ''; this.thinking = ''; this.tool = '';
        this.liveRow = undefined; this.liveActivityRow = undefined; this.completedActivityRunId = ''; }
      this.trackRun(run);
      if (!run) await this.recover();
      return true;
    } catch (error) {
      if (input.scope !== this.suggestionScope()) return false;
      // A matching history row is authoritative even if the HTTP acknowledgement was lost.
      if (!this.outbox.has(input.row.id)) return true;
      this.executionInputIds.delete(input.row.id);
      if (selection === this.selection && input.transcriptId === this.transcriptId && this.canQueue(input.row.text) &&
        (this.connection !== 'connected' || classifyUserError((error as Error).message) === 'offline'
          || this.repository.recoverableSend(error as Error))) return await this.queueInput(input, true);
      this.setSyncError((error as Error).message);
      this.updateSendState(input, 'failed'); return false;
    }
  }

  private isLiveRowSavedInHistory(live: XopcChatRow, rows: XopcChatRow[]): boolean {
    const liveAnswer = chatAnswerText(live);
    const liveMedia = live.generatedMediaIds ?? [];
    const liveSurfaces = chatA2uiSurfaces(live);
    const livePreviews = chatPreviewSurfaces(live);
    const liveMcpApps = chatMcpAppSurfaces(live);
    return rows.some((row: XopcChatRow): boolean => {
      if (row.role !== 'assistant') return false;
      const sameTurn = (!!live.turnId && (row.turnId === live.turnId || row.outcome?.runId === live.turnId))
        || (row.sourceIds || [row.id]).includes(live.id);
      if (!sameTurn) return false;
      if (liveAnswer && chatAnswerText(row) !== liveAnswer) return false;
      if (!liveAnswer && !liveMedia.length && !liveSurfaces.length && !livePreviews.length && !liveMcpApps.length) return false;
      const mediaSaved = liveMedia.every((id: string): boolean => row.generatedMediaIds?.includes(id) === true);
      const savedSurfaces = chatA2uiSurfaces(row);
      const surfacesSaved = liveSurfaces.every(surface =>
        savedSurfaces.some(item => item.surfaceId === surface.surfaceId));
      const savedPreviews = chatPreviewSurfaces(row);
      const previewsSaved = livePreviews.every(preview =>
        savedPreviews.some(item => item.id === preview.id && item.sourceHash === preview.sourceHash));
      const savedMcpApps = chatMcpAppSurfaces(row);
      const mcpAppsSaved = liveMcpApps.every(app =>
        savedMcpApps.some(item => item.surfaceId === app.surfaceId));
      return mediaSaved && surfacesSaved && previewsSaved && mcpAppsSaved;
    });
  }

  private flushStream(): void {
    clearTimeout(this.streamTimer); this.streamTimer = -1;
    const batch = this.streamBuffer.drain();
    if (!this.runId || this.disposed || !batch.length) return;
    let row = this.liveRow;
    batch.forEach((payload: XopcStreamPayload): void => { row = reduceChatStream(row, 'assistant_delta', payload, this.runId); });
    this.liveRow = row;
    this.streaming = row?.text || ''; this.thinking = row?.thinking || '';
  }

  private event(event: XopcEvent): boolean {
    if (this.disposed) return false;
    if (event.topic === 'gateway' || event.topic === 'sessions') {
      const state = event.data as XopcStreamEvent;
      if (event.event === 'session.next-turn-suggestion.changed' && state.conversationId === this.selectedId) {
        this.observeNextTurnSuggestion('');
        this.suggestionRevision++;
        return true;
      }
      if (event.event === 'session.agent-reaction' && state.conversationId === this.selectedId) {
        const reaction = event.data as XopcAgentReaction;
        if (!reaction.emoji || !reaction.entryId || !reaction.transcriptId || !reaction.clientMessageId
          || (this.transcriptId && reaction.transcriptId !== this.transcriptId) || this.liveReaction?.entryId === reaction.entryId) return true;
        this.animatedReactionEntry = this.runId === reaction.runId && this.firstAnswerRun !== reaction.runId
          && Date.now() - reaction.createdAtMs < 1500 ? reaction.entryId : '';
        this.reactionsAvailable = true;
        this.reactionsAllowed = true;
        this.liveReaction = reaction;
        return true;
      }
      if (event.event === 'session.agent-reaction.preference' && state.conversationId === this.selectedId) {
        const preference = event.data as XopcReactionPreference;
        this.reactionsAllowed = preference.enabled;
        this.liveReaction = undefined; this.animatedReactionEntry = '';
        this.loadHistory(false);
        return true;
      }
      if (event.event === 'session.task-result' && state.conversationId === this.selectedId) {
        this.loadHistory(false);
        return true;
      }
      if (event.event === 'run.completed' && state.conversationId === this.selectedId && this.runId) {
        const completedRunId = state.runId || '';
        if (!completedRunId || completedRunId === this.runId) {
          const finishedRunId = this.runId;
          this.completedActivityRunId = finishedRunId;
          this.settledRunStatus = state.status ?? '';
          this.trackRun(''); this.stopping = false; this.streaming = ''; this.thinking = ''; this.tool = '';
          this.auxiliaryRevision++;
          this.snapshotMode = true;
          void this.refreshCompletedHistory(finishedRunId);
          void this.refreshSecretRequests();
          void this.refreshBrowserInteractions();
          return true;
        }
      }
      if (state.conversationId === this.selectedId && (event.event === 'session.input-state'
        || event.event === 'clarification.updated' || event.event === 'session.connection-wait.changed'
        || event.event === 'session.schedule.updated')) {
        this.auxiliaryRevision++;
        if (event.event === 'session.input-state' && !this.sending && ((event.data as XopcInputState).activeRunId || '') !== this.runId) this.recover();
      }
      if (event.event === 'secret_request.created' || event.event === 'secret_request.updated') {
        const secretEvent = event.data as XopcSecretRequestGatewayEvent;
        const directView = event.data as XopcSecretRequestView;
        const nestedView = secretEvent.request;
        const targetConversationId = nestedView?.conversationId || secretEvent.conversationId || directView.conversationId || '';
        if (targetConversationId && targetConversationId === this.selectedId) {
          if (nestedView && nestedView.requestId && nestedView.status) {
            this.secretRequests = upsertSecretRequest(this.secretRequests, nestedView, true);
          } else if (directView.requestId && directView.status) {
            this.secretRequests = upsertSecretRequest(this.secretRequests, directView, true);
          }
          this.auxiliaryRevision++;
          void this.refreshSecretRequests();
        }
        return true;
      }
      return true;
    }
    if (this.selectedId && event.topic === 'session:' + this.selectedId) {
      if (event.event === 'secret_request') {
        const view = event.data as XopcSecretRequestView;
        if (view && view.requestId && view.conversationId === this.selectedId && view.status) {
          this.secretRequests = upsertSecretRequest(this.secretRequests, view, true);
          this.auxiliaryRevision++;
          void this.refreshSecretRequests();
        }
        return true;
      }
      if (event.event === 'browser_input_form') {
        const form = event.data as XopcBrowserInputFormView;
        if (form && form.formId && form.conversationId === this.selectedId && typeof form.revision === 'number' && form.revision > 0) {
          this.browserInputForms = upsertBrowserInputForm(this.browserInputForms, form);
          this.auxiliaryRevision++;
        }
        return true;
      }
      if (event.event === 'browser_takeover') {
        const takeover = event.data as XopcBrowserTakeoverView;
        if (takeover && takeover.assistanceId && takeover.conversationId === this.selectedId && typeof takeover.revision === 'number' && takeover.revision > 0) {
          this.browserTakeovers = upsertBrowserTakeover(this.browserTakeovers, takeover);
          this.auxiliaryRevision++;
        }
        return true;
      }
      return false;
    }
    if (!this.runId || event.topic !== 'run:' + this.runId) return false;
    const data = event.data as XopcStreamEvent;
    if (data.conversationId !== this.selectedId || !data.payload) return false;
    const payload = data.payload;
    const musicToolFinished = event.event === 'tool_end' && payload.toolName === 'music_generation' && payload.status === 'success';
    const hasMediaReceipt = event.event === 'tool_end'
      && (payload.toolName === 'music_generation' || payload.toolName === 'video_draft')
      && payload.status === 'success' && !!payload.generatedMediaId;
    if (musicToolFinished) {
      this.musicJobsRevision++;
    }
    if (event.event === 'assistant_delta' && payload.delta?.trim()) this.firstAnswerRun = this.runId;
    if (event.event !== 'assistant_delta') this.flushStream();
    if (event.event === 'ui_surface') {
      const update = chatA2uiUpdate(payload);
      if (!update) return true;
      const saved = this.rows.find((row: XopcChatRow): boolean =>
        chatA2uiDeliveries(row.deliveries).some(delivery => delivery.presentation?.surfaceId === update.surfaceId));
      if (saved) {
        saved.a2uiUpdates = mergeChatA2uiUpdates(saved.a2uiUpdates, [update]);
        this.rows = this.rows.slice();
        return true;
      }
      if (update.operation === 'open' || (this.liveRow && chatA2uiSurfaces(this.liveRow).some(surface => surface.surfaceId === update.surfaceId))) {
        this.liveRow = reduceChatStream(this.liveRow, event.event, payload, this.runId);
      }
      return true;
    }
    if (event.event === 'secret_request') {
      const secretPayload = payload as XopcSecretStreamPayload;
      if (secretPayload.requestId && secretPayload.status && secretPayload.label && secretPayload.reason && secretPayload.delivery) {
        const view: XopcSecretRequestView = {
          requestId: secretPayload.requestId,
          conversationId: secretPayload.conversationId || data.conversationId,
          runId: secretPayload.runId || data.runId,
          toolCallId: secretPayload.toolCallId || '',
          label: secretPayload.label,
          reason: secretPayload.reason,
          url: secretPayload.url,
          placeholder: secretPayload.placeholder,
          delivery: secretPayload.delivery,
          fields: secretPayload.fields,
          status: secretPayload.status,
          supportsReference: secretPayload.supportsReference === true,
          createdAt: secretPayload.createdAt ?? 0,
          updatedAt: secretPayload.updatedAt ?? 0,
          expiresAt: secretPayload.expiresAt,
        };
        if (view.conversationId === this.selectedId) {
          this.secretRequests = upsertSecretRequest(this.secretRequests, view, true);
          this.auxiliaryRevision++;
          void this.refreshSecretRequests();
        }
      }
      return true;
    }
    if (event.event === 'user_message') {
      this.freezeLiveRowIntoRows();
      const userMsg = streamUserMessage(payload);
      if (userMsg) {
        const cid = userMsg.metadata?.clientMessageId || '';
        const rowId = cid || ('steer:' + this.runId + ':' + Date.now().toString(36));
        const rawMedia = streamUserMessageRawMedia(userMsg);
        const media = rawMedia.length ? chatAttachments(rawMedia, rowId) : [];
        const replyTo = normalizeMessageReplyTo(userMsg.metadata?.replyTo);
        const existingIndex = cid
          ? this.rows.findIndex((row: XopcChatRow): boolean =>
            row.role === 'user' && (row.id === cid || (row.sourceIds || []).includes(cid)))
          : -1;
        if (existingIndex >= 0) {
          const existingRow = this.rows[existingIndex];
          existingRow.sendState = 'sent';
          existingRow.turnId = this.runId || existingRow.turnId;
          if (replyTo) existingRow.replyTo = replyTo;
          if (media.length && (!existingRow.media || existingRow.media.length === 0)) {
            existingRow.media = media;
          }
          this.rows = this.rows.slice();
        } else {
          const text = streamUserMessageText(userMsg).trim();
          if (text || media.length > 0 || replyTo) {
            const steerRow: XopcChatRow = {
              id: rowId,
              role: 'user',
              text,
              media: media.length ? media : undefined,
              replyTo,
              sendState: 'sent',
              turnId: this.runId || undefined,
              timestampMs: userMsg.timestamp ?? this.nextLocalTimestampMs(),
            };
            this.rows = this.rows.concat([steerRow]);
          }
        }
        this.ensurePendingLiveRowAfterSteer();
      } else if (this.liveRow?.text) {
        this.recover();
      }
      return true;
    }
    if (event.event === 'run_end') {
      this.settledRunStatus = payload.status ?? '';
      this.completedActivityRunId = this.runId;
      this.liveRow = reduceChatStream(this.liveRow || this.liveActivityRow, event.event, payload, this.runId);
      this.trackRun(''); this.stopping = false; this.streaming = ''; this.thinking = ''; this.tool = '';
      this.auxiliaryRevision++;
      this.snapshotMode = true;
      void this.refreshCompletedHistory(this.completedActivityRunId);
      void this.refreshSecretRequests();
      void this.refreshBrowserInteractions();
    } else if (event.event === 'error') {
      this.settledRunStatus = 'error';
      this.error = streamErrorMessage(payload) || 'RUN_FAILED';
      this.liveRow = reduceChatStream(this.liveRow || this.liveActivityRow, event.event, payload, this.runId);
      this.liveActivityRow = undefined;
      this.trackRun(''); this.stopping = false; this.streaming = ''; this.thinking = ''; this.tool = '';
      this.auxiliaryRevision++;
    }
    else if (this.snapshotMode) {
      if (['run_start', 'thinking_delta', 'tool_start', 'tool_end', 'assistant_delta', 'progress'].includes(event.event)) {
        this.liveActivityRow = reduceChatSnapshotActivity(this.liveActivityRow, event.event, payload, this.runId);
      }
      if (hasMediaReceipt && this.liveRow) {
        this.liveRow = reduceChatStream(this.liveRow, event.event, payload, this.runId);
      }
      if (event.event === 'tool_end') {
        const deliveries = richUiDeliveries(payload.deliveries).filter(delivery => {
          const p = delivery.presentation;
          if (!p) return false;
          if (p.kind === 'a2ui_surface' || p.kind === 'mcp_app') {
            return !this.rows.some((row: XopcChatRow): boolean => richUiDeliveries(row.deliveries).some(
              item => item.presentation?.kind === p.kind && item.presentation?.surfaceId === p.surfaceId));
          }
          const previewId = (p.reference?.id ?? delivery.primary?.id ?? '').trim();
          const sourceHash = (p.sourceHash ?? '').trim();
          return !this.rows.some((row: XopcChatRow): boolean => richUiDeliveries(row.deliveries).some(
            item => (item.presentation?.kind === 'inline_preview' || item.presentation?.kind === 'inline_chat_preview')
              && (item.presentation?.reference?.id ?? item.primary?.id ?? '').trim() === previewId
              && (item.presentation?.sourceHash ?? '').trim() === sourceHash));
        });
        if (deliveries.length) {
          this.liveRow = reduceChatStream(this.liveRow, event.event, { deliveries }, this.runId);
        }
      }
      if (this.refreshTimer === -1) this.refreshTimer = setTimeout((): void => {
        this.refreshTimer = -1; this.loadHistory(false);
      }, 750);
    } else {
      if (!hasMediaReceipt && payload.messageId && this.rows.some((row: XopcChatRow): boolean =>
        (row.sourceIds || [row.id]).includes(payload.messageId || ''))) return true;
      if (event.event === 'assistant_delta') {
        const segment = payload.messageId || this.runId;
        if (this.applyTrailingDeltaToFrozenRow(segment, payload)) {
          return true;
        }
        const displayed = this.liveRow?.blocks?.find((block): boolean => block.segmentId === segment)?.text || '';
        const result = this.streamBuffer.append(segment, displayed, payload);
        if (result === 'gap') {
          this.recover(true);
          return false;
        }
        else if (result === 'accepted' && !this.liveRow?.text) this.flushStream();
        else if (result === 'accepted' && this.streamTimer === -1) {
          this.streamTimer = setTimeout((): void => { this.flushStream(); }, 32);
        }
        return true;
      }
      this.liveRow = reduceChatStream(this.liveRow, event.event, payload, this.runId);
      this.streaming = this.liveRow.text; this.thinking = this.liveRow.thinking || '';
      this.tool = this.liveRow.toolCalls?.find((call): boolean => call.status === 'running')?.name || '';
    }
    return true;
  }

  async abort(): Promise<void> {
    const targetRunId = this.runId;
    if (!targetRunId || this.stopping) return;
    const selection = this.selection;
    this.flushStream();
    this.stopping = true;
    try {
      const idle = await this.repository.abort(targetRunId);
      if (this.disposed || this.selection !== selection) return;
      if (this.runId !== targetRunId) {
        this.stopping = false;
        return;
      }
      if (idle) {
        this.settledRunStatus = 'cancelled';
        this.completedActivityRunId = targetRunId;
        this.trackRun(''); this.stopping = false; this.streaming = ''; this.thinking = ''; this.tool = '';
        this.auxiliaryRevision++;
        this.snapshotMode = true;
        void this.refreshCompletedHistory(targetRunId);
        void this.refreshSecretRequests();
        void this.refreshBrowserInteractions();
      } else {
        // Poll active run briefly in case the realtime terminal event is delayed or dropped.
        const selectedId = this.selectedId;
        for (let attempt = 0; attempt < 40; attempt++) {
          await new Promise<void>((resolve): void => { setTimeout(resolve, 400); });
          if (this.disposed || this.selection !== selection || !this.stopping || this.runId !== targetRunId) return;
          try {
            const active = await this.repository.activeRun(selectedId);
            if (this.disposed || this.selection !== selection || !this.stopping || this.runId !== targetRunId) return;
            if (!active.active || active.runId !== targetRunId) {
              this.completedActivityRunId = targetRunId;
              this.trackRun(active.active ? active.runId ?? '' : '');
              this.stopping = false; this.streaming = ''; this.thinking = ''; this.tool = '';
              this.auxiliaryRevision++;
              this.snapshotMode = true;
              void this.refreshCompletedHistory(targetRunId);
              void this.refreshSecretRequests();
              void this.refreshBrowserInteractions();
              return;
            }
          } catch (_) {
            if (this.connection !== 'connected') {
              await this.recover();
              if (!this.disposed && this.selection === selection) this.stopping = false;
              return;
            }
          }
        }
        await this.recover();
        if (!this.disposed && this.selection === selection) this.stopping = false;
      }
    } catch (error) {
      if (!this.disposed && this.selection === selection) {
        this.stopping = false;
        this.error = (error as Error).message;
      }
    }
  }
}
