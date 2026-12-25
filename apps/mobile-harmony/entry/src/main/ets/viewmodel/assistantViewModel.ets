import {
  XopcAssistantReadRequest,
  XopcAssistantReadTarget,
  XopcAssistantRecord,
  XopcAssistantResponse,
  XopcAssistantUnreadResponse,
  XopcAssistantUnreadSnapshot,
  XopcConversationUnreadItem,
  XopcConversationUnreadSummary,
  XopcConversationUnreadSummaryResponse,
  XopcReadAllConversationsRequest,
  XopcSessionUnreadEventData,
} from '../model/assistant';
import { XopcEvent } from '../model/realtime';
import { gatewaySession } from '../service/gatewaySession';

export function resolveSessionRowUnreadCount(
  live: XopcConversationUnreadItem | undefined,
  fallback: number | undefined,
  summaryLoaded: boolean,
): number {
  if (live !== undefined) return Math.max(0, live.unreadCount);
  return summaryLoaded ? 0 : Math.max(0, fallback ?? 0);
}

export function resolveSessionRowActiveRun(
  live: XopcConversationUnreadItem | undefined,
  fallback: boolean | undefined,
  summaryLoaded: boolean,
): boolean {
  if (live !== undefined) return live.hasActiveRun;
  return summaryLoaded ? false : (fallback ?? false);
}

@ObservedV2
export class XopcAssistantViewModel {
  @Trace record: XopcAssistantRecord | null = null;
  @Trace loading: boolean = false;
  @Trace creating: boolean = false;
  @Trace error: string = '';
  @Trace unreadSnapshot: XopcAssistantUnreadSnapshot | null = null;
  @Trace assistantActiveRun: boolean = false;
  @Trace conversationsTotalUnread: number = 0;
  @Trace conversationsActiveRunCount: number = 0;
  @Trace unreadVersion: number = 0;
  @Trace unreadSummaryLoaded: boolean = false;
  @Trace unreadByConversation: Map<string, XopcConversationUnreadItem> = new Map<string, XopcConversationUnreadItem>();
  private requestRevision: number = 0;
  private unreadConnection: number = -1;
  private unreadRevision: number = 0;
  private pendingCreate?: Promise<XopcAssistantRecord | null>;

  unreadItemFor(conversationId: string): XopcConversationUnreadItem | undefined {
    return this.unreadByConversation.get(conversationId);
  }

  unreadSnapshotFor(conversationId: string): XopcAssistantUnreadSnapshot | null {
    if (!conversationId) return null;
    if (this.unreadSnapshot?.conversationId === conversationId) return this.unreadSnapshot;
    const item = this.unreadByConversation.get(conversationId);
    if (!item) return null;
    return {
      conversationId: item.conversationId,
      transcriptId: item.transcriptId,
      lastSeq: item.lastSeq,
      unreadCount: item.unreadCount,
    };
  }

  async refresh(): Promise<void> {
    const revision = ++this.requestRevision;
    const connection = gatewaySession.connectionRevision();
    this.loading = true;
    this.error = '';
    try {
      const response = JSON.parse(await gatewaySession.request('/api/assistant')) as XopcAssistantResponse;
      gatewaySession.assertConnection(connection);
      if (revision !== this.requestRevision) return;
      if (!response.ok) throw new Error(response.error ?? 'ASSISTANT_UNAVAILABLE');
      this.record = response.payload;
    } catch (error) {
      if (revision === this.requestRevision) { this.record = null; this.error = (error as Error).message; }
    } finally {
      if (revision === this.requestRevision) this.loading = false;
    }
  }

  async openOrCreate(): Promise<XopcAssistantRecord | null> {
    if (this.record?.state === 'ready') return this.record;
    if (this.pendingCreate) return this.pendingCreate;
    const pending = this.createAssistant();
    this.pendingCreate = pending;
    try { return await pending; }
    finally { if (this.pendingCreate === pending) this.pendingCreate = undefined; }
  }

