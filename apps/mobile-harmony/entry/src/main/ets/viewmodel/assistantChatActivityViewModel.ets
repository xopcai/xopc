import { assistantWorkNeedsAttention, assistantWorkStatus, XopcAssistantWorkItem } from '../model/assistantOverview';
import { XopcAssistantOverviewRepository } from '../repository/assistantOverviewRepository';
import { gatewaySession } from '../service/gatewaySession';

const ASSISTANT_ACTIVITY_REFRESH_MS: number = 10000;

function assistantWorkSnapshotSignature(items: XopcAssistantWorkItem[]): string {
  return items.map((item: XopcAssistantWorkItem): string =>
    `${item.id}|${item.title}|${assistantWorkStatus(item)}|${item.updatedAt}|${item.prompt?.id ?? ''}`).join('\n');
}

@ObservedV2
export class XopcAssistantChatActivityViewModel {
  @Trace private current: XopcAssistantWorkItem[] = [];
  @Trace inboxPendingCount: number = 0;
  private readonly repository: XopcAssistantOverviewRepository = new XopcAssistantOverviewRepository();
  private conversationId: string = '';
  private connectionRevision: number = -1;
  private generation: number = 0;
  private timer: number = -1;
  private loading: boolean = false;
  private currentSignature: string = '';

  @Computed get attention(): XopcAssistantWorkItem[] { return this.current.filter(assistantWorkNeedsAttention); }

  @Computed get working(): XopcAssistantWorkItem[] {
    return this.current.filter((item: XopcAssistantWorkItem): boolean =>
      !assistantWorkNeedsAttention(item) && ['queued', 'running'].includes(assistantWorkStatus(item)));
  }

  observe(conversationId: string, active: boolean): void {
    this.stop();
    const revision = gatewaySession.connectionRevision();
    if (conversationId !== this.conversationId || revision !== this.connectionRevision) {
      if (this.current.length > 0) this.current = [];
      this.currentSignature = '';
      if (this.inboxPendingCount !== 0) this.inboxPendingCount = 0;
    }
    this.conversationId = conversationId;
    this.connectionRevision = revision;
    if (!conversationId || !active) return;
    this.timer = setInterval((): void => { void this.refresh(); }, ASSISTANT_ACTIVITY_REFRESH_MS);
    void this.refresh();
  }

  stop(): void {
    this.generation++;
    clearInterval(this.timer);
    this.timer = -1;
    this.loading = false;
  }

  async refresh(): Promise<void> {
    if (this.timer === -1 || this.loading) return;
    const generation = this.generation;
    const revision = gatewaySession.connectionRevision();
    if (revision !== this.connectionRevision) {
      if (this.current.length > 0) this.current = [];
      this.currentSignature = '';
      if (this.inboxPendingCount !== 0) this.inboxPendingCount = 0;
      this.connectionRevision = revision;
    }
    this.loading = true;
    try {
      gatewaySession.assertConnection(revision);
      const page = await this.repository.work(0, 1);
      gatewaySession.assertConnection(revision);
      if (generation === this.generation) {
        const nextSignature = assistantWorkSnapshotSignature(page.current);
        if (nextSignature !== this.currentSignature) {
          this.currentSignature = nextSignature;
          this.current = page.current;
        }
        const nextInbox = page.inboxPendingCount ?? 0;
        if (this.inboxPendingCount !== nextInbox) {
          this.inboxPendingCount = nextInbox;
        }
      }
    } catch (_) {
      // Retry on the next refresh and keep the last snapshot from this connection.
    } finally {
      if (generation === this.generation) this.loading = false;
    }
  }
}
