import { XopcClarification } from '../model/clarification';
import { XopcAssistantDeliveriesPage, XopcAssistantWorkItem, XopcAssistantWorkPage } from '../model/assistantOverview';
import { XopcPayload } from '../model/realtime';
import { XopcAutomation } from '../model/workspace';
import { gatewaySession } from '../service/gatewaySession';

const WORK_PAGE_SIZE: number = 10;

interface XopcAssistantClarificationSnapshot { clarification?: XopcClarification; }

export class XopcAssistantOverviewRepository {
  private async read<T>(path: string): Promise<T> {
    const response = JSON.parse(await gatewaySession.request(path)) as XopcPayload<T>;
    if (!response.payload) throw new Error('INVALID_ASSISTANT_OVERVIEW');
    return response.payload;
  }

  async work(offset: number, limit: number = WORK_PAGE_SIZE): Promise<XopcAssistantWorkPage> {
    const page = await this.read<XopcAssistantWorkPage>(
      '/api/assistant/activity?view=work&limit=' + limit + '&offset=' + offset);
    if (!Array.isArray(page.current) || !Array.isArray(page.items) || typeof page.total !== 'number') {
      throw new Error('INVALID_ASSISTANT_WORK');
    }
    return page;
  }

  async currentWork(): Promise<XopcAssistantWorkItem[]> {
    return (await this.work(0, 1)).current;
  }

  async deliveries(offset: number): Promise<XopcAssistantDeliveriesPage> {
    const page = await this.read<XopcAssistantDeliveriesPage>('/api/assistant/activity?view=deliverables&limit=15&offset=' + offset);
    if (!Array.isArray(page.items) || (page.nextOffset !== null && !(page.nextOffset > offset))) {
      throw new Error('INVALID_ASSISTANT_DELIVERIES');
    }
    return page;
  }

  async schedules(): Promise<XopcAutomation[]> {
    const items = await this.read<XopcAutomation[]>('/api/assistant/schedules');
    if (!Array.isArray(items)) throw new Error('INVALID_ASSISTANT_SCHEDULES');
    return items.slice().sort((a: XopcAutomation, b: XopcAutomation): number => {
      const next = (a.state?.nextRunAtMs ?? Number.MAX_SAFE_INTEGER) - (b.state?.nextRunAtMs ?? Number.MAX_SAFE_INTEGER);
      return next || (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0);
    });
  }

  async prompt(conversationId: string): Promise<XopcClarification | undefined> {
    const snapshot = await this.read<XopcAssistantClarificationSnapshot>(
      '/api/sessions/' + encodeURIComponent(conversationId) + '/clarification');
    return snapshot.clarification ?? undefined;
  }
}