  async refreshUnread(
    viewedAssistant: () => XopcAssistantReadTarget | undefined,
    viewedSession?: () => XopcAssistantReadTarget | undefined,
  ): Promise<void> {
    const revision = ++this.unreadRevision;
    const connection = gatewaySession.connectionRevision();
    if (connection !== this.unreadConnection) {
      this.unreadConnection = connection;
      this.resetUnreadState();
    }
    try {
      const response = JSON.parse(
        await gatewaySession.request('/api/sessions/unread-summary'),
      ) as XopcConversationUnreadSummaryResponse;
      gatewaySession.assertConnection(connection);
      if (!response.ok || !response.payload || revision !== this.unreadRevision) return;
      this.applySummary(response.payload);
      await this.acknowledgeViewed(connection, revision, viewedAssistant(), viewedSession ? viewedSession() : undefined);
    } catch (_) { /* Keep the last server-confirmed count until the next refresh. */ }
  }

  async acknowledgeCurrentTargets(
    viewedAssistant?: XopcAssistantReadTarget,
    viewedSession?: XopcAssistantReadTarget,
  ): Promise<void> {
    const connection = gatewaySession.connectionRevision();
    if (connection !== this.unreadConnection) return;
    await this.acknowledgeViewed(connection, this.unreadRevision, viewedAssistant, viewedSession);
  }

  async markConversationRead(conversationId: string, transcriptId: string, lastSeq: number): Promise<void> {
    if (!conversationId || !transcriptId) return;
    const connection = gatewaySession.connectionRevision();
    const prevMap = new Map<string, XopcConversationUnreadItem>(this.unreadByConversation);
    const prevTotal = this.conversationsTotalUnread;
    const existing = this.unreadByConversation.get(conversationId);
    if (existing && existing.unreadCount > 0 && lastSeq >= existing.lastSeq) {
      const nextMap = new Map<string, XopcConversationUnreadItem>(this.unreadByConversation);
      if (existing.hasActiveRun || !this.unreadSummaryLoaded) {
        nextMap.set(conversationId, {
          conversationId: existing.conversationId,
          transcriptId: existing.transcriptId,
          lastSeq: existing.lastSeq,
          unreadCount: 0,
          hasActiveRun: existing.hasActiveRun,
        });
      } else {
        nextMap.delete(conversationId);
      }
      this.unreadByConversation = nextMap;
      this.recomputeConversationTotals();
    }
    try {
      const body: XopcAssistantReadRequest = { transcriptId, lastSeq };
      const encoded = encodeURIComponent(conversationId);
      const confirmed = JSON.parse(
        await gatewaySession.request('/api/sessions/' + encoded + '/read', 'POST', JSON.stringify(body)),
      ) as XopcAssistantUnreadResponse;
      gatewaySession.assertConnection(connection);
      if (confirmed.ok && confirmed.payload) {
        const activeRun = this.unreadByConversation.get(conversationId)?.hasActiveRun ?? false;
        const nextMap = new Map<string, XopcConversationUnreadItem>(this.unreadByConversation);
        if (confirmed.payload.unreadCount > 0 || activeRun || !this.unreadSummaryLoaded) {
          nextMap.set(conversationId, {
            conversationId: confirmed.payload.conversationId,
            transcriptId: confirmed.payload.transcriptId,
            lastSeq: confirmed.payload.lastSeq,
            unreadCount: confirmed.payload.unreadCount,
            hasActiveRun: activeRun,
          });
        } else {
          nextMap.delete(conversationId);
        }
        this.unreadByConversation = nextMap;
        this.recomputeConversationTotals();
      }
    } catch (_) {
      if (gatewaySession.connectionRevision() === connection) {
        this.unreadByConversation = prevMap;
        this.conversationsTotalUnread = prevTotal;
        this.unreadVersion++;
      }
    }
  }

