import { historyRows } from '../common/chatProtocol';
import { chatAnswerText, chatAttachments } from '../common/chatRichContent';
import { reduceChatStream } from '../common/chatStream';
import {
  buildSideChatReadingSnapshot,
  canPromoteSideChat,
  estimateTextBytes,
  hasSideChatDraft,
  hasSideChatMessages,
  isSideChatDisplayableRow,
  isSideChatEmpty,
  parseSideChatHttpError,
  projectSideChatRows,
  pruneSideChatReadings,
  SIDE_CHAT_DRAFT_MAX_BYTES,
  sideChatIsBusyForPromote,
  sideChatIsRunning,
  sideChatNeedsAttention,
  sortSideChatsForCollar,
} from '../common/sideChatState';
import {
  XopcChatAttachment,
  XopcChatRow,
  XopcHistory,
  XopcHistoryPagination,
  XopcSessionDetail,
  XopcMessage,
  XopcStreamEvent,
  XopcStreamPayload,
  streamErrorMessage,
  streamUserMessage,
  streamUserMessageText,
  streamUserMessageRawMedia,
} from '../model/chat';
import { XopcClarificationCommand } from '../model/clarification';
import { XopcEvent } from '../model/realtime';
import { XopcInputAttachment } from '../model/sessionCommand';
import {
  XopcSideChatConfigPatch,
  XopcSideChatDraft,
  XopcSideChatEndedReason,
  XopcSideChatErrorInfo,
  XopcSideChatReadingSnapshot,
  XopcSideChatSelection,
  XopcSideChatView,
} from '../model/sideChat';
import { sideChatRepository } from '../repository/sideChatRepository';
import { gatewaySession } from '../service/gatewaySession';
import { layoutState } from '../service/layoutState';
import { realtimeClient } from '../service/realtimeClient';
import { XopcHttpError } from '../service/transport';

interface XopcSideChatExpiryPayload {
  reason?: string;
}

interface XopcSideChatPendingCreate {
  parentConversationId: string;
  selections?: XopcSideChatSelection[];
}

@ObservedV2
export class XopcSideChatStore {
  @Trace items: XopcSideChatView[] = [];
  @Trace limit: number = 100;
  @Trace openId: string = '';
  @Trace sheetOpen: boolean = false;
  @Trace quotaSheetOpen: boolean = false;
  @Trace quotaError: string = '';
  @Trace creating: boolean = false;
  @Trace revision: number = 0;
  @Trace clockOffsetMs: number = 0;

  private gatewayScope: string = '';
  private rowsById: Map<string, XopcChatRow[]> = new Map<string, XopcChatRow[]>();
  private liveRowById: Map<string, XopcChatRow> = new Map<string, XopcChatRow>();
  private draftsById: Map<string, XopcSideChatDraft> = new Map<string, XopcSideChatDraft>();
  private readingsById: Map<string, XopcSideChatReadingSnapshot> = new Map<string, XopcSideChatReadingSnapshot>();
  private endedById: Map<string, XopcSideChatEndedReason> = new Map<string, XopcSideChatEndedReason>();
  private promotedConversationById: Map<string, string> = new Map<string, string>();
  private unreadIds: Set<string> = new Set<string>();
  private loadingIds: Set<string> = new Set<string>();
  private sendingIds: Set<string> = new Set<string>();
  private promotingIds: Set<string> = new Set<string>();
  private sendInFlightById: Map<string, number> = new Map<string, number>();
  private sendChainById: Map<string, Promise<void>> = new Map<string, Promise<void>>();
  private stoppingIds: Set<string> = new Set<string>();
  private errorById: Map<string, string> = new Map<string, string>();
  private noticeById: Map<string, string> = new Map<string, string>();
  private subscribedTopics: Set<string> = new Set<string>();
  private pendingCreateAfterQuota?: XopcSideChatPendingCreate;
  private heartbeatTimer: number = -1;
  private syncing: boolean = false;
  private realtimeBound: boolean = false;
  private unsubscribeEvents?: () => void;
  private unsubscribeGaps?: () => void;

  private bump(): void {
    this.revision++;
  }

