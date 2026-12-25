import { XopcSidebarSessionFilter } from '../common/sidebarPreferences';
import { XopcSessionItem, XopcSessionHistoryScope, XopcSessionList, XopcSidebarTaskGroup } from '../model/chat';
import { XopcChatRepository } from '../repository/chatRepository';
import { gatewaySession } from '../service/gatewaySession';

@ObservedV2
export class XopcSessionsViewModel {
  @Trace items: XopcSessionItem[] = [];
  @Trace taskGroups: Record<string, XopcSidebarTaskGroup> = {};
  @Trace search: string = '';
  @Trace loading: boolean = false;
  @Trace refreshing: boolean = false;
  @Trace loadingMore: boolean = false;
  @Trace hasMore: boolean = false;
  @Trace hasSnapshot: boolean = false;
  @Trace error: string = '';
  @Trace actionError: string = '';
  @Trace busy: boolean = false;
  @Trace selecting: boolean = false;
  @Trace selected: string[] = [];
  @Trace hidden: string[] = [];
  @Trace undoId: string = '';
  private repository: XopcChatRepository = new XopcChatRepository();
  private scope: XopcSessionHistoryScope = {};
  private sidebarFilter: XopcSidebarSessionFilter = 'all';
  private generation: number = 0;
  private offset: number = 0;
  private cursor?: string;
  private searchTimer: number = -1;
  private deletes: Map<string, number> = new Map<string, number>();
  private gatewayId: string = gatewaySession.currentProfile()?.gatewayId ?? '';
  private disposed: boolean = false;
  private readonly sidebar: boolean;
  private readonly connection: number;

  constructor(sidebar: boolean = false) {
    this.sidebar = sidebar;
    this.connection = sidebar ? gatewaySession.connectionRevision() : -1;
    if (sidebar) {
      const cached = this.repository.cachedRecent();
      if (cached) { this.items = cached.items; this.hasSnapshot = true; }
    }
  }

  private current(): boolean {
    if (!this.gatewayId) {
      this.gatewayId = gatewaySession.currentProfile()?.gatewayId ?? '';
    }
    return !this.disposed && !!this.gatewayId && gatewaySession.currentProfile()?.gatewayId === this.gatewayId
      && (!this.sidebar || gatewaySession.connectionRevision() === this.connection);
  }
  private copyWithStatus(row: XopcSessionItem, status: string): XopcSessionItem {
    return {
      key: row.key,
      name: row.name,
      displayName: row.displayName,
      title: row.title,
      status,
      messageCount: row.messageCount,
      updatedAt: row.updatedAt,
      agentId: row.agentId,
      projectId: row.projectId,
      transcriptId: row.transcriptId,
      unreadCount: row.unreadCount,
      lastSeq: row.lastSeq,
      hasActiveRun: row.hasActiveRun,
      lastMessagePreview: row.lastMessagePreview,
      customData: row.customData,
    };
  }
  private copyWithName(row: XopcSessionItem, name: string): XopcSessionItem {
    return {
      key: row.key,
      name,
      displayName: name,
      title: name,
      status: row.status,
      messageCount: row.messageCount,
      updatedAt: row.updatedAt,
      agentId: row.agentId,
      projectId: row.projectId,
      transcriptId: row.transcriptId,
      unreadCount: row.unreadCount,
      lastSeq: row.lastSeq,
      hasActiveRun: row.hasActiveRun,
      lastMessagePreview: row.lastMessagePreview,
      customData: row.customData,
    };
  }
  dispose(): void {
    this.disposed = true; this.generation++; clearTimeout(this.searchTimer);
    this.loading = false; this.loadingMore = false; this.refreshing = false;
    // Already requested deletes keep their undo deadline, but never follow a Gateway switch.
  }
  setScope(scope: XopcSessionHistoryScope): void {
    if (!this.current() || this.busy) return;
    this.scope = scope;
    this.items = []; this.taskGroups = {}; this.offset = 0; this.hasMore = false;
    this.cursor = undefined;
    this.search = ''; this.cancelSelection();
    void this.load();
  }

  setSidebarFilter(filter: XopcSidebarSessionFilter): void {
    if (this.sidebarFilter === filter) return;
    this.sidebarFilter = filter;
    this.generation++;
    this.offset = 0;
    this.cursor = undefined;
    this.hasMore = false;
    this.loading = false;
    this.loadingMore = false;
    this.error = '';
  }