  async markAssistantAllRead(): Promise<boolean> {
    const connection = gatewaySession.connectionRevision();
    const prev: XopcAssistantUnreadSnapshot | null = this.unreadSnapshot ? {
      conversationId: this.unreadSnapshot.conversationId,
      transcriptId: this.unreadSnapshot.transcriptId,
      lastSeq: this.unreadSnapshot.lastSeq,
      unreadCount: this.unreadSnapshot.unreadCount,
    } : null;
    let rollbackSnapshot: XopcAssistantUnreadSnapshot | null = prev;
    try {
      let target = prev;
      if (!target || !target.transcriptId || target.lastSeq <= 0) {
        const fetched = JSON.parse(
          await gatewaySession.request('/api/assistant/unread'),
        ) as XopcAssistantUnreadResponse;
        gatewaySession.assertConnection(connection);
        if (!fetched.ok || !fetched.payload) {
          return false;
        }
        target = fetched.payload;
        rollbackSnapshot = {
          conversationId: target.conversationId,
          transcriptId: target.transcriptId,
          lastSeq: target.lastSeq,
          unreadCount: target.unreadCount,
        };
        this.unreadSnapshot = {
          conversationId: target.conversationId,
          transcriptId: target.transcriptId,
          lastSeq: target.lastSeq,
          unreadCount: target.unreadCount,
        };
        this.unreadVersion++;
        if (target.unreadCount <= 0) {
          return true;
        }
        if (!target.transcriptId) {
          return false;
        }
      }

      this.unreadSnapshot = {
        conversationId: target.conversationId,
        transcriptId: target.transcriptId,
        lastSeq: target.lastSeq,
        unreadCount: 0,
      };
      this.unreadVersion++;

      const body: XopcAssistantReadRequest = {
        transcriptId: target.transcriptId,
        lastSeq: target.lastSeq,
      };
      const confirmed = JSON.parse(
        await gatewaySession.request('/api/assistant/read', 'POST', JSON.stringify(body)),
      ) as XopcAssistantUnreadResponse;
      gatewaySession.assertConnection(connection);
      if (!confirmed.ok) {
        if (gatewaySession.connectionRevision() === connection) {
          this.unreadSnapshot = rollbackSnapshot;
          this.unreadVersion++;
        }
        return false;
      }
      if (confirmed.payload) {
        this.unreadSnapshot = confirmed.payload;
        this.unreadVersion++;
      }
      return true;
    } catch (_) {
      if (gatewaySession.connectionRevision() === connection) {
        this.unreadSnapshot = rollbackSnapshot;
        this.unreadVersion++;
      }
      return false;
    }
  }

  async markAllOrdinaryConversationsRead(): Promise<boolean> {
    const connection = gatewaySession.connectionRevision();
    const prevMap = new Map<string, XopcConversationUnreadItem>(this.unreadByConversation);
    const prevTotal = this.conversationsTotalUnread;
    const prevLoaded = this.unreadSummaryLoaded;
    const nextMap = new Map<string, XopcConversationUnreadItem>();
    this.unreadByConversation.forEach((item: XopcConversationUnreadItem, key: string): void => {
      if (item.hasActiveRun) {
        nextMap.set(key, {
          conversationId: item.conversationId,
          transcriptId: item.transcriptId,
          lastSeq: item.lastSeq,
          unreadCount: 0,
          hasActiveRun: true,
        });
      }
    });
    this.unreadByConversation = nextMap;
    this.conversationsTotalUnread = 0;
    this.unreadSummaryLoaded = true;
    this.unreadVersion++;
    try {
      const body: XopcReadAllConversationsRequest = { scope: 'conversations' };
      const response = JSON.parse(
        await gatewaySession.request('/api/sessions/read-all', 'POST', JSON.stringify(body)),
      ) as XopcConversationUnreadSummaryResponse;
      gatewaySession.assertConnection(connection);
      if (!response.ok) {
        throw new Error('CONVERSATIONS_READ_ALL_FAILED');
      }
      if (response.payload) this.applySummary(response.payload);
      return true;
    } catch (_) {
      if (gatewaySession.connectionRevision() === connection) {
        this.unreadByConversation = prevMap;
        this.conversationsTotalUnread = prevTotal;
        this.unreadSummaryLoaded = prevLoaded;
        this.unreadVersion++;
      }
      return false;
    }
  }