  private ensureRealtimeBound(): void {
    if (this.realtimeBound) return;
    this.realtimeBound = true;
    this.unsubscribeEvents = realtimeClient.addEventListener((event: XopcEvent): void => {
      this.handleRealtimeEvent(event);
    });
    this.unsubscribeGaps = realtimeClient.addGapListener((topic: string): void => {
      this.handleRealtimeGap(topic);
    });
  }

  private checkGatewayScope(): void {
    const current = gatewaySession.currentProfile()?.gatewayId || '';
    if (current && this.gatewayScope && current !== this.gatewayScope) {
      this.reset();
    }
    if (current) this.gatewayScope = current;
  }

  reset(): void {
    this.stopHeartbeat();
    this.subscribedTopics.forEach((topic: string): void => {
      realtimeClient.unsubscribe(topic);
    });
    this.subscribedTopics.clear();
    this.items = [];
    this.openId = '';
    this.sheetOpen = false;
    this.quotaSheetOpen = false;
    this.quotaError = '';
    this.creating = false;
    this.rowsById.clear();
    this.liveRowById.clear();
    this.draftsById.clear();
    this.readingsById.clear();
    this.endedById.clear();
    this.promotedConversationById.clear();
    this.unreadIds.clear();
    this.loadingIds.clear();
    this.sendingIds.clear();
    this.promotingIds.clear();
    this.sendInFlightById.clear();
    this.sendChainById.clear();
    this.stoppingIds.clear();
    this.errorById.clear();
    this.noticeById.clear();
    this.pendingCreateAfterQuota = undefined;
    this.bump();
  }

  activeItems(): XopcSideChatView[] {
    return this.items.filter((item: XopcSideChatView): boolean => !this.endedById.has(item.id));
  }

  itemsForParent(parentConversationId: string): XopcSideChatView[] {
    if (!parentConversationId) return [];
    const filtered = this.items.filter((item: XopcSideChatView): boolean =>
      item.parentConversationId === parentConversationId);
    return sortSideChatsForCollar(filtered, this.unreadIds);
  }

  hasAttentionForParent(parentConversationId: string): boolean {
    return this.items.some((item: XopcSideChatView): boolean =>
      item.parentConversationId === parentConversationId
      && !this.endedById.has(item.id)
      && sideChatNeedsAttention(item));
  }

  getItem(id: string): XopcSideChatView | undefined {
    return this.items.find((entry: XopcSideChatView): boolean => entry.id === id);
  }

  isUnread(id: string): boolean { return this.unreadIds.has(id); }
  isLoading(id: string): boolean { return this.loadingIds.has(id); }
  isSending(id: string): boolean { return this.sendingIds.has(id); }
  isPromoting(id: string): boolean { return this.promotingIds.has(id); }
  isStopping(id: string): boolean { return this.stoppingIds.has(id); }
  hasMessages(id: string): boolean { return hasSideChatMessages(this.getItem(id), this.rowsFor(id)); }
  hasDraft(id: string): boolean { return hasSideChatDraft(this.draftFor(id)); }
  isBusyForPromote(id: string): boolean { return sideChatIsBusyForPromote(this.getItem(id), this.sendingIds.has(id)); }
  canPromote(id: string): boolean {
    return canPromoteSideChat(
      this.getItem(id),
      this.rowsFor(id),
      this.endedById.has(id),
      this.promotingIds.has(id),
      this.sendingIds.has(id),
    );
  }
  endedReason(id: string): XopcSideChatEndedReason | undefined { return this.endedById.get(id); }
  promotedConversationId(id: string): string { return this.promotedConversationById.get(id) || ''; }
  errorFor(id: string): string { return this.errorById.get(id) || ''; }
  noticeFor(id: string): string { return this.noticeById.get(id) || ''; }
  readingTruncated(id: string): boolean { return this.readingsById.get(id)?.truncated === true; }

  rowsFor(id: string): XopcChatRow[] {
    const persisted = (this.rowsById.get(id) || this.readingsById.get(id)?.rows || [])
      .filter((row: XopcChatRow): boolean => isSideChatDisplayableRow(row));
    const live = this.liveRowById.get(id);
    if (!live) return persisted;
    return persisted.concat([live]);
  }

  draftFor(id: string): XopcSideChatDraft {
    return this.draftsById.get(id) || { text: '', attachments: [] };
  }

