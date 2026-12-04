import { XopcClarification } from '../model/clarification';
import { assistantPromptNeedsAttention, assistantWorkNeedsAttention,
  XopcAssistantDelivery, XopcAssistantWorkGroup, XopcAssistantWorkItem } from '../model/assistantOverview';
import { XopcAutomation } from '../model/workspace';
import { XopcAssistantOverviewRepository } from '../repository/assistantOverviewRepository';

function ended(item: XopcAssistantWorkItem): boolean {
  return item.phase === 'closed' || item.operationalState === 'failed' || item.operationalState === 'cancelled';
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
  @Trace schedules: XopcAutomation[] = [];
  @Trace schedulesLoading: boolean = false;
  @Trace schedulesLoaded: boolean = false;
  @Trace scheduleError: string = '';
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
  @Computed get attentionCount(): number { return this.attention.length + (this.prompt ? 1 : 0); }
  @Computed get runningCount(): number {
    return this.active.filter((item: XopcAssistantWorkItem): boolean =>
      item.operationalState === 'running' || item.operationalState === 'verifying').length;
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

  dispose(): void { this.generation++; }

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
      if (generation === this.generation) { this.schedules = items; this.schedulesLoaded = true; }
    } catch (error) { if (generation === this.generation) this.scheduleError = (error as Error).message; }
    finally { if (generation === this.generation) this.schedulesLoading = false; }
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