  handleSessionsEvent(
    event: XopcEvent,
    viewedAssistant: () => XopcAssistantReadTarget | undefined,
    viewedSession: () => XopcAssistantReadTarget | undefined,
    onSessionsRefreshNeeded?: () => void,
  ): void {
    if (event.event === 'realtime.subscribed') {
      void this.refreshUnread(viewedAssistant, viewedSession);
      return;
    }
    if (event.event === 'session.updated'
      || event.event === 'session.created'
      || event.event === 'session.deleted'
      || event.event === 'project.updated') {
      if (onSessionsRefreshNeeded) onSessionsRefreshNeeded();
      return;
    }
    const data = event.data as XopcSessionUnreadEventData | undefined;
    if (!data) return;
    if (event.event === 'run.started' || event.event === 'run.completed') {
      const cid = data.conversationId ?? '';
      if (!cid) return;
      const active = event.event === 'run.started';
      if (cid === this.record?.conversationId || cid === this.unreadSnapshot?.conversationId) {
        this.assistantActiveRun = active;
      } else {
        const nextMap = new Map<string, XopcConversationUnreadItem>(this.unreadByConversation);
        const existing = nextMap.get(cid);
        const unreadCount = existing?.unreadCount ?? 0;
        if (unreadCount > 0 || active || !this.unreadSummaryLoaded) {
          nextMap.set(cid, {
            conversationId: cid,
            transcriptId: existing?.transcriptId ?? '',
            lastSeq: existing?.lastSeq ?? 0,
            unreadCount,
            hasActiveRun: active,
          });
        } else {
          nextMap.delete(cid);
        }
        this.unreadByConversation = nextMap;
        this.recomputeConversationTotals();
        if (onSessionsRefreshNeeded) onSessionsRefreshNeeded();
      }
      return;
    }
    if (event.event !== 'session.unread.updated') return;
    const domain = data.domain ?? '';
    const cid = data.conversationId ?? '';
    const transcriptId = data.transcriptId ?? '';
    const lastSeq = data.lastSeq ?? 0;
    const unreadCount = Math.max(0, data.unreadCount ?? 0);
    const totalDomainUnread = Math.max(0, data.totalDomainUnread ?? 0);
    const reason = data.reason ?? '';
    const isIncoming = (reason === 'assistant_reply' || reason === 'proactive' || reason === 'task_result') && unreadCount > 0;

    if (domain === 'assistant') {
      this.unreadSnapshot = { conversationId: cid, transcriptId, lastSeq, unreadCount };
      this.unreadVersion++;
      const assistantTarget = viewedAssistant();
      const viewingAssistant = !!cid && assistantTarget?.conversationId === cid;
      if (viewingAssistant && unreadCount > 0) {
        void this.acknowledgeCurrentTargets(assistantTarget, viewedSession());
      }
    } else if (domain === 'conversations') {
      if (!cid && reason === 'marked_read') {
        const nextMap = new Map<string, XopcConversationUnreadItem>();
        this.unreadByConversation.forEach((item: XopcConversationUnreadItem, key: string): void => {
          if (item.hasActiveRun) {
            nextMap.set(key, {
              conversationId: item.conversationId,
              transcriptId: item.transcriptId,
              lastSeq: item.lastSeq,
              unreadCount: 0,
              hasActiveRun: true,
            });
          }
        });
        this.unreadByConversation = nextMap;
        this.conversationsTotalUnread = 0;
        this.unreadSummaryLoaded = true;
        this.unreadVersion++;
        return;
      }
      const nextMap = new Map<string, XopcConversationUnreadItem>(this.unreadByConversation);
      const activeRun = nextMap.get(cid)?.hasActiveRun ?? false;
      if (reason === 'deleted' || reason === 'archived') {
        nextMap.delete(cid);
      } else if (unreadCount > 0 || activeRun || !this.unreadSummaryLoaded) {
        nextMap.set(cid, {
          conversationId: cid,
          transcriptId,
          lastSeq,
          unreadCount,
          hasActiveRun: activeRun,
        });
      } else {
        nextMap.delete(cid);
      }
      this.unreadByConversation = nextMap;
      this.conversationsTotalUnread = totalDomainUnread;
      let runCount = 0;
      this.unreadByConversation.forEach((item: XopcConversationUnreadItem): void => {
        if (item.hasActiveRun) runCount++;
      });
      this.conversationsActiveRunCount = runCount;
      this.unreadVersion++;
      if ((isIncoming || reason === 'deleted' || reason === 'archived' || reason === 'reset') && onSessionsRefreshNeeded) {
        onSessionsRefreshNeeded();
      }

      const sessionTarget = viewedSession();
      const viewingSession = !!cid && sessionTarget?.conversationId === cid;
      if (viewingSession && unreadCount > 0) {
        void this.acknowledgeCurrentTargets(viewedAssistant(), sessionTarget);
      }
    }
  }

