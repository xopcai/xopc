import { XopcClarification } from '../model/clarification';
import {
  normalizeFocusRuleMode,
  parseAutonomyPromotionsPage,
  parseFocusRulesPage,
  parseProactiveFollowingSnapshot,
  XopcAssistantDeliveriesPage,
  XopcAssistantWorkPage,
  XopcAutonomyPromotion,
  XopcAutonomyPromotionsPage,
  XopcFocusRule,
  XopcFocusRulesPage,
  XopcProactiveFollowingSnapshot,
} from '../model/assistantOverview';
import { XopcPayload } from '../model/realtime';
import { XopcAutomation } from '../model/workspace';
import { gatewaySession } from '../service/gatewaySession';

const WORK_PAGE_SIZE: number = 10;

interface XopcAssistantClarificationSnapshot { clarification?: XopcClarification; }
interface XopcAttentionPatchBody { revision: number; status: string; }
interface XopcScheduleEnabledPatchBody { enabled: boolean; expectedRevision: number; }
interface XopcFocusRuleEnabledPatchBody { enabled: boolean; expectedRevision: number; }

export interface XopcAssistantPendingItem {
  id: string;
  title: string;
  summary: string;
  preparedPayload?: XopcPendingPreparation;
  proposedAction?: XopcPendingProposal;
}
interface XopcPendingPreparation { preparedDraft?: string; }
interface XopcPendingProposal { kind: string; label: string; }
interface XopcPendingPage { items: XopcAssistantPendingItem[]; }
interface XopcPendingDecision { action: string; idempotencyKey: string; }

export class XopcAssistantOverviewRepository {
  private async read<T>(path: string): Promise<T> {
    const response = JSON.parse(await gatewaySession.request(path)) as XopcPayload<T>;
    if (!response.payload) throw new Error('INVALID_ASSISTANT_OVERVIEW');
    return response.payload;
  }

  private async mutate<T>(path: string, method: string, body: string): Promise<T> {
    const response = JSON.parse(await gatewaySession.request(path, method, body)) as XopcPayload<T>;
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

  async pending(): Promise<XopcAssistantPendingItem[]> {
    const page = await this.read<XopcPendingPage>('/api/proactive/inbox?limit=100');
    if (!Array.isArray(page.items)) throw new Error('INVALID_ASSISTANT_PENDING');
    return page.items;
  }

  async resolvePending(id: string, action: string): Promise<void> {
    const body: XopcPendingDecision = { action, idempotencyKey: 'ada-inbox:' + action + ':' + id };
    await gatewaySession.request('/api/proactive/inbox/' + encodeURIComponent(id) + '/act', 'POST', JSON.stringify(body));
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

  async patchScheduleEnabled(id: string, enabled: boolean, expectedRevision: number): Promise<XopcAutomation> {
    const body: XopcScheduleEnabledPatchBody = { enabled, expectedRevision };
    return await this.mutate<XopcAutomation>(
      '/api/assistant/schedules/' + encodeURIComponent(id),
      'PATCH',
      JSON.stringify(body)
    );
  }

  async runScheduleNow(id: string): Promise<void> {
    await gatewaySession.request('/api/assistant/schedules/' + encodeURIComponent(id) + '/run', 'POST', '{}');
  }

  async following(): Promise<XopcProactiveFollowingSnapshot> {
    const raw = await this.read<XopcProactiveFollowingSnapshot>('/api/proactivity/following');
    return parseProactiveFollowingSnapshot(raw);
  }

  async promotions(): Promise<XopcAutonomyPromotion[]> {
    const raw = await this.read<XopcAutonomyPromotionsPage>('/api/proactivity/autonomy-promotions?status=pending');
    return parseAutonomyPromotionsPage(raw);
  }

  async acceptPromotion(id: string): Promise<void> {
    await gatewaySession.request(
      '/api/proactivity/autonomy-promotions/' + encodeURIComponent(id) + '/accept',
      'POST',
      '{}'
    );
  }

  async dismissPromotion(id: string): Promise<void> {
    await gatewaySession.request(
      '/api/proactivity/autonomy-promotions/' + encodeURIComponent(id) + '/dismiss',
      'POST',
      '{}'
    );
  }

  async patchAttention(id: string, revision: number, status: 'active' | 'paused' | 'completed'): Promise<void> {
    const body: XopcAttentionPatchBody = { revision, status };
    await gatewaySession.request(
      '/api/proactivity/attention/' + encodeURIComponent(id),
      'PATCH',
      JSON.stringify(body)
    );
  }

  async focusRules(): Promise<XopcFocusRule[]> {
    const raw = await this.read<XopcFocusRulesPage>('/api/proactivity/focus-rules');
    return parseFocusRulesPage(raw);
  }

  async patchFocusRuleEnabled(id: string, enabled: boolean, expectedRevision: number): Promise<XopcFocusRule> {
    const body: XopcFocusRuleEnabledPatchBody = { enabled, expectedRevision };
    const updated = await this.mutate<XopcFocusRule>(
      '/api/proactivity/focus-rules/' + encodeURIComponent(id),
      'PATCH',
      JSON.stringify(body)
    );
    return {
      id: updated.id,
      title: updated.title,
      instruction: updated.instruction ?? '',
      mode: normalizeFocusRuleMode(updated.mode),
      enabled: updated.enabled !== false,
      revision: typeof updated.revision === 'number' && updated.revision > 0 ? updated.revision : expectedRevision + 1,
    };
  }

  async deleteFocusRule(id: string): Promise<void> {
    await gatewaySession.request('/api/proactivity/focus-rules/' + encodeURIComponent(id), 'DELETE');
  }

  async prompt(conversationId: string): Promise<XopcClarification | undefined> {
    const snapshot = await this.read<XopcAssistantClarificationSnapshot>(
      '/api/sessions/' + encodeURIComponent(conversationId) + '/clarification');
    return snapshot.clarification ?? undefined;
  }
}
