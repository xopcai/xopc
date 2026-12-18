import { assistantWorkNeedsAttention, assistantWorkStatus, XopcAssistantWorkItem } from '../model/assistantOverview';
import { XopcAssistantOverviewRepository } from '../repository/assistantOverviewRepository';
import { gatewaySession } from '../service/gatewaySession';

const ASSISTANT_ACTIVITY_REFRESH_MS: number = 10000;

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

  @Computed get attention(): XopcAssistantWorkItem[] { return this.current.filter(assistantWorkNeedsAttention); }

  @Computed get working(): XopcAssistantWorkItem[] {
    return this.current.filter((item: XopcAssistantWorkItem): boolean => item.phase !== 'closed' &&
      !assistantWorkNeedsAttention(item) && ['allocating', 'queued', 'running', 'verifying', 'waiting', 'in_progress']
        .includes(assistantWorkStatus(item)));
  }

  observe(conversationId: string, active: boolean): void {
    this.stop();
    const revision = gatewaySession.connectionRevision();
    if (conversationId !== this.conversationId || revision !== this.connectionRevision) {
      this.current = [];
      this.inboxPendingCount = 0;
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
      this.current = [];
      this.inboxPendingCount = 0;
      this.connectionRevision = revision;
    }
    this.loading = true;
    try {
      gatewaySession.assertConnection(revision);
      const page = await this.repository.work(0, 1);
      gatewaySession.assertConnection(revision);
      if (generation === this.generation) {
        this.current = page.current;
        this.inboxPendingCount = page.inboxPendingCount ?? 0;
      }
    } catch (_) {
      // Retry on the next refresh and keep the last snapshot from this connection.
    } finally {
      if (generation === this.generation) this.loading = false;
    }
  }
}
