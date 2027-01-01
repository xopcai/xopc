import { XopcClarification } from '../model/clarification';
import {
  assistantPromptNeedsAttention,
  assistantWorkNeedsAttention,
  assistantWorkStatus,
  countFollowingBadge,
  XopcAssistantDelivery,
  XopcAssistantWorkGroup,
  XopcAssistantWorkItem,
  XopcAutonomyPromotion,
  XopcFocusRule,
  XopcProactiveFollowingSnapshot,
  XopcProactiveMatter,
  XopcProactiveOneShot,
  XopcProactiveRecurring,
} from '../model/assistantOverview';
import { XopcAutomation } from '../model/workspace';
import { XopcAssistantOverviewRepository, XopcAssistantPendingItem } from '../repository/assistantOverviewRepository';

function ended(item: XopcAssistantWorkItem): boolean {
  const status = assistantWorkStatus(item);
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

function sortSchedules(items: XopcAutomation[]): XopcAutomation[] {
  return items.slice().sort((a: XopcAutomation, b: XopcAutomation): number => {
    const next = (a.state?.nextRunAtMs ?? Number.MAX_SAFE_INTEGER) - (b.state?.nextRunAtMs ?? Number.MAX_SAFE_INTEGER);
    return next || (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0);
  });
}

@ObservedV2
export class XopcAssistantOverviewViewModel {
  @Trace private current: XopcAssistantWorkItem[] = [];
  @Trace private history: XopcAssistantWorkItem[] = [];
  @Trace private clarification?: XopcClarification;
  @Trace private historyTotal: number = 0;
  @Trace private historyOffset: number = 0;
  @Trace workLoading: boolean = false;
  @Trace workLoaded: boolean = false;
  @Trace workError: string = '';
  @Trace pendingItems: XopcAssistantPendingItem[] = [];
  @Trace pendingLoading: boolean = false;
  @Trace pendingLoaded: boolean = false;
  @Trace pendingError: string = '';
  @Trace schedules: XopcAutomation[] = [];
  @Trace projectNames: Map<string, string> = new Map<string, string>();
  @Trace schedulesLoading: boolean = false;
  @Trace schedulesLoaded: boolean = false;
  @Trace scheduleError: string = '';
  @Trace following?: XopcProactiveFollowingSnapshot;
  @Trace followingLoading: boolean = false;
  @Trace followingLoaded: boolean = false;
  @Trace followingError: string = '';
  @Trace promotions: XopcAutonomyPromotion[] = [];
  @Trace promotionsLoading: boolean = false;
  @Trace promotionsLoaded: boolean = false;
  @Trace promotionsError: string = '';
  @Trace focusRules: XopcFocusRule[] = [];
  @Trace focusRulesLoading: boolean = false;
  @Trace focusRulesLoaded: boolean = false;
  @Trace focusRulesError: string = '';
  @Trace busyPromotionId: string = '';
  @Trace busyAttentionId: string = '';
  @Trace busyScheduleId: string = '';
  @Trace busyFocusRuleId: string = '';
  @Trace deliveries: XopcAssistantDelivery[] = [];
  @Trace deliveryLoading: boolean = false;
  @Trace deliveryLoaded: boolean = false;
  @Trace deliveryError: string = '';
  @Trace nextDeliveryOffset: number | null = null;
  private deliveryRetryMore: boolean = false;
  private generation: number = 0;
  private promptRevision: number = 0;
  private repository: XopcAssistantOverviewRepository = new XopcAssistantOverviewRepository();

  @Computed get attention(): XopcAssistantWorkItem[] { return this.current.filter(assistantWorkNeedsAttention); }
  @Computed get active(): XopcAssistantWorkItem[] {
    return this.current.filter((item: XopcAssistantWorkItem): boolean => !assistantWorkNeedsAttention(item) && !ended(item));
  }
  @Computed get prompt(): XopcClarification | undefined {
    const prompt = this.clarification;
    return prompt?.status === 'open' && (prompt.expiresAt === undefined || prompt.expiresAt > Date.now()) &&
      assistantPromptNeedsAttention(prompt.id, this.attention) ? prompt : undefined;
  }
  @Computed get attentionCount(): number { return this.attention.length + this.pendingItems.length + (this.prompt ? 1 : 0); }
  @Computed get runningCount(): number {
    return this.active.filter((item: XopcAssistantWorkItem): boolean =>
      assistantWorkStatus(item) === 'running').length;
  }
  @Computed get moreWork(): boolean { return this.historyOffset > 0 && this.historyOffset < this.historyTotal; }
  @Computed get groups(): XopcAssistantWorkGroup[] {
    const currentIds = new Set<string>(this.current.map((item: XopcAssistantWorkItem): string => item.id));
    const items = this.current.filter((item: XopcAssistantWorkItem): boolean => ended(item) && !assistantWorkNeedsAttention(item))
      .concat(this.history.filter((item: XopcAssistantWorkItem): boolean => !currentIds.has(item.id)))
      .sort((a: XopcAssistantWorkItem, b: XopcAssistantWorkItem): number => b.updatedAt - a.updatedAt);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const week = new Date(today.getTime());
    week.setDate(week.getDate() - (week.getDay() + 6) % 7);
    const groups: XopcAssistantWorkGroup[] = [];
    for (const item of items) {
      const id = item.updatedAt >= today.getTime() ? 'today' : item.updatedAt >= week.getTime() ? 'week' : 'earlier';
      const group = groups.find((entry: XopcAssistantWorkGroup): boolean => entry.id === id);
      if (group) group.items.push(item); else groups.push({ id, items: [item] });
    }
    return groups;
  }
  @Computed get tasksEmpty(): boolean {
    return this.workLoaded && !this.workLoading && !this.workError && this.pendingLoaded && !this.pendingError
      && this.attentionCount === 0 && this.active.length === 0 && this.groups.length === 0;
  }
  @Computed get matters(): XopcProactiveMatter[] { return this.following?.matters ?? []; }
  @Computed get oneShotFollowUps(): XopcProactiveOneShot[] { return this.following?.oneShot ?? []; }
  @Computed get recurringFollowUps(): XopcProactiveRecurring[] { return this.following?.recurring ?? []; }
  @Computed get hasFollowingItems(): boolean {
    return this.matters.length > 0 || this.oneShotFollowUps.length > 0 || this.recurringFollowUps.length > 0;
  }
  @Computed get hasFollowingContent(): boolean {
    return this.hasFollowingItems || this.promotions.length > 0 || this.schedules.length > 0 || this.focusRules.length > 0;
  }
  @Computed get hasFollowingError(): boolean {
    return Boolean(this.followingError || this.promotionsError || this.scheduleError || this.focusRulesError);
  }
  @Computed get followingBadgeCount(): number {
    return countFollowingBadge(this.following, this.promotions, this.schedules);
  }
  @Computed get followingTabInitialLoading(): boolean {
    return !this.hasFollowingContent
      && (this.followingLoading || this.promotionsLoading || this.schedulesLoading || this.focusRulesLoading);
  }
  @Computed get followingTabAllFailed(): boolean {
    return !this.followingTabInitialLoading && !this.hasFollowingContent && this.hasFollowingError;
  }
  @Computed get followingTabEmpty(): boolean {
    return this.followingLoaded && this.promotionsLoaded && this.schedulesLoaded && this.focusRulesLoaded
      && !this.followingLoading && !this.promotionsLoading && !this.schedulesLoading && !this.focusRulesLoading
      && !this.hasFollowingError && !this.hasFollowingContent;
  }

  retryFollowingAll(): void {
    if (this.followingError || !this.followingLoaded) void this.loadFollowing();
    if (this.promotionsError || !this.promotionsLoaded) void this.loadPromotions();
    if (this.scheduleError || !this.schedulesLoaded) void this.loadSchedules();
    if (this.focusRulesError || !this.focusRulesLoaded) void this.loadFocusRules();
  }

  dispose(): void { this.generation++; }

  async loadPending(): Promise<void> {
    if (this.pendingLoading) return;
    const generation = this.generation;
    this.pendingLoading = true;
    try {
      const items = await this.repository.pending();
      if (generation !== this.generation) return;
      this.pendingItems = items;
      this.pendingLoaded = true;
      this.pendingError = '';
    } catch (error) { if (generation === this.generation) this.pendingError = (error as Error).message; }
    finally { this.pendingLoading = false; }
  }

  async resolvePending(id: string, action: string): Promise<void> {
    if (this.pendingLoading) return;
    const generation = this.generation;
    this.pendingLoading = true;
    try {
      await this.repository.resolvePending(id, action);
      if (generation === this.generation) this.pendingItems = this.pendingItems.filter(item => item.id !== id);
    } catch (error) {
      if (generation === this.generation) this.pendingError = (error as Error).message;
      return;
    } finally { this.pendingLoading = false; }
    if (generation === this.generation) await this.loadPending();
  }

  async work(more: boolean = false): Promise<void> {
    if (this.workLoading || (more && !this.moreWork)) return;
    const generation = this.generation;
    const offset = more ? this.historyOffset : 0;
    this.workLoading = true;
    this.workError = '';
    try {
      const page = await this.repository.work(offset);
      if (generation !== this.generation) return;
      if (!more) this.current = page.current;
      const seen = new Set<string>(this.history.map((item: XopcAssistantWorkItem): string => item.id));
      this.history = more
        ? this.history.concat(page.items.filter((item: XopcAssistantWorkItem): boolean => !seen.has(item.id))) : page.items;
      this.historyTotal = page.items.length ? page.total : offset;
      this.historyOffset = offset + page.items.length;
      this.workLoaded = true;
    } catch (error) { if (generation === this.generation) this.workError = (error as Error).message; }
    finally { if (generation === this.generation) this.workLoading = false; }
  }

  async loadPrompt(id: string): Promise<void> {
    const generation = this.generation;
    const revision = ++this.promptRevision;
    try {
      const prompt = await this.repository.prompt(id);
      if (generation === this.generation && revision === this.promptRevision) this.clarification = prompt;
    } catch (_) { /* Task results remain useful when clarification is unavailable. */ }
  }

  async loadSchedules(): Promise<void> {
    if (this.schedulesLoading) return;
    const generation = this.generation;
    this.schedulesLoading = true;
    this.scheduleError = '';
    try {
      const items = await this.repository.schedules();
      if (generation === this.generation) {
        this.schedules = items;
        this.schedulesLoaded = true;
        if (items.some((item: XopcAutomation): boolean => Boolean(item.projectId))) {
          const names = await this.repository.projectNames();
          if (generation === this.generation) this.projectNames = names;
        }
      }
    } catch (error) { if (generation === this.generation) this.scheduleError = (error as Error).message; }
    finally { if (generation === this.generation) this.schedulesLoading = false; }
  }

  projectName(projectId?: string): string {
    return projectId ? (this.projectNames.get(projectId) ?? '') : '';
  }

  async loadFollowing(): Promise<void> {
    if (this.followingLoading) return;
    const generation = this.generation;
    this.followingLoading = true;
    this.followingError = '';
    try {
      const snapshot = await this.repository.following();
      if (generation === this.generation) { this.following = snapshot; this.followingLoaded = true; }
    } catch (error) { if (generation === this.generation) this.followingError = (error as Error).message; }
    finally { if (generation === this.generation) this.followingLoading = false; }
  }

  async loadPromotions(): Promise<void> {
    if (this.promotionsLoading) return;
    const generation = this.generation;
    this.promotionsLoading = true;
    this.promotionsError = '';
    try {
      const items = await this.repository.promotions();
      if (generation === this.generation) { this.promotions = items; this.promotionsLoaded = true; }
    } catch (error) { if (generation === this.generation) this.promotionsError = (error as Error).message; }
    finally { if (generation === this.generation) this.promotionsLoading = false; }
  }

  async loadFocusRules(): Promise<void> {
    if (this.focusRulesLoading) return;
    const generation = this.generation;
    this.focusRulesLoading = true;
    this.focusRulesError = '';
    try {
      const rules = await this.repository.focusRules();
      if (generation === this.generation) { this.focusRules = rules; this.focusRulesLoaded = true; }
    } catch (error) { if (generation === this.generation) this.focusRulesError = (error as Error).message; }
    finally { if (generation === this.generation) this.focusRulesLoading = false; }
  }

  async acceptPromotion(id: string): Promise<boolean> {
    if (!id || this.busyPromotionId) return false;
    const generation = this.generation;
    this.busyPromotionId = id;
    try {
      await this.repository.acceptPromotion(id);
      if (generation !== this.generation) return false;
      this.promotions = this.promotions.filter((item: XopcAutonomyPromotion): boolean => item.id !== id);
      void this.loadFocusRules();
      return true;
    } catch (_) {
      return false;
    } finally {
      if (generation === this.generation && this.busyPromotionId === id) this.busyPromotionId = '';
    }
  }

  async dismissPromotion(id: string): Promise<boolean> {
    if (!id || this.busyPromotionId) return false;
    const generation = this.generation;
    this.busyPromotionId = id;
    try {
      await this.repository.dismissPromotion(id);
      if (generation !== this.generation) return false;
      this.promotions = this.promotions.filter((item: XopcAutonomyPromotion): boolean => item.id !== id);
      return true;
    } catch (_) {
      return false;
    } finally {
      if (generation === this.generation && this.busyPromotionId === id) this.busyPromotionId = '';
    }
  }

  async toggleRecurringAttention(item: XopcProactiveRecurring): Promise<boolean> {
    if (!item.id || this.busyAttentionId) return false;
    const generation = this.generation;
    const nextStatus = item.status === 'paused' ? 'active' : 'paused';
    this.busyAttentionId = item.id;
    try {
      await this.repository.patchAttention(item.id, item.revision, nextStatus);
      if (generation !== this.generation) return false;
      await this.loadFollowing();
      return true;
    } catch (_) {
      if (generation === this.generation) void this.loadFollowing();
      return false;
    } finally {
      if (generation === this.generation && this.busyAttentionId === item.id) this.busyAttentionId = '';
    }
  }

  async stopRecurringAttention(item: XopcProactiveRecurring): Promise<boolean> {
    if (!item.id || this.busyAttentionId) return false;
    const generation = this.generation;
    this.busyAttentionId = item.id;
    try {
      await this.repository.patchAttention(item.id, item.revision, 'completed');
      if (generation !== this.generation) return false;
      await this.loadFollowing();
      return true;
    } catch (_) {
      if (generation === this.generation) void this.loadFollowing();
      return false;
    } finally {
      if (generation === this.generation && this.busyAttentionId === item.id) this.busyAttentionId = '';
    }
  }

  async toggleScheduleEnabled(item: XopcAutomation): Promise<boolean> {
    if (!item.id || this.busyScheduleId) return false;
    const generation = this.generation;
    this.busyScheduleId = item.id;
    try {
      const updated = await this.repository.patchScheduleEnabled(item.id, !item.enabled, item.updatedAtMs ?? 0);
      if (generation !== this.generation) return false;
      const nextList = this.schedules.map((entry: XopcAutomation): XopcAutomation =>
        entry.id === updated.id ? updated : entry);
      this.schedules = sortSchedules(nextList);
      return true;
    } catch (_) {
      if (generation === this.generation) void this.loadSchedules();
      return false;
    } finally {
      if (generation === this.generation && this.busyScheduleId === item.id) this.busyScheduleId = '';
    }
  }

  async runScheduleNow(item: XopcAutomation): Promise<boolean> {
    if (!item.id || this.busyScheduleId) return false;
    const generation = this.generation;
    this.busyScheduleId = item.id;
    try {
      await this.repository.runScheduleNow(item.id);
      if (generation !== this.generation) return false;
      void this.loadSchedules();
      return true;
    } catch (_) {
      return false;
    } finally {
      if (generation === this.generation && this.busyScheduleId === item.id) this.busyScheduleId = '';
    }
  }

  async toggleFocusRuleEnabled(rule: XopcFocusRule): Promise<boolean> {
    if (!rule.id || this.busyFocusRuleId) return false;
    const generation = this.generation;
    this.busyFocusRuleId = rule.id;
    try {
      const updated = await this.repository.patchFocusRuleEnabled(rule.id, !rule.enabled, rule.revision);
      if (generation !== this.generation) return false;
      this.focusRules = this.focusRules.map((entry: XopcFocusRule): XopcFocusRule =>
        entry.id === updated.id ? updated : entry);
      return true;
    } catch (_) {
      if (generation === this.generation) void this.loadFocusRules();
      return false;
    } finally {
      if (generation === this.generation && this.busyFocusRuleId === rule.id) this.busyFocusRuleId = '';
    }
  }

  async deleteFocusRule(rule: XopcFocusRule): Promise<boolean> {
    if (!rule.id || this.busyFocusRuleId) return false;
    const generation = this.generation;
    this.busyFocusRuleId = rule.id;
    try {
      await this.repository.deleteFocusRule(rule.id);
      if (generation !== this.generation) return false;
      this.focusRules = this.focusRules.filter((entry: XopcFocusRule): boolean => entry.id !== rule.id);
      return true;
    } catch (_) {
      return false;
    } finally {
      if (generation === this.generation && this.busyFocusRuleId === rule.id) this.busyFocusRuleId = '';
    }
  }

  retryDeliveries(): Promise<void> {
    return this.loadDeliveries(this.deliveryRetryMore);
  }

  async loadDeliveries(more: boolean = false): Promise<void> {
    if (this.deliveryLoading || (more && this.nextDeliveryOffset === null)) return;
    const generation = this.generation;
    const offset = more ? this.nextDeliveryOffset ?? 0 : 0;
    this.deliveryLoading = true;
    this.deliveryError = '';
    try {
      const page = await this.repository.deliveries(offset);
      if (generation !== this.generation) return;
      const seen = new Set<string>(this.deliveries.map((item: XopcAssistantDelivery): string => item.id));
      this.deliveries = more
        ? this.deliveries.concat(page.items.filter((item: XopcAssistantDelivery): boolean => !seen.has(item.id))) : page.items;
      this.nextDeliveryOffset = page.nextOffset !== null && page.nextOffset > offset ? page.nextOffset : null;
      this.deliveryLoaded = true;
    } catch (error) {
      if (generation === this.generation) {
        this.deliveryRetryMore = more;
        this.deliveryError = (error as Error).message;
      }
    } finally { if (generation === this.generation) this.deliveryLoading = false; }
  }
}
