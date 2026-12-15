import type {
  TaskContractInput,
  TaskDeliveryPack,
  TaskOutboxApproveRequest,
  TaskOutboxBatchDecideRequest,
  TaskOutboxDecisionResult,
  TaskOutboxItem,
  TaskOutboxStatus,
  TaskOvernightDraftRequest,
  TaskOvernightStartRequest,
} from '@xopcai/gateway-contract';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export interface OvernightTemplateInfo {
  id: 'research_brief' | 'weekly_digest' | 'competitor_scan' | 'data_synthesis' | 'code_audit';
  title: { zh: string; en: string };
  description: { zh: string; en: string };
  defaultRiskTier: 'low' | 'medium' | 'high';
  defaultBudget: {
    maxDurationMs: number;
    maxTotalTokens: number;
    maxCostMicrousd: number;
    maxToolCalls: number;
    handoffRatio: number;
  };
}

export interface OvernightDraftResponse {
  ok: true;
  templateId: OvernightTemplateInfo['id'];
  dueAt: number;
  draftSource: 'llm' | 'template';
  contract: TaskContractInput;
}

export async function fetchOvernightTemplates(): Promise<{ ok: true; templates: OvernightTemplateInfo[] }> {
  return fetchJson(apiUrl('/api/tasks/overnight-templates'));
}

export async function draftOvernightTask(input: TaskOvernightDraftRequest): Promise<OvernightDraftResponse> {
  return fetchJson(apiUrl('/api/tasks/overnight-draft'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function startOvernightTask(input: TaskOvernightStartRequest): Promise<{
  ok: true;
  runId?: string;
  model: { task: { id: string; title: string } };
}> {
  return fetchJson(apiUrl('/api/tasks/overnight-start'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function fetchTaskDeliveryPack(taskId: string): Promise<{ ok: true; deliveryPack: TaskDeliveryPack }> {
  return fetchJson(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/delivery-pack`));
}

export async function fetchOutboxItems(query: {
  taskId?: string;
  status?: TaskOutboxStatus;
  limit?: number;
} = {}): Promise<{ ok: true; items: TaskOutboxItem[]; pendingCount: number }> {
  const params = new URLSearchParams();
  if (query.taskId) params.set('taskId', query.taskId);
  if (query.status) params.set('status', query.status);
  if (query.limit) params.set('limit', String(query.limit));
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return fetchJson(apiUrl(`/api/outbox${suffix}`));
}

export async function approveOutboxItem(
  id: string,
  input: TaskOutboxApproveRequest = {},
): Promise<TaskOutboxDecisionResult> {
  return fetchJson(apiUrl(`/api/outbox/${encodeURIComponent(id)}/approve`), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function discardOutboxItem(
  id: string,
  decisionNote?: string,
): Promise<TaskOutboxDecisionResult> {
  return fetchJson(apiUrl(`/api/outbox/${encodeURIComponent(id)}/discard`), {
    method: 'POST',
    body: JSON.stringify(decisionNote ? { decisionNote } : {}),
  });
}

export async function batchDecideOutbox(
  input: TaskOutboxBatchDecideRequest,
): Promise<{ ok: true; results: TaskOutboxDecisionResult[]; pendingCount: number }> {
  return fetchJson(apiUrl('/api/outbox/batch-decide'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