  setDraftText(id: string, text: string): void {
    const existing = this.draftFor(id);
    this.draftsById.set(id, { text, attachments: existing.attachments });
    this.bump();
  }

  setDraftAttachments(id: string, attachments: XopcChatAttachment[]): void {
    const existing = this.draftFor(id);
    this.draftsById.set(id, { text: existing.text, attachments });
    this.bump();
  }

  isEmpty(id: string): boolean {
    return isSideChatEmpty(this.getItem(id), this.rowsFor(id), this.draftFor(id));
  }

  setNotice(id: string, notice: string): void {
    if (notice) this.noticeById.set(id, notice);
    else this.noticeById.delete(id);
    this.bump();
  }

  clearError(id: string): void {
    if (this.errorById.has(id)) {
      this.errorById.delete(id);
      this.bump();
    }
  }

  openSheet(sideChatId: string): void {
    this.ensureRealtimeBound();
    this.openId = sideChatId;
    this.sheetOpen = true;
    this.unreadIds.delete(sideChatId);
    this.syncSubscriptions();
    this.bump();
    if (!this.endedById.has(sideChatId)) {
      void this.refreshDetail(sideChatId);
    }
  }

  collapseSheet(): void {
    if (!this.sheetOpen) return;
    this.sheetOpen = false;
    this.syncSubscriptions();
    this.bump();
  }

  closeQuotaSheet(): void {
    if (!this.quotaSheetOpen && !this.quotaError && !this.pendingCreateAfterQuota) return;
    this.quotaSheetOpen = false;
    this.quotaError = '';
    this.pendingCreateAfterQuota = undefined;
  }

  async syncAll(): Promise<void> {
    this.checkGatewayScope();
    if (!gatewaySession.currentProfile() || this.syncing) return;
    this.ensureRealtimeBound();
    this.syncing = true;
    try {
      const response = await sideChatRepository.list();
      if (response.serverNow) {
        const serverMs = Date.parse(response.serverNow);
        if (Number.isFinite(serverMs)) this.clockOffsetMs = serverMs - Date.now();
      }
      if (response.limit > 0) this.limit = response.limit;
      const incoming = response.sideChats || [];
      const incomingIds = new Set<string>(incoming.map((item: XopcSideChatView): string => item.id));
      const merged: XopcSideChatView[] = incoming.slice();
      for (let i = 0; i < this.items.length; i++) {
        const old = this.items[i];
        if (incomingIds.has(old.id)) continue;
        // Keep locally open or ended reading copies instead of silently disappearing under the user.
        if (this.endedById.has(old.id) || (this.sheetOpen && this.openId === old.id)) {
          if (!this.endedById.has(old.id)) {
            this.markEnded(old.id, 'unavailable');
          }
          merged.push(old);
        } else {
          this.cleanupLocalOnly(old.id);
        }
      }
      this.items = merged;
      this.syncSubscriptions();
      this.syncHeartbeatTimer();
      this.bump();
    } catch (_) {
      // Transient network failures keep existing local view intact.
    } finally {
      this.syncing = false;
    }
  }

  async createAndOpen(
    parentConversationId: string,
    selections?: XopcSideChatSelection[],
  ): Promise<XopcSideChatView | undefined> {
    this.checkGatewayScope();
    if (!parentConversationId || this.creating) return undefined;
    this.ensureRealtimeBound();
    this.creating = true;
    try {
      const created = await sideChatRepository.create(parentConversationId, selections);
      this.upsertItem(created);
      this.rowsById.set(created.id, []);
      this.openSheet(created.id);
      this.syncHeartbeatTimer();
      return created;
    } catch (error) {
      const parsed = this.extractError(error);
      if (parsed.code === 'LIMIT_REACHED') {
        this.pendingCreateAfterQuota = { parentConversationId, selections };
        this.quotaError = '';
        this.quotaSheetOpen = true;
        void this.syncAll();
        return undefined;
      }
      throw error as Error;
    } finally {
      this.creating = false;
    }
  }

