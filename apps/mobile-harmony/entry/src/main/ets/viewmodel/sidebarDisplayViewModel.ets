import {
  isSidebarProjectCollapsed,
  matchesSidebarFilter,
  orderSidebarList,
  orderSidebarProjectGroups,
  parseSidebarCollapseState,
  parseSidebarFilter,
  parseSidebarGroupBy,
  parseSidebarSortBy,
  serializeSidebarCollapseState,
  XopcSidebarCollapseState,
  XopcSidebarGroupBy,
  XopcSidebarProjectGroup,
  XopcSidebarSessionFilter,
  XopcSidebarSortBy,
} from '../common/sidebarPreferences';
import { XopcSessionItem } from '../model/chat';
import { XopcChatRepository } from '../repository/chatRepository';
import { XopcWorkspaceRepository } from '../repository/workspaceRepository';
import { gatewaySession } from '../service/gatewaySession';
import { XopcSecureStore } from '../service/secureStore';

const PREF_GROUP_BY_KEY = 'sidebar.groupBy';
const PREF_SORT_BY_KEY = 'sidebar.sortBy';
const PREF_FILTER_KEY = 'sidebar.filter';
const PREF_COLLAPSE_PREFIX = 'sidebar.collapse.';

@ObservedV2
export class XopcSidebarDisplayViewModel {
  @Trace groupBy: XopcSidebarGroupBy = 'recent';
  @Trace sortBy: XopcSidebarSortBy = 'manual';
  @Trace filter: XopcSidebarSessionFilter = 'all';
  @Trace archivedOnly: boolean = false;
  @Trace collapseState: XopcSidebarCollapseState = { collapsed: [], expanded: [] };
  @Trace inboxCollapsed: boolean = false;
  @Trace pinnedExpanded: boolean = false;

  @Trace projectGroups: XopcSidebarProjectGroup[] = [];
  @Trace inboxSessions: XopcSessionItem[] = [];
  @Trace pinnedSessions: XopcSessionItem[] = [];
  @Trace projectNames: Record<string, string> = {};
  @Trace layouts: Record<string, string[]> = {};
  @Trace expandedProjectIds: string[] = [];
  @Trace loadingProjectIds: string[] = [];
  @Trace projectsLoading: boolean = false;
  @Trace projectsLoaded: boolean = false;
  @Trace projectsError: string = '';

  @Trace archivedConversations: XopcSessionItem[] = [];
  @Trace archivedHasMore: boolean = false;
  @Trace archivedLoading: boolean = false;
  @Trace archivedError: string = '';

  @Trace mutationBusy: boolean = false;
  @Trace mutationError: string = '';

  private store: XopcSecureStore = new XopcSecureStore();
  private chatRepository: XopcChatRepository = new XopcChatRepository();
  private workspaceRepository: XopcWorkspaceRepository = new XopcWorkspaceRepository();
  private gatewayId: string = '';
  private connection: number = gatewaySession.connectionRevision();
  private preferencesLoaded: boolean = false;
  private projectGeneration: number = 0;
  private archivedGeneration: number = 0;
  private archivedOffset: number = 0;
  private disposed: boolean = false;

  private activeGatewayId(): string {
    return this.gatewayId || gatewaySession.currentProfile()?.gatewayId || '';
  }

  private isCurrent(connection: number): boolean {
    return !this.disposed && gatewaySession.connectionRevision() === connection;
  }

