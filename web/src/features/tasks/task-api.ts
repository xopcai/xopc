import {
  ProductReadContracts,
  TaskCreateResponseSchema,
  TaskRetryResultSchema,
  type ProductReadInput,
  type TaskCommand,
  type TaskCreateRequest,
  type TaskCreateResponse,
  type TaskDetailResponse,
  type TaskListResponse,
  type TaskPatchRequest,
  type TaskRetryResult,
} from '@xopcai/gateway-contract';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type TaskDetail = TaskDetailResponse;
export type TaskListItem = TaskListResponse['items'][number];

export async function listTasks(
  query: ProductReadInput<'xopc.tasks.list'> = {},
): Promise<{ ok: true; items: TaskListItem[]; total: number }> {
  const params = new URLSearchParams();
  if (query.status) params.set('status', query.status);
  if (query.priority) params.set('priority', query.priority);
  if (query.projectId) params.set('projectId', query.projectId);
  if (query.search) params.set('search', query.search);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const suffix = params.toString();
  return ProductReadContracts['xopc.tasks.list'].output.parse(
    await fetchJson<unknown>(apiUrl(`/api/tasks${suffix ? `?${suffix}` : ''}`)),
  );
}

export async function createTask(input: TaskCreateRequest): Promise<TaskCreateResponse> {
  return TaskCreateResponseSchema.parse(await fetchJson<unknown>(apiUrl('/api/tasks'), {
    method: 'POST',
    body: JSON.stringify(input),
  }));
}

export async function fetchTask(taskId: string): Promise<TaskDetail> {
  return ProductReadContracts['xopc.tasks.get'].output.parse(
    await fetchJson<unknown>(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}`)),
  );
}

export async function ensureTaskConversation(taskId: string): Promise<{
  ok: true;
  conversationId: string;
  agentId: string;
  created: boolean;
  conversation: TaskDetail['conversation'];
}> {
  return fetchJson(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/conversation`), {
    method: 'POST',
  });
}

export async function updateTask(
  taskId: string,
  patch: Omit<TaskPatchRequest, 'expectedVersion'>,
  expectedVersion: number,
): Promise<TaskDetail> {
  await fetchJson(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}`), {
    method: 'PATCH',
    body: JSON.stringify({ ...patch, expectedVersion }),
  });
  return fetchTask(taskId);
}

export async function deleteTask(taskId: string): Promise<void> {
  await fetchJson(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}`), { method: 'DELETE' });
}

export async function commandTask(
  taskId: string,
  command: TaskCommand,
  expectedVersion: number,
  idempotencyKey: string = crypto.randomUUID(),
  source: 'web' | 'mobile' | 'api' = 'web',
): Promise<TaskDetail> {
  await fetchJson(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/commands`), {
    method: 'POST',
    body: JSON.stringify({ idempotencyKey, expectedVersion, command, source }),
  });
  return fetchTask(taskId);
}

export async function followUpTask(
  taskId: string,
  instruction: string,
  options?: { agentId?: string; idempotencyKey?: string },
): Promise<TaskDetail> {
  await fetchJson(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/follow-up`), {
    method: 'POST',
    body: JSON.stringify({
      instruction,
      ...(options?.agentId ? { agentId: options.agentId } : {}),
      idempotencyKey: options?.idempotencyKey ?? crypto.randomUUID(),
    }),
  });
  return fetchTask(taskId);
}

export async function resumeTask(
  taskId: string,
  options?: { instruction?: string; reason?: string; idempotencyKey?: string },
): Promise<TaskDetail> {
  await fetchJson(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/resume`), {
    method: 'POST',
    body: JSON.stringify({
      ...(options?.instruction ? { instruction: options.instruction } : {}),
      ...(options?.reason ? { reason: options.reason } : {}),
      idempotencyKey: options?.idempotencyKey ?? crypto.randomUUID(),
    }),
  });
  return fetchTask(taskId);
}

export async function cancelTask(
  taskId: string,
  options?: { reason?: string; idempotencyKey?: string },
): Promise<TaskDetail> {
  await fetchJson(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/cancel`), {
    method: 'POST',
    body: JSON.stringify({
      ...(options?.reason ? { reason: options.reason } : {}),
      idempotencyKey: options?.idempotencyKey ?? crypto.randomUUID(),
    }),
  });
  return fetchTask(taskId);
}

export async function resolveTaskWait(
  taskId: string,
  waitId: string,
  resolution?: unknown,
  idempotencyKey: string = crypto.randomUUID(),
): Promise<TaskDetail> {
  await fetchJson(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/waits/${encodeURIComponent(waitId)}/resolve`), {
    method: 'POST',
    body: JSON.stringify({ resolution, idempotencyKey }),
  });
  return fetchTask(taskId);
}

export async function retryTask(taskId: string, expectedRunId: string): Promise<TaskRetryResult> {
  return TaskRetryResultSchema.parse(await fetchJson<unknown>(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/retry`), {
    method: 'POST',
    body: JSON.stringify({ expectedRunId, idempotencyKey: crypto.randomUUID() }),
  }));
}

export async function cancelTaskRun(
  taskId: string,
  runId: string,
  expectedVersion: number,
): Promise<TaskDetail> {
  await fetchJson(apiUrl(`/api/task-runs/${encodeURIComponent(runId)}/cancel`), {
    method: 'POST',
    body: JSON.stringify({ expectedVersion, reason: 'Cancelled by user' }),
  });
  return fetchTask(taskId);
}

export async function handoffTask(
  taskId: string,
  toAgentId: string,
  expectedVersion: number,
): Promise<TaskDetail> {
  await fetchJson(apiUrl(`/api/tasks/${encodeURIComponent(taskId)}/handoff`), {
    method: 'POST',
    body: JSON.stringify({
      toAgentId,
      expectedVersion,
      idempotencyKey: crypto.randomUUID(),
    }),
  });
  return fetchTask(taskId);
}