  async retryPendingCreateAfterCleanup(): Promise<boolean> {
    const pending = this.pendingCreateAfterQuota;
    if (!pending) return false;
    this.pendingCreateAfterQuota = undefined;
    this.quotaSheetOpen = false;
    try {
      const created = await this.createAndOpen(pending.parentConversationId, pending.selections);
      return !!created;
    } catch (error) {
      this.quotaError = this.extractError(error).message;
      this.quotaSheetOpen = true;
      return false;
    }
  }

  async refreshDetail(sideChatId: string): Promise<void> {
    if (!sideChatId || this.endedById.has(sideChatId)) return;
    this.loadingIds.add(sideChatId);
    this.bump();
    try {
      const detail = await sideChatRepository.get(sideChatId);
      const messages = await sideChatRepository.getMessages(sideChatId);
      if (this.endedById.has(sideChatId)) return;
      this.upsertItem(detail);
      const rows = this.toChatRows(sideChatId, messages);
      this.rowsById.set(sideChatId, rows);
      this.rememberReading(sideChatId, rows);
      if (!detail.runId && detail.status === 'idle') {
        this.liveRowById.delete(sideChatId);
      }
      this.errorById.delete(sideChatId);
      this.syncSubscriptions();
      this.bump();
    } catch (error) {
      this.handleMutationError(sideChatId, error);
    } finally {
      this.loadingIds.delete(sideChatId);
      this.bump();
    }
  }

  private freezeLiveRow(sideChatId: string): XopcChatRow[] {
    const existing = this.rowsById.get(sideChatId) || [];
    const staleLive = this.liveRowById.get(sideChatId);
    if (!staleLive) return existing;
    this.liveRowById.delete(sideChatId);
    const liveText = chatAnswerText(staleLive).trim();
    const lastRow = existing[existing.length - 1];
    const alreadySaved = !!lastRow && lastRow.role === 'assistant' &&
      (lastRow.id === staleLive.id || (!!liveText && lastRow.text.trim() === liveText));
    if (!alreadySaved && liveText) {
      staleLive.live = false;
      const next = existing.concat([staleLive]);
      this.rowsById.set(sideChatId, next);
      return next;
    }
    return existing;
  }

  async sendMessage(sideChatId: string): Promise<boolean> {
    const item = this.getItem(sideChatId);
    if (!item || this.endedById.has(sideChatId) || this.promotingIds.has(sideChatId)) return false;
    const draft = this.draftFor(sideChatId);
    const content = draft.text.trim();
    const wireAttachments: XopcInputAttachment[] = draft.attachments.map((att: XopcChatAttachment): XopcInputAttachment => ({
      type: att.type,
      name: att.name,
      mimeType: att.mimeType,
      size: att.size,
      data: att.data,
    }));
    if (!content && wireAttachments.length === 0) return false;
    if (estimateTextBytes(content) > SIDE_CHAT_DRAFT_MAX_BYTES) {
      this.errorById.set(sideChatId, 'DRAFT_TOO_LONG');
      this.bump();
      return false;
    }

    const savedDraft: XopcSideChatDraft = { text: draft.text, attachments: draft.attachments.slice() };
    const clientMessageId = 'sc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    this.draftsById.set(sideChatId, { text: '', attachments: [] });
    this.errorById.delete(sideChatId);
    this.sendInFlightById.set(sideChatId, (this.sendInFlightById.get(sideChatId) || 0) + 1);
    this.sendingIds.add(sideChatId);

    const optimistic: XopcChatRow = {
      id: clientMessageId,
      role: 'user',
      text: content,
      timestampMs: Date.now(),
    };
    const baseRows = this.freezeLiveRow(sideChatId);
    this.rowsById.set(sideChatId, baseRows.concat([optimistic]));
    if (!item.preview && content) {
      this.patchLocalItem(sideChatId, (entry: XopcSideChatView): void => {
        entry.preview = content.slice(0, 80);
      });
    }
    this.bump();

    const previous: Promise<void> = this.sendChainById.get(sideChatId) ?? Promise.resolve();
    let release: () => void = (): void => {};
    this.sendChainById.set(sideChatId, new Promise<void>((resolve: () => void): void => { release = resolve; }));
    await previous;

    try {
      const latest = this.getItem(sideChatId);
      if (!latest || this.endedById.has(sideChatId)) return false;
      const isSteer = sideChatIsRunning(latest);
      const result = await sideChatRepository.sendInput(
        sideChatId,
        content,
        wireAttachments.length > 0 ? wireAttachments : undefined,
        isSteer ? 'steer' : 'next',
        clientMessageId,
      );
      this.patchLocalItem(sideChatId, (entry: XopcSideChatView): void => {
        entry.status = 'running';
        entry.runId = result.runId;
        entry.clarification = undefined;
        entry.expiresAt = null;
        entry.lastActiveAt = new Date().toISOString();
      });
      this.syncSubscriptions();
      this.bump();
      return true;
    } catch (error) {
      // Restore draft losslessly and remove optimistic bubble.
      const currentDraft = this.draftFor(sideChatId);
      const restoredText = currentDraft.text ? savedDraft.text + '\n' + currentDraft.text : savedDraft.text;
      this.draftsById.set(sideChatId, {
        text: restoredText,
        attachments: savedDraft.attachments.concat(currentDraft.attachments),
      });
      const rows = (this.rowsById.get(sideChatId) || []).filter((r: XopcChatRow): boolean => r.id !== clientMessageId);
      this.rowsById.set(sideChatId, rows);
      this.handleMutationError(sideChatId, error);
      return false;
    } finally {
      const remaining = Math.max(0, (this.sendInFlightById.get(sideChatId) || 1) - 1);
      this.sendInFlightById.set(sideChatId, remaining);
      if (remaining === 0) {
        this.sendingIds.delete(sideChatId);
      }
      release();
      this.bump();
    }
  }