  private async acknowledgeViewed(
    connection: number,
    revision: number,
    assistantTarget?: XopcAssistantReadTarget,
    sessionTarget?: XopcAssistantReadTarget,
  ): Promise<void> {
    const snapshot = this.unreadSnapshot;
    if (snapshot && snapshot.unreadCount > 0 && assistantTarget && assistantTarget.lastSeq > 0 &&
      assistantTarget.conversationId === snapshot.conversationId && assistantTarget.transcriptId === snapshot.transcriptId) {
      const targetSeq = Math.min(snapshot.lastSeq, assistantTarget.lastSeq);
      const prev = snapshot;
      if (targetSeq >= snapshot.lastSeq) {
        this.unreadSnapshot = {
          conversationId: snapshot.conversationId,
          transcriptId: snapshot.transcriptId,
          lastSeq: snapshot.lastSeq,
          unreadCount: 0,
        };
        this.unreadVersion++;
      }
      try {
        const body: XopcAssistantReadRequest = { transcriptId: snapshot.transcriptId, lastSeq: targetSeq };
        const confirmed = JSON.parse(await gatewaySession.request('/api/assistant/read', 'POST',
          JSON.stringify(body))) as XopcAssistantUnreadResponse;
        gatewaySession.assertConnection(connection);
        if (confirmed.ok && revision === this.unreadRevision) {
          this.unreadSnapshot = confirmed.payload;
          this.unreadVersion++;
        }
      } catch (_) {
        if (gatewaySession.connectionRevision() === connection) {
          this.unreadSnapshot = prev;
          this.unreadVersion++;
        }
      }
    }
    if (sessionTarget && sessionTarget.lastSeq > 0) {
      const item = this.unreadByConversation.get(sessionTarget.conversationId);
      if (item && item.unreadCount > 0 && item.transcriptId === sessionTarget.transcriptId) {
        await this.markConversationRead(item.conversationId, item.transcriptId, Math.min(item.lastSeq, sessionTarget.lastSeq));
      }
    }
  }

  private applySummary(summary: XopcConversationUnreadSummary): void {
    this.unreadSnapshot = summary.assistant ? {
      conversationId: summary.assistant.conversationId,
      transcriptId: summary.assistant.transcriptId,
      lastSeq: summary.assistant.lastSeq,
      unreadCount: summary.assistant.unreadCount,
    } : null;
    this.assistantActiveRun = summary.assistant?.hasActiveRun ?? false;
    const nextMap = new Map<string, XopcConversationUnreadItem>();
    for (const item of summary.conversations.byConversation) {
      nextMap.set(item.conversationId, item);
    }
    this.unreadByConversation = nextMap;
    this.conversationsTotalUnread = summary.conversations.totalUnreadCount;
    this.conversationsActiveRunCount = summary.conversations.activeRunCount;
    this.unreadSummaryLoaded = true;
    this.unreadVersion++;
  }

  private recomputeConversationTotals(): void {
    let total = 0;
    let activeRuns = 0;
    this.unreadByConversation.forEach((item: XopcConversationUnreadItem): void => {
      total += item.unreadCount;
      if (item.hasActiveRun) activeRuns++;
    });
    this.conversationsTotalUnread = total;
    this.conversationsActiveRunCount = activeRuns;
    this.unreadVersion++;
  }

  private resetUnreadState(): void {
    this.unreadSnapshot = null;
    this.assistantActiveRun = false;
    this.conversationsTotalUnread = 0;
    this.conversationsActiveRunCount = 0;
    this.unreadByConversation = new Map<string, XopcConversationUnreadItem>();
    this.unreadSummaryLoaded = false;
    this.unreadVersion++;
  }

  private async createAssistant(): Promise<XopcAssistantRecord | null> {
    const revision = ++this.requestRevision;
    const connection = gatewaySession.connectionRevision();
    this.creating = true;
    this.error = '';
    try {
      const response = JSON.parse(await gatewaySession.request('/api/assistant', 'POST', '{}')) as XopcAssistantResponse;
      gatewaySession.assertConnection(connection);
      if (revision !== this.requestRevision) return null;
      if (!response.ok || !response.payload || response.payload.state !== 'ready') {
        throw new Error(response.error ?? response.payload?.errorMessage ?? 'ASSISTANT_UNAVAILABLE');
      }
      this.record = response.payload;
      return response.payload;
    } catch (error) {
      if (revision === this.requestRevision) this.error = (error as Error).message;
      return null;
    } finally {
      if (revision === this.requestRevision) this.creating = false;
    }
  }
}