  private copySessionStatus(row: XopcSessionItem, status: string): XopcSessionItem {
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
      sourceChannel: row.sourceChannel,
      sessionType: row.sessionType,
      activeSchedule: row.activeSchedule,
      customData: row.customData,
    };
  }

  private copySessionName(row: XopcSessionItem, name: string): XopcSessionItem {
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
      sourceChannel: row.sourceChannel,
      sessionType: row.sessionType,
      activeSchedule: row.activeSchedule,
      customData: row.customData,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.projectGeneration++;
    this.archivedGeneration++;
    this.projectsLoading = false;
    this.archivedLoading = false;
  }

  patchName(id: string, name: string): void {
    const trimmed = name.trim();
    if (!id || !trimmed) return;
    const patchList = (rows: XopcSessionItem[]): XopcSessionItem[] => {
      let changed = false;
      const next = rows.map((row: XopcSessionItem): XopcSessionItem => {
        if (row.key !== id || row.name === trimmed) return row;
        changed = true;
        return this.copySessionName(row, trimmed);
      });
      return changed ? next : rows;
    };
    const nextPinned = patchList(this.pinnedSessions);
    if (nextPinned !== this.pinnedSessions) this.pinnedSessions = nextPinned;
    const nextInbox = patchList(this.inboxSessions);
    if (nextInbox !== this.inboxSessions) this.inboxSessions = nextInbox;
    const nextArchived = patchList(this.archivedConversations);
    if (nextArchived !== this.archivedConversations) this.archivedConversations = nextArchived;
    let groupsChanged = false;
    const nextGroups = this.projectGroups.map((group: XopcSidebarProjectGroup): XopcSidebarProjectGroup => {
      const nextSessions = patchList(group.sessions);
      if (nextSessions === group.sessions) return group;
      groupsChanged = true;
      return {
        project: group.project,
        sessions: nextSessions,
        sessionTotal: group.sessionTotal,
        sessionHasMore: group.sessionHasMore,
      };
    });
    if (groupsChanged) this.projectGroups = nextGroups;
  }

  resetForGateway(gatewayId: string): void {
    this.gatewayId = gatewayId;
    this.connection = gatewaySession.connectionRevision();
    this.projectGeneration++;
    this.archivedGeneration++;
    this.archivedOnly = false;
    this.inboxCollapsed = false;
    this.pinnedExpanded = false;
    this.projectGroups = [];
    this.inboxSessions = [];
    this.pinnedSessions = [];
    this.projectNames = {};
    this.layouts = {};
    this.expandedProjectIds = [];
    this.loadingProjectIds = [];
    this.projectsLoading = false;
    this.projectsLoaded = false;
    this.projectsError = '';
    this.archivedConversations = [];
    this.archivedHasMore = false;
    this.archivedLoading = false;
    this.archivedError = '';
    this.archivedOffset = 0;
    this.mutationBusy = false;
    this.mutationError = '';
    this.preferencesLoaded = false;
    void this.restorePreferences(gatewayId);
  }

  async restorePreferences(gatewayId: string = ''): Promise<void> {
    const targetGateway = gatewayId || this.activeGatewayId();
    this.gatewayId = targetGateway;
    const connection = gatewaySession.connectionRevision();
    this.connection = connection;
    const results = await Promise.all([
      this.store.read(PREF_GROUP_BY_KEY).catch((): undefined => undefined),
      this.store.read(PREF_SORT_BY_KEY).catch((): undefined => undefined),
      targetGateway
        ? this.store.read(PREF_COLLAPSE_PREFIX + targetGateway).catch((): undefined => undefined)
        : Promise.resolve<string | undefined>(undefined),
      this.store.read(PREF_FILTER_KEY).catch((): undefined => undefined),
    ]);
    if (!this.isCurrent(connection)) return;
    this.groupBy = parseSidebarGroupBy(results[0]);
    this.sortBy = parseSidebarSortBy(results[1]);
    this.collapseState = parseSidebarCollapseState(results[2]);
    this.filter = parseSidebarFilter(results[3]);
    this.preferencesLoaded = true;
  }

  async ensureLoaded(
    selectedConversationId: string,
    assistantConversationId: string,
    recentFallback: XopcSessionItem[],
  ): Promise<void> {
    if (!gatewaySession.currentProfile()) return;
    const currentGateway = gatewaySession.currentProfile()?.gatewayId ?? '';
    if (!this.preferencesLoaded || (currentGateway && currentGateway !== this.gatewayId)) {
      await this.restorePreferences(currentGateway);
    }
    if (this.archivedOnly) {
      await this.loadArchived(false, assistantConversationId);
      void this.loadProjectNamesIfNeeded();
      return;
    }
    if (this.groupBy === 'projects') {
      await this.loadProjects(selectedConversationId, assistantConversationId, recentFallback);
      return;
    }
    void this.loadProjectNamesIfNeeded();
  }

  setGroupBy(
    next: XopcSidebarGroupBy,
    selectedConversationId: string,
    assistantConversationId: string,
    recentFallback: XopcSessionItem[],
  ): void {
    if (this.groupBy === next) return;
    this.groupBy = next;
    void this.store.write(PREF_GROUP_BY_KEY, next).catch((): void => {});
    if (next === 'projects' && !this.archivedOnly) {
      void this.loadProjects(selectedConversationId, assistantConversationId, recentFallback);
    } else if (!this.archivedOnly) {
      void this.loadProjectNamesIfNeeded();
    }
  }

  setSortBy(next: XopcSidebarSortBy): void {
    if (this.sortBy === next) return;
    this.sortBy = next;
    void this.store.write(PREF_SORT_BY_KEY, next).catch((): void => {});
  }

  setFilter(
    next: XopcSidebarSessionFilter,
    selectedConversationId: string,
    assistantConversationId: string,
    recentFallback: XopcSessionItem[],
  ): void {
    if (this.filter === next) return;
    this.filter = next;
    this.expandedProjectIds = [];
    this.archivedOffset = 0;
    void this.store.write(PREF_FILTER_KEY, next).catch((): void => {});
    if (this.archivedOnly) {
      void this.loadArchived(false, assistantConversationId);
    } else if (this.groupBy === 'projects') {
      void this.loadProjects(selectedConversationId, assistantConversationId, recentFallback);
    }
  }

  setArchivedOnly(
    next: boolean,
    selectedConversationId: string,
    assistantConversationId: string,
    recentFallback: XopcSessionItem[],
  ): void {
    if (this.archivedOnly === next) return;
    this.archivedOnly = next;
    if (next) {
      void this.loadArchived(false, assistantConversationId);
      void this.loadProjectNamesIfNeeded();
    } else if (this.groupBy === 'projects') {
      void this.loadProjects(selectedConversationId, assistantConversationId, recentFallback);
    }
  }

  orderedProjects(): XopcSidebarProjectGroup[] {
    return orderSidebarProjectGroups(this.projectGroups, this.sortBy, this.layouts);
  }

  activeProjectIdFor(selectedConversationId: string, recentConversations: XopcSessionItem[]): string {
    if (!selectedConversationId) return '';
    for (const group of this.projectGroups) {
      if (group.sessions.some((item: XopcSessionItem): boolean => item.key === selectedConversationId)) {
        return group.project.id;
      }
    }
    const inPinned = this.pinnedSessions.find((item: XopcSessionItem): boolean => item.key === selectedConversationId);
    if (inPinned?.projectId) return inPinned.projectId;
    const inRecent = recentConversations.find((item: XopcSessionItem): boolean => item.key === selectedConversationId);
    if (inRecent?.projectId) return inRecent.projectId;
    return '';
  }

  isProjectCollapsed(projectId: string, index: number, activeProjectId: string): boolean {
    return isSidebarProjectCollapsed(projectId, index, activeProjectId, this.collapseState);
  }

  allProjectsCollapsed(activeProjectId: string): boolean {
    const groups = this.orderedProjects();
    if (groups.length === 0) return false;
    for (let i = 0; i < groups.length; i++) {
      if (!this.isProjectCollapsed(groups[i].project.id, i, activeProjectId)) return false;
    }
    return true;
  }

  toggleProjectCollapsed(projectId: string, index: number, activeProjectId: string): void {
    const currentlyCollapsed = this.isProjectCollapsed(projectId, index, activeProjectId);
    const nextCollapsed = this.collapseState.collapsed.filter((id: string): boolean => id !== projectId);
    const nextExpanded = this.collapseState.expanded.filter((id: string): boolean => id !== projectId);
    if (currentlyCollapsed) {
      nextExpanded.push(projectId);
    } else {
      nextCollapsed.push(projectId);
    }
    this.collapseState = { collapsed: nextCollapsed, expanded: nextExpanded };
    this.persistCollapseState();
  }

  toggleAllProjectsCollapsed(activeProjectId: string): void {
    const groups = this.orderedProjects();
    if (groups.length === 0) return;
    const allIds = groups.map((group: XopcSidebarProjectGroup): string => group.project.id);
    if (this.allProjectsCollapsed(activeProjectId)) {
      this.collapseState = { collapsed: [], expanded: allIds };
    } else {
      this.collapseState = { collapsed: allIds, expanded: [] };
    }
    this.persistCollapseState();
  }

  toggleInboxCollapsed(): void {
    this.inboxCollapsed = !this.inboxCollapsed;
  }

  togglePinnedExpanded(): void {
    this.pinnedExpanded = !this.pinnedExpanded;
  }

  private persistCollapseState(): void {
    const gw = this.activeGatewayId();
    if (!gw) return;
    void this.store.write(PREF_COLLAPSE_PREFIX + gw, serializeSidebarCollapseState(this.collapseState))
      .catch((): void => {});
  }

  async toggleProjectExpanded(projectId: string, assistantConversationId: string): Promise<void> {
    if (this.expandedProjectIds.includes(projectId)) {
      this.expandedProjectIds = this.expandedProjectIds.filter((id: string): boolean => id !== projectId);
      return;
    }
    const target = this.projectGroups.find((g: XopcSidebarProjectGroup): boolean => g.project.id === projectId);
    if (!target) return;
    if (!target.sessionHasMore) {
      this.expandedProjectIds = this.expandedProjectIds.concat(projectId);
      return;
    }
    if (this.loadingProjectIds.includes(projectId)) return;
    const connection = gatewaySession.connectionRevision();
    this.loadingProjectIds = this.loadingProjectIds.concat(projectId);
    try {
      const activeFilter = this.filter;
      const fullSessions = (await this.chatRepository.projectSessions(projectId, activeFilter))
        .filter((item: XopcSessionItem): boolean =>
          item.key !== assistantConversationId && item.status !== 'archived' && item.status !== 'pinned'
          && matchesSidebarFilter(item, activeFilter));
      if (!this.isCurrent(connection)) return;
      this.projectGroups = this.projectGroups.map((group: XopcSidebarProjectGroup): XopcSidebarProjectGroup => {
        if (group.project.id !== projectId) return group;
        return {
          project: group.project,
          sessions: fullSessions,
          sessionTotal: fullSessions.length,
          sessionHasMore: false,
        };
      });
      if (!this.expandedProjectIds.includes(projectId)) {
        this.expandedProjectIds = this.expandedProjectIds.concat(projectId);
      }
    } catch (_) {
      // Keep preview rows if full project fetch fails.
    } finally {
      if (this.isCurrent(connection)) {
        this.loadingProjectIds = this.loadingProjectIds.filter((id: string): boolean => id !== projectId);
      }
    }
  }

  async loadProjects(
    selectedConversationId: string,
    assistantConversationId: string,
    recentFallback: XopcSessionItem[],
  ): Promise<void> {
    if (!gatewaySession.currentProfile()) return;
    const connection = gatewaySession.connectionRevision();
    const generation = ++this.projectGeneration;
    const hasExisting = this.projectGroups.length > 0 || this.inboxSessions.length > 0 || this.pinnedSessions.length > 0;
    this.projectsLoading = !hasExisting;
    this.projectsError = '';
    const activeFilter = this.filter;
    try {
      const payload = await this.chatRepository.sidebarChatList(selectedConversationId, activeFilter);
      if (!this.isCurrent(connection) || generation !== this.projectGeneration) return;
      const filteredGroups: XopcSidebarProjectGroup[] = [];
      for (const group of payload.projects) {
        const sessions = group.sessions.filter(
          (item: XopcSessionItem): boolean =>
            item.status !== 'archived' && item.key !== assistantConversationId && matchesSidebarFilter(item, activeFilter),
        );
        if ((activeFilter === 'automation' || activeFilter === 'channel') && sessions.length === 0 && !group.sessionHasMore) {
          continue;
        }
        filteredGroups.push({
          project: group.project,
          sessions,
          sessionTotal: Math.max(group.sessionTotal, sessions.length),
          sessionHasMore: group.sessionHasMore,
        });
      }
      const nextNames: Record<string, string> = {};
      for (const existingKey of Object.keys(this.projectNames)) {
        nextNames[existingKey] = this.projectNames[existingKey];
      }
      for (const group of filteredGroups) {
        nextNames[group.project.id] = group.project.name;
      }
      this.projectGroups = filteredGroups;
      this.inboxSessions = payload.inbox.filter(
        (item: XopcSessionItem): boolean =>
          item.status !== 'archived' && item.key !== assistantConversationId && matchesSidebarFilter(item, activeFilter),
      );
      const filteredPinned = payload.pinned.filter(
        (item: XopcSessionItem): boolean =>
          item.status !== 'archived' && item.key !== assistantConversationId && matchesSidebarFilter(item, activeFilter),
      );
      this.pinnedSessions = orderSidebarList(
        filteredPinned,
        payload.layouts.pinned,
        (item: XopcSessionItem): string => item.key,
      );
      this.layouts = payload.layouts;
      this.projectNames = nextNames;
      this.projectsLoaded = true;
    } catch (error) {
      if (!this.isCurrent(connection) || generation !== this.projectGeneration) return;
      // Fallback to /api/projects when older gateways do not serve /api/sidebar/chat-list.
      try {
        const recents = recentFallback.length > 0 ? recentFallback :
          (await this.chatRepository.refreshRecent(assistantConversationId, activeFilter)).items;
        if (!this.isCurrent(connection) || generation !== this.projectGeneration) return;
        const page = await this.workspaceRepository.list('projects', '');
        if (!this.isCurrent(connection) || generation !== this.projectGeneration) return;
        const sessionsByProject = new Map<string, XopcSessionItem[]>();
        const standalone: XopcSessionItem[] = [];
        const pinned: XopcSessionItem[] = [];
        for (const item of recents) {
          if (item.status === 'archived' || item.key === assistantConversationId || !matchesSidebarFilter(item, activeFilter)) continue;
          if (item.status === 'pinned') {
            pinned.push(item);
            continue;
          }
          if (item.projectId) {
            const list = sessionsByProject.get(item.projectId) ?? [];
            list.push(item);
            sessionsByProject.set(item.projectId, list);
          } else {
            standalone.push(item);
          }
        }
        const groups: XopcSidebarProjectGroup[] = [];
        const names: Record<string, string> = {};
        for (const p of page.items) {
          if (p.status === 'archived') continue;
          names[p.id] = p.title;
          const pSessions = sessionsByProject.get(p.id) ?? [];
          if ((activeFilter === 'automation' || activeFilter === 'channel') && pSessions.length === 0) continue;
          groups.push({
            project: {
              id: p.id,
              name: p.title,
              status: p.status,
              updatedAt: p.updatedAt ?? 0,
            },
            sessions: pSessions,
            sessionTotal: pSessions.length,
            sessionHasMore: false,
          });
        }
        this.projectGroups = groups;
        this.inboxSessions = standalone;
        this.pinnedSessions = pinned;
        this.layouts = {};
        this.projectNames = names;
        this.projectsLoaded = true;
      } catch (_) {
        if (!this.isCurrent(connection) || generation !== this.projectGeneration) return;
        if (!hasExisting) this.projectsError = (error as Error).message;
      }
    } finally {
      if (this.isCurrent(connection) && generation === this.projectGeneration) {
        this.projectsLoading = false;
      }
    }
  }

  async loadProjectNamesIfNeeded(): Promise<void> {
    if (Object.keys(this.projectNames).length > 0 || !gatewaySession.currentProfile()) return;
    const connection = gatewaySession.connectionRevision();
    try {
      const page = await this.workspaceRepository.list('projects', '');
      if (!this.isCurrent(connection)) return;
      const next: Record<string, string> = {};
      for (const existingKey of Object.keys(this.projectNames)) {
        next[existingKey] = this.projectNames[existingKey];
      }
      for (const item of page.items) {
        if (item.id && item.title) next[item.id] = item.title;
      }
      this.projectNames = next;
    } catch (_) {
      // Project subtitles are supplementary; ignore transient lookup errors.
    }
  }

  async loadArchived(more: boolean, assistantConversationId: string): Promise<void> {
    if (!gatewaySession.currentProfile()) return;
    if (more && (this.archivedLoading || !this.archivedHasMore)) return;
    const connection = gatewaySession.connectionRevision();
    const generation = ++this.archivedGeneration;
    const offset = more ? this.archivedOffset : 0;
    this.archivedLoading = true;
    this.archivedError = '';
    try {
      const activeFilter = this.filter;
      const page = await this.chatRepository.archivedList(offset, 20, activeFilter);
      if (!this.isCurrent(connection) || generation !== this.archivedGeneration) return;
      const filtered = page.items.filter(
        (item: XopcSessionItem): boolean =>
          item.key !== assistantConversationId && item.messageCount > 0 && matchesSidebarFilter(item, activeFilter),
      );
      const seen = new Set<string>();
      const merged = (more ? this.archivedConversations.concat(filtered) : filtered).filter(
        (item: XopcSessionItem): boolean => {
          if (seen.has(item.key)) return false;
          seen.add(item.key);
          return true;
        },
      );
      this.archivedConversations = merged;
      this.archivedOffset = offset + page.items.length;
      this.archivedHasMore = page.hasMore && page.items.length > 0;
    } catch (error) {
      if (!this.isCurrent(connection) || generation !== this.archivedGeneration) return;
      this.archivedError = (error as Error).message;
    } finally {
      if (this.isCurrent(connection) && generation === this.archivedGeneration) {
        this.archivedLoading = false;
      }
    }
  }

  applyRename(id: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const mapRow = (row: XopcSessionItem): XopcSessionItem => row.key === id ? this.copySessionName(row, trimmed) : row;
    this.pinnedSessions = this.pinnedSessions.map(mapRow);
    this.inboxSessions = this.inboxSessions.map(mapRow);
    this.archivedConversations = this.archivedConversations.map(mapRow);
    this.projectGroups = this.projectGroups.map((group: XopcSidebarProjectGroup): XopcSidebarProjectGroup => ({
      project: group.project,
      sessions: group.sessions.map(mapRow),
      sessionTotal: group.sessionTotal,
      sessionHasMore: group.sessionHasMore,
    }));
  }

  applyLocalMutation(item: XopcSessionItem, action: string): void {
    const id = item.key;
    if (action === 'delete' || action === 'archive') {
      this.pinnedSessions = this.pinnedSessions.filter((row: XopcSessionItem): boolean => row.key !== id);
      this.inboxSessions = this.inboxSessions.filter((row: XopcSessionItem): boolean => row.key !== id);
      this.projectGroups = this.projectGroups.map((group: XopcSidebarProjectGroup): XopcSidebarProjectGroup => {
        const nextSessions = group.sessions.filter((row: XopcSessionItem): boolean => row.key !== id);
        const removed = group.sessions.length - nextSessions.length;
        return {
          project: group.project,
          sessions: nextSessions,
          sessionTotal: Math.max(nextSessions.length, group.sessionTotal - removed),
          sessionHasMore: group.sessionHasMore,
        };
      });
      if (action === 'delete') {
        this.archivedConversations = this.archivedConversations.filter((row: XopcSessionItem): boolean => row.key !== id);
      }
      return;
    }
    if (action === 'unarchive') {
      this.archivedConversations = this.archivedConversations.filter((row: XopcSessionItem): boolean => row.key !== id);
      return;
    }
    if (action === 'pin' || action === 'unpin') {
      const nextStatus = action === 'pin' ? 'pinned' : 'active';
      const updateRow = (row: XopcSessionItem): XopcSessionItem =>
        row.key === id ? this.copySessionStatus(row, nextStatus) : row;
      this.inboxSessions = this.inboxSessions.map(updateRow);
      this.projectGroups = this.projectGroups.map((group: XopcSidebarProjectGroup): XopcSidebarProjectGroup => ({
        project: group.project,
        sessions: group.sessions.map(updateRow),
        sessionTotal: group.sessionTotal,
        sessionHasMore: group.sessionHasMore,
      }));
      if (action === 'unpin') {
        this.pinnedSessions = this.pinnedSessions.filter((row: XopcSessionItem): boolean => row.key !== id);
      } else if (!this.pinnedSessions.some((row: XopcSessionItem): boolean => row.key === id)) {
        this.pinnedSessions = [this.copySessionStatus(item, 'pinned')].concat(this.pinnedSessions);
      }
    }
  }

  async performDirectAction(item: XopcSessionItem, action: string): Promise<boolean> {
    if (this.mutationBusy) return false;
    const connection = gatewaySession.connectionRevision();
    this.mutationBusy = true;
    this.mutationError = '';
    try {
      await this.chatRepository.action(item.key, action);
      if (!this.isCurrent(connection)) return false;
      this.applyLocalMutation(item, action);
      return true;
    } catch (error) {
      if (this.isCurrent(connection)) {
        this.mutationError = (error as Error).message;
      }
      return false;
    } finally {
      if (this.isCurrent(connection)) {
        this.mutationBusy = false;
      }
    }
  }
}