  async abortRun(sideChatId: string): Promise<void> {
    const item = this.getItem(sideChatId);
    if (!item || this.stoppingIds.has(sideChatId)) return;
    this.stoppingIds.add(sideChatId);
    this.bump();
    try {
      await sideChatRepository.abort(sideChatId, item.runId);
      this.patchLocalItem(sideChatId, (entry: XopcSideChatView): void => {
        entry.clarification = undefined;
      });
    } catch (error) {
      this.handleMutationError(sideChatId, error);
    } finally {
      this.stoppingIds.delete(sideChatId);
      this.bump();
    }
  }

  async answerClarification(sideChatId: string, requestId: string, command: XopcClarificationCommand): Promise<void> {
    if (this.endedById.has(sideChatId)) return;
    try {
      await sideChatRepository.answerClarification(sideChatId, requestId, command);
      this.patchLocalItem(sideChatId, (entry: XopcSideChatView): void => {
        entry.clarification = undefined;
        entry.status = 'running';
      });
      this.bump();
      void this.refreshDetail(sideChatId);
    } catch (error) {
      this.handleMutationError(sideChatId, error);
      throw error as Error;
    }
  }

  async updateConfig(sideChatId: string, patch: XopcSideChatConfigPatch): Promise<XopcSideChatView | undefined> {
    if (this.endedById.has(sideChatId)) return undefined;
    try {
      const updated = await sideChatRepository.patchConfig(sideChatId, patch);
      this.upsertItem(updated);
      this.errorById.delete(sideChatId);
      this.bump();
      return updated;
    } catch (error) {
      this.handleMutationError(sideChatId, error);
      return undefined;
    }
  }

  async extend(sideChatId: string): Promise<boolean> {
    if (this.endedById.has(sideChatId)) return false;
    try {
      const updated = await sideChatRepository.extend(sideChatId);
      this.upsertItem(updated);
      this.errorById.delete(sideChatId);
      this.bump();
      return true;
    } catch (error) {
      this.handleMutationError(sideChatId, error);
      return false;
    }
  }

  async promote(sideChatId: string): Promise<string | undefined> {
    if (this.endedById.has(sideChatId)) return this.promotedConversationById.get(sideChatId);
    if (!this.canPromote(sideChatId)) return undefined;
    this.promotingIds.add(sideChatId);
    this.errorById.delete(sideChatId);
    this.bump();
    try {
      const result = await sideChatRepository.promote(sideChatId);
      this.promotedConversationById.set(sideChatId, result.conversationId);
      this.markEnded(sideChatId, 'promoted');
      this.syncSubscriptions();
      this.syncHeartbeatTimer();
      return result.conversationId;
    } catch (error) {
      this.handleMutationError(sideChatId, error);
      return undefined;
    } finally {
      this.promotingIds.delete(sideChatId);
      this.bump();
    }
  }