  patchName(id: string, name: string): void {
    const trimmed = name.trim();
    if (!id || !trimmed) return;
    let changed = false;
    const next = this.items.map((item: XopcSessionItem): XopcSessionItem => {
      if (item.key !== id || item.name === trimmed) return item;
      changed = true;
      return this.copyWithName(item, trimmed);
    });
    if (changed) {
      this.items = next;
    }
  }

  setSearch(text: string): void {
    if (this.busy) return;
    clearTimeout(this.searchTimer); this.generation++;
    this.search = text; this.selected = []; this.selecting = false;
    this.loading = true; this.loadingMore = false; this.refreshing = false;
    this.searchTimer = setTimeout((): void => { this.load(); }, 250);
  }
  async load(more: boolean = false, userRefresh: boolean = false, excludedId: string = ''): Promise<void> {
    if (!this.current() || (more && (this.loading || this.loadingMore || !this.hasMore))) return;
    clearTimeout(this.searchTimer);
    const generation = ++this.generation;
    const offset = more ? this.offset : 0;
    const cursor = more ? this.cursor : undefined;
    const silent = !more && this.sidebar && this.items.length > 0 && !userRefresh;
    this.loading = !more && !silent; this.loadingMore = more; this.error = '';
    this.refreshing = !more && userRefresh;
    try {
      if (this.sidebar && this.sidebarFilter === 'all' && !this.hasSnapshot) {
        const cached = await this.repository.restoreRecent().catch((): undefined => undefined);
        if (generation !== this.generation || !this.current()) return;
        if (cached) { this.items = cached.items; this.hasSnapshot = true; }
      }
      let page: XopcSessionList;
      let pinnedPage: XopcSessionList | undefined;
      let nextOffset: number | null;
      if (this.sidebar) {
        const recent = more
          ? (this.sidebarFilter === 'all'
            ? await this.repository.recentPage(offset, cursor, excludedId)
            : await this.repository.recentPage(offset, cursor, excludedId, this.sidebarFilter))
          : (this.sidebarFilter === 'all'
            ? await this.repository.refreshRecent(excludedId)
            : await this.repository.refreshRecent(excludedId, this.sidebarFilter));
        page = recent;
        nextOffset = recent.nextOffset;
      } else {
        const query = this.search.trim();
        page = await this.repository.historyList(query, offset, this.scope, !query && (!more || !!cursor), cursor);
        if (!more && !query && page.view !== 'mobile') {
          if (generation !== this.generation || !this.current()) return;
          pinnedPage = await this.repository.pinnedHistoryList(this.scope);
        }
        nextOffset = page.hasMore && page.items.length > 0 ? offset + page.items.length : null;
      }
      if (generation !== this.generation || !this.current()) return;
      this.offset = nextOffset ?? 0;
      this.cursor = page.nextCursor ?? undefined;
      this.hasMore = nextOffset !== null;
      const retained = more ? [] : this.selectedItems();
      const seen: Set<string> = new Set<string>();
      const pinnedItems = pinnedPage ? pinnedPage.items : [];
      this.items = (more ? this.items.concat(page.items) : pinnedItems.concat(page.items, retained)).filter((item: XopcSessionItem): boolean => {
        if (seen.has(item.key) || (this.scope.expertId && item.customData?.agentSetup === true)) return false;
        seen.add(item.key); return true;
      });
      const groups: Record<string, XopcSidebarTaskGroup> = {};
      if (more) {
        for (const key of Object.keys(this.taskGroups)) groups[key] = this.taskGroups[key];
      }
      if (pinnedPage?.childrenByConversationId) {
        for (const key of Object.keys(pinnedPage.childrenByConversationId)) {
          groups[key] = pinnedPage.childrenByConversationId[key];
        }
      }
      if (page.childrenByConversationId) {
        for (const key of Object.keys(page.childrenByConversationId)) {
          groups[key] = page.childrenByConversationId[key];
        }
      }
      this.taskGroups = groups;
      this.hasSnapshot = true;
      // Selected rows outside the first page must survive a refresh after a partial batch failure.
    } catch (error) {
      if (generation === this.generation && this.current() && !silent) this.error = (error as Error).message;
    } finally {
      if (generation === this.generation) { this.loading = false; this.loadingMore = false; this.refreshing = false; }
    }
  }
  select(id: string): void {
    if (!this.current() || this.busy || this.hidden.includes(id)) return;
    this.selecting = true;
    this.selected = this.selected.includes(id) ? this.selected.filter((key: string): boolean => key !== id) : this.selected.concat(id);
  }
  cancelSelection(): void { if (!this.busy) { this.selected = []; this.selecting = false; } }
  async newConversation(agentId?: string): Promise<string> {
    if (!this.current() || this.busy) return '';
    this.busy = true; this.actionError = '';
    try {
      const explicitAgent = agentId?.trim() || undefined;
      const id = typeof this.repository.createRemembered === 'function'
        ? await this.repository.createRemembered(explicitAgent)
        : await this.repository.create(undefined, explicitAgent);
      return this.current() ? id : '';
    } catch (error) { if (this.current()) this.actionError = (error as Error).message; return ''; }
    finally { this.busy = false; }
  }
  async rename(id: string, name: string): Promise<boolean> {
    if (!this.current() || this.busy || !name.trim() || !id) return false;
    const trimmed = name.trim();
    this.busy = true; this.actionError = ''; this.generation++;
    try {
      await this.repository.rename(id, trimmed);
      if (!this.current()) return false;
      this.items = this.items.map((item: XopcSessionItem): XopcSessionItem => item.key === id
        ? this.copyWithName(item, trimmed) : item);
      if (!this.sidebar) await this.load();
      this.selected = []; this.selecting = false; return true;
    } catch (error) { if (this.current()) this.actionError = (error as Error).message; return false; }
    finally { this.busy = false; }
  }
  async act(targets: XopcSessionItem[], action: string, onDeleted?: (id: string) => void): Promise<void> {
    if (!this.current() || this.busy || !targets.length || !['pin', 'unpin', 'archive', 'delete'].includes(action)) return;
    const keepFailedSelection = !this.sidebar || this.selecting;
    this.busy = true; this.actionError = '';
    const uniqueTargets: XopcSessionItem[] = [];
    const seen: Set<string> = new Set<string>();
    for (const item of targets) {
      if (seen.has(item.key) || this.hidden.includes(item.key)) continue;
      seen.add(item.key);
      uniqueTargets.push(item);
    }
    this.generation++;
    if (action === 'delete') {
      this.hidden = this.hidden.concat(uniqueTargets.map((row: XopcSessionItem): string => row.key));
      const failed: string[] = [];
      try {
        for (const item of uniqueTargets) {
          if (!this.current()) break;
          try {
            await this.repository.action(item.key, 'delete');
            if (gatewaySession.currentProfile()?.gatewayId === this.gatewayId) onDeleted?.(item.key);
            if (this.current()) this.recordDeleted(item.key);
          } catch (error) {
            failed.push(item.key);
            if (this.current()) this.actionError = (error as Error).message;
          }
        }
        if (this.current()) {
          this.hidden = this.hidden.filter((id: string): boolean => !failed.includes(id));
          if (keepFailedSelection) {
            this.items = this.items.concat(uniqueTargets.filter((item: XopcSessionItem): boolean =>
              failed.includes(item.key) && !this.items.some((row: XopcSessionItem): boolean => row.key === item.key)));
          }
          this.selected = keepFailedSelection ? failed : [];
          this.selecting = this.selected.length > 0;
        }
      } finally {
        this.busy = false;
      }
      return;
    }
    const targetKeys: Set<string> = new Set<string>(uniqueTargets.map((item: XopcSessionItem): string => item.key));
    const originalByKey: Map<string, XopcSessionItem> = new Map<string, XopcSessionItem>();
    const originalIndexByKey: Map<string, number> = new Map<string, number>();
    this.items.forEach((row: XopcSessionItem, index: number): void => {
      if (targetKeys.has(row.key)) {
        originalByKey.set(row.key, row);
        originalIndexByKey.set(row.key, index);
      }
    });
    const optimisticSidebar = this.sidebar && !this.selecting;
    if (optimisticSidebar) {
      const targetByKey: Map<string, XopcSessionItem> = new Map<string, XopcSessionItem>();
      uniqueTargets.forEach((item: XopcSessionItem): void => { targetByKey.set(item.key, item); });
      this.items = this.items.map((row: XopcSessionItem): XopcSessionItem => {
        const matched = targetByKey.get(row.key);
        if (!matched) return row;
        const nextStatus = action === 'pin' ? 'pinned' : action === 'unpin' || matched.status === 'archived' ? 'active' : 'archived';
        return this.copyWithStatus(row, nextStatus);
      });
    }
    const failed: string[] = [];
    for (const item of uniqueTargets) {
      if (!this.current()) break;
      try {
        if (action !== 'pin' || item.status !== 'pinned') {
          await this.repository.action(item.key, action === 'archive' && item.status === 'archived' ? 'unarchive' : action);
        }
        if (this.current()) {
          this.selected = this.selected.filter((id: string): boolean => id !== item.key);
          if (!optimisticSidebar) {
            this.items = this.items.map((row: XopcSessionItem): XopcSessionItem => row.key === item.key
                ? this.copyWithStatus(row, action === 'pin' ? 'pinned' : action === 'unpin' || item.status === 'archived' ? 'active' : 'archived')
                : row);
          }
        }
      } catch (error) {
        failed.push(item.key);
        if (this.current()) this.actionError = (error as Error).message;
      }
    }
    if (this.current()) {
      const failedItems = uniqueTargets.filter((item: XopcSessionItem): boolean => failed.includes(item.key));
      if (optimisticSidebar) {
        if (failed.length > 0) {
          const restored = this.items.slice();
          for (const failedId of failed) {
            const original = originalByKey.get(failedId) ?? failedItems.find((item: XopcSessionItem): boolean => item.key === failedId);
            if (!original) continue;
            const existingIndex = restored.findIndex((row: XopcSessionItem): boolean => row.key === failedId);
            if (existingIndex >= 0) restored[existingIndex] = original;
            else {
              const targetIndex = originalIndexByKey.get(failedId);
              const insertAt = targetIndex !== undefined ? Math.min(targetIndex, restored.length) : restored.length;
              restored.splice(insertAt, 0, original);
            }
          }
          this.items = restored;
        }
        this.selected = []; this.selecting = false;
        this.busy = false;
        if (failed.length === 0 && action === 'archive' && this.items.length < 10 && this.hasMore) {
          void this.load(true);
        }
        return;
      }
      await this.load();
      // Keep unsuccessful targets reachable even if they were on a later page.
      this.items = this.items.concat(failedItems.filter((item: XopcSessionItem): boolean =>
        !this.items.some((row: XopcSessionItem): boolean => row.key === item.key)));
      this.selected = keepFailedSelection ? failed : []; this.selecting = this.selected.length > 0;
    }
    this.busy = false;
  }
  selectedItems(): XopcSessionItem[] {
    return this.items.filter((item: XopcSessionItem): boolean => this.selected.includes(item.key) && !this.hidden.includes(item.key));
  }
  recordDeleted(id: string): void {
    if (!this.current()) return;
    if (!this.hidden.includes(id)) this.hidden = this.hidden.concat(id);
    const items = this.items.filter((row: XopcSessionItem): boolean => row.key !== id);
    if (items.length < this.items.length) {
      if (!this.cursor) this.offset = Math.max(0, this.offset - 1);
      this.items = items;
    }
  }
  scheduleDelete(id: string, onDeleted?: (id: string) => void): void {
    if (!this.current() || this.busy || this.hidden.includes(id)) return;
    this.hidden = this.hidden.concat(id); this.undoId = id; this.actionError = '';
    this.deletes.set(id, setTimeout((): void => { void this.commitDelete(id, onDeleted); }, 5000));
  }
  undoDelete(): void {
    const id = this.undoId;
    const timer = this.deletes.get(id);
    if (timer === undefined) return;
    clearTimeout(timer); this.deletes.delete(id);
    this.hidden = this.hidden.filter((key: string): boolean => key !== id); this.undoId = '';
  }
  private async commitDelete(id: string, onDeleted?: (id: string) => void): Promise<void> {
    this.deletes.delete(id); if (this.undoId === id) this.undoId = '';
    try {
      if (gatewaySession.currentProfile()?.gatewayId !== this.gatewayId) throw new Error('GATEWAY_CHANGED');
      await this.repository.action(id, 'delete');
      if (gatewaySession.currentProfile()?.gatewayId === this.gatewayId) onDeleted?.(id);
      if (this.current()) this.recordDeleted(id);
    } catch (error) {
      this.hidden = this.hidden.filter((key: string): boolean => key !== id);
      if (this.current()) this.actionError = (error as Error).message;
    }
  }
}