  async dispose(sideChatId: string): Promise<boolean> {
    const wasEnded = this.endedById.has(sideChatId);
    try {
      if (!wasEnded) {
        await sideChatRepository.dispose(sideChatId);
      }
      this.removeCompletely(sideChatId);
      return true;
    } catch (error) {
      const parsed = this.extractError(error);
      if (parsed.status === 404 || parsed.status === 410) {
        this.removeCompletely(sideChatId);
        return true;
      }
      this.errorById.set(sideChatId, parsed.message);
      this.bump();
      return false;
    }
  }

  async clearAllIdle(): Promise<number> {
    const idleIds = this.activeItems()
      .filter((item: XopcSideChatView): boolean => !sideChatIsRunning(item) && !sideChatNeedsAttention(item))
      .map((item: XopcSideChatView): string => item.id);
    let removed = 0;
    for (let i = 0; i < idleIds.length; i++) {
      const ok = await this.dispose(idleIds[i]);
      if (ok) removed++;
    }
    return removed;
  }

  async recreateFromEnded(oldId: string): Promise<XopcSideChatView | undefined> {
    const oldItem = this.getItem(oldId);
    if (!oldItem) return undefined;
    const oldDraft = this.draftFor(oldId);
    const created = await sideChatRepository.create(oldItem.parentConversationId);
    this.removeCompletely(oldId);
    this.upsertItem(created);
    this.rowsById.set(created.id, []);
    if (oldDraft.text || oldDraft.attachments.length > 0) {
      this.draftsById.set(created.id, { text: oldDraft.text, attachments: oldDraft.attachments.slice() });
    }
    this.openSheet(created.id);
    this.syncHeartbeatTimer();
    return created;
  }

  onForegroundChanged(foreground: boolean): void {
    if (foreground) {
      void this.syncAll();
      this.syncHeartbeatTimer();
    } else {
      this.stopHeartbeat();
    }
  }

  private removeCompletely(sideChatId: string): void {
    this.items = this.items.filter((item: XopcSideChatView): boolean => item.id !== sideChatId);
    this.cleanupLocalOnly(sideChatId);
    if (this.openId === sideChatId) {
      this.openId = '';
      this.sheetOpen = false;
    }
    this.syncSubscriptions();
    this.syncHeartbeatTimer();
    this.bump();
  }

  private cleanupLocalOnly(sideChatId: string): void {
    this.rowsById.delete(sideChatId);
    this.liveRowById.delete(sideChatId);
    this.draftsById.delete(sideChatId);
    this.readingsById.delete(sideChatId);
    this.endedById.delete(sideChatId);
    this.promotedConversationById.delete(sideChatId);
    this.unreadIds.delete(sideChatId);
    this.loadingIds.delete(sideChatId);
    this.sendingIds.delete(sideChatId);
    this.promotingIds.delete(sideChatId);
    this.sendInFlightById.delete(sideChatId);
    this.sendChainById.delete(sideChatId);
    this.stoppingIds.delete(sideChatId);
    this.errorById.delete(sideChatId);
    this.noticeById.delete(sideChatId);
  }

  private markEnded(sideChatId: string, reason: XopcSideChatEndedReason): void {
    this.endedById.set(sideChatId, reason);
    this.liveRowById.delete(sideChatId);
    const rows = this.rowsById.get(sideChatId);
    if (rows) this.rememberReading(sideChatId, rows);
    this.patchLocalItem(sideChatId, (entry: XopcSideChatView): void => {
      entry.status = 'idle';
      entry.runId = undefined;
      entry.clarification = undefined;
    });
  }

  private rememberReading(sideChatId: string, rows: XopcChatRow[]): void {
    const snap = buildSideChatReadingSnapshot(sideChatId, rows, Date.now());
    this.readingsById.set(sideChatId, snap);
    pruneSideChatReadings(this.readingsById, this.openId || undefined);
  }

  private upsertItem(view: XopcSideChatView): void {
    if (view.serverNow) {
      const serverMs = Date.parse(view.serverNow);
      if (Number.isFinite(serverMs)) this.clockOffsetMs = serverMs - Date.now();
    }
    const idx = this.items.findIndex((item: XopcSideChatView): boolean => item.id === view.id);
    if (idx >= 0) {
      const copy = this.items.slice();
      copy[idx] = view;
      this.items = copy;
    } else {
      this.items = [view].concat(this.items);
    }
  }

  private patchLocalItem(sideChatId: string, mutator: (entry: XopcSideChatView) => void): void {
    const idx = this.items.findIndex((item: XopcSideChatView): boolean => item.id === sideChatId);
    if (idx < 0) return;
    const copy = this.items.slice();
    const current = copy[idx];
    const cloned: XopcSideChatView = {
      id: current.id,
      parentConversationId: current.parentConversationId,
      parentTitle: current.parentTitle,
      preview: current.preview,
      clientInstanceId: current.clientInstanceId,
      status: current.status,
      createdAt: current.createdAt,
      lastActiveAt: current.lastActiveAt,
      lastSeenAt: current.lastSeenAt,
      expiresAt: current.expiresAt,
      serverNow: current.serverNow,
      runId: current.runId,
      clarification: current.clarification,
      messageCount: current.messageCount,
      context: current.context,
      config: current.config,
    };
    mutator(cloned);
    copy[idx] = cloned;
    this.items = copy;
  }

  private toChatRows(sideChatId: string, messages: XopcMessage[]): XopcChatRow[] {
    const session: XopcSessionDetail = { key: sideChatId, messages };
    const pagination: XopcHistoryPagination = { hasMore: false };
    const history: XopcHistory = { session, pagination };
    return projectSideChatRows(historyRows(history, 'side:' + sideChatId));
  }

  private handleRealtimeEvent(event: XopcEvent): void {
    if (event.topic.startsWith('side-chat:')) {
      const parts = event.topic.split(':');
      const sideChatId = parts[parts.length - 1] || '';
      if (event.event === 'expired' && sideChatId && this.getItem(sideChatId)) {
        const payload = event.data as XopcSideChatExpiryPayload;
        const reason: XopcSideChatEndedReason = payload?.reason === 'waiting' ? 'waiting' : 'idle';
        this.markEnded(sideChatId, reason);
        this.syncSubscriptions();
        this.syncHeartbeatTimer();
        this.bump();
      }
      return;
    }
    if (!event.topic.startsWith('run:')) return;
    const runId = event.topic.slice('run:'.length);
    const owner = this.items.find((item: XopcSideChatView): boolean =>
      item.runId === runId && !this.endedById.has(item.id));
    if (!owner) return;

    const sideChatId = owner.id;
    const envelope = event.data as XopcStreamEvent;
    const payload: XopcStreamPayload = envelope?.payload || {};
    if (!(this.sheetOpen && this.openId === sideChatId)) {
      this.unreadIds.add(sideChatId);
    }

    if (event.event === 'user_message') {
      const baseRows = this.freezeLiveRow(sideChatId);
      const userMsg = streamUserMessage(payload);
      if (userMsg) {
        const cid = userMsg.metadata?.clientMessageId || '';
        const rowId = cid || ('sc-steer-' + Date.now().toString(36));
        const rawMedia = streamUserMessageRawMedia(userMsg);
        const media = rawMedia.length ? chatAttachments(rawMedia, rowId) : [];
        const existingIndex = cid
          ? baseRows.findIndex((r: XopcChatRow): boolean => r.id === cid)
          : -1;
        if (existingIndex >= 0) {
          const existingRow = baseRows[existingIndex];
          if (media.length && (!existingRow.media || existingRow.media.length === 0)) {
            existingRow.media = media;
            this.rowsById.set(sideChatId, baseRows.slice());
          }
        } else {
          const text = streamUserMessageText(userMsg).trim();
          if (text || media.length > 0) {
            const steerRow: XopcChatRow = {
              id: rowId,
              role: 'user',
              text,
              media: media.length ? media : undefined,
              timestampMs: userMsg.timestamp ?? Date.now(),
            };
            this.rowsById.set(sideChatId, baseRows.concat([steerRow]));
          }
        }
        this.bump();
      } else {
        void this.refreshDetail(sideChatId);
      }
      return;
    }
    if (event.event === 'clarify_request') {
      void this.refreshDetail(sideChatId);
      return;
    }
    if (event.event === 'error') {
      const errorMsg = streamErrorMessage(payload);
      if (errorMsg) this.errorById.set(sideChatId, errorMsg);
    }
    const reduced = reduceChatStream(this.liveRowById.get(sideChatId), event.event, payload, runId);
    this.liveRowById.set(sideChatId, reduced);

    if (event.event === 'run_end') {
      this.patchLocalItem(sideChatId, (entry: XopcSideChatView): void => {
        entry.status = 'idle';
        entry.runId = undefined;
        entry.clarification = undefined;
      });
      this.syncSubscriptions();
      void this.refreshDetail(sideChatId);
    }
    this.bump();
  }

  private handleRealtimeGap(topic: string): void {
    if (topic.startsWith('side-chat:')) {
      const parts = topic.split(':');
      const id = parts[parts.length - 1] || '';
      if (id && this.getItem(id)) void this.refreshDetail(id);
      return;
    }
    if (topic.startsWith('run:')) {
      const runId = topic.slice('run:'.length);
      const owner = this.items.find((item: XopcSideChatView): boolean => item.runId === runId);
      if (owner) void this.refreshDetail(owner.id);
    }
  }

  private syncSubscriptions(): void {
    const desired = new Set<string>();
    const clientId = sideChatRepository.clientInstanceId();
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (this.endedById.has(item.id)) continue;
      if (item.runId || (this.sheetOpen && this.openId === item.id)) {
        desired.add('side-chat:' + clientId + ':' + item.id);
      }
      if (item.runId) {
        desired.add('run:' + item.runId);
      }
    }
    this.subscribedTopics.forEach((topic: string): void => {
      if (!desired.has(topic)) {
        realtimeClient.unsubscribe(topic);
        this.subscribedTopics.delete(topic);
      }
    });
    desired.forEach((topic: string): void => {
      if (!this.subscribedTopics.has(topic)) {
        realtimeClient.subscribe(topic);
        this.subscribedTopics.add(topic);
      }
    });
  }

  private syncHeartbeatTimer(): void {
    const hasActive = this.activeItems().length > 0;
    if (!hasActive || !layoutState.foreground) {
      this.stopHeartbeat();
      return;
    }
    if (this.heartbeatTimer !== -1) return;
    this.heartbeatTimer = setInterval((): void => {
      if (!layoutState.foreground || this.activeItems().length === 0) {
        this.stopHeartbeat();
        return;
      }
      void this.sendForegroundHeartbeats();
    }, 60000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== -1) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = -1;
    }
  }

  private async sendForegroundHeartbeats(): Promise<void> {
    const targetId = this.sheetOpen && this.openId && !this.endedById.has(this.openId)
      ? this.openId
      : '';
    if (targetId) {
      try {
        const updated = await sideChatRepository.heartbeat(targetId);
        this.upsertItem(updated);
        this.bump();
      } catch (error) {
        this.handleMutationError(targetId, error);
      }
    } else {
      await this.syncAll();
    }
  }

  private extractError(error: Object): XopcSideChatErrorInfo {
    if (error instanceof XopcHttpError) {
      return parseSideChatHttpError(error.status, error.body, error.message);
    }
    const err = error as Error;
    return { status: 0, code: 'UNKNOWN', message: err?.message || 'REQUEST_FAILED' };
  }

  private handleMutationError(sideChatId: string, error: Object): void {
    const parsed = this.extractError(error);
    if (parsed.status === 410 || parsed.code === 'EXPIRED') {
      const reason: XopcSideChatEndedReason = parsed.reason === 'waiting' ? 'waiting' : 'idle';
      this.markEnded(sideChatId, reason);
      this.syncSubscriptions();
      this.syncHeartbeatTimer();
      this.bump();
      return;
    }
    if (parsed.status === 404 || parsed.code === 'NOT_FOUND') {
      this.markEnded(sideChatId, 'unavailable');
      this.syncSubscriptions();
      this.syncHeartbeatTimer();
      this.bump();
      return;
    }
    this.errorById.set(sideChatId, parsed.message);
    this.bump();
  }
}

export const sideChatStore: XopcSideChatStore = new XopcSideChatStore();
