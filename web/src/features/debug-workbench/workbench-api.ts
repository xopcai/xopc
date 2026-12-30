import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export interface WorkbenchRunStats {
  generations: number;
  toolCalls: number;
  toolErrors: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  knownCostUsd: number;
  unknownCostCalls: number;
  hasIntervention: boolean;
  model?: string;
}

export interface WorkbenchSpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  type: 'agent' | 'generation' | 'tool' | 'span' | string;
  startedAt: number;
  endedAt?: number;
  status: string;
  partialReason?: string;
  sessionTitle?: string;
  stats?: WorkbenchRunStats;
  attributes: Record<string, string | number | boolean>;
}

export interface PromptSectionSummary {
  id: string;
  title: string;
  zone: 'stable' | 'dynamic';
  startOffset: number;
  endOffset: number;
  chars: number;
  estimatedTokens: number;
}

export interface ContextBudgetEvaluation {
  route: string;
  estimatedTokens: number;
  transcriptTokens: number;
  systemPromptTokens: number;
  currentUserTokens: number;
  toolSchemaTokens: number;
  imageTokens: number;
  reducibleToolResultTokens: number;
  triggerTokens: number;
  hardLimitTokens: number;
  usagePercent: number;
}

export interface PromptCacheSnapshot {
  modelRef: string;
  api: string;
  reasoning?: string;
  stableSystemDigest: string;
  dynamicSystemDigest: string;
  toolDigest: string;
  toolCount: number;
}

export interface PromptCacheInfo {
  snapshot: PromptCacheSnapshot;
  changes: string[];
}

export interface DebugInterventions {
  prunedToolResults: number;
  prunedImages: number;
  sharedEvidenceChars: number;
  sharedReviews: number;
  sharedReads: number;
  loopWarningInjected: boolean;
  transcriptRepaired: boolean;
  hasExecutionGuidance: boolean;
  hasReadAuthorization: boolean;
  contextProjectionReason?: string;
}

export interface DebugMessageRef {
  index: number;
  role: string;
  hash: string;
  rawBytes: number;
  estimatedTokens: number;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  blockTypes?: string[];
  preview?: string;
}

export interface DebugBlobRefs {
  stablePromptHash?: string;
  dynamicPromptHash?: string;
  toolsHash?: string;
  messages: DebugMessageRef[];
}

export interface ExecutionContextAuditItem {
  objectType: 'rule' | 'assertion' | 'goal' | 'priority' | 'knowledge';
  objectId: string;
  score?: number;
  reasons: string[];
  included: boolean;
}

export interface ExecutionContextAudit {
  runId: string;
  principalId: string;
  turnId: string;
  conversationId: string;
  queryHash: string;
  asOf: number;
  budget: {
    maxAssertions: number;
    maxKnowledge: number;
    maxChars: number;
  };
  metrics: Record<string, number>;
  items: ExecutionContextAuditItem[];
  createdAt: number;
}

export interface WorkbenchChildRun {
  id: string;
  parentConversationId: string;
  task: string;
  status: 'running' | 'success' | 'partial' | 'failed' | 'cancelled' | 'interrupted';
  output: string;
  startedAt: number;
  workspace?: string;
  modelRef?: string;
  agentId?: string;
  allowedTools?: string[];
  maxIterations?: number;
  traceId?: string;
}

export interface WorkbenchDelegatedTask {
  taskId: string;
  title: string;
  status: string;
  agentId?: string;
  taskConversationId?: string;
  sessionStatus?: string;
  updatedAt: number;
  traceId?: string;
  traceStatus?: string;
  generations?: number;
  toolCalls?: number;
  tokens?: number;
}

export interface WorkbenchDispatchedAgentsResponse {
  childRuns: WorkbenchChildRun[];
  delegatedTasks: WorkbenchDelegatedTask[];
}

export interface WorkbenchRunsResponse {
  traces: WorkbenchSpanRecord[];
  nextCursor: string | null;
  workbenchCaptureEnabled: boolean;
}

export interface WorkbenchRunPayload {
  trace: WorkbenchSpanRecord;
  spans: WorkbenchSpanRecord[];
  blobs: Record<string, string>;
  executionContextAudits: ExecutionContextAudit[];
  usageEvents: Array<Record<string, unknown>>;
  relatedTraces: WorkbenchSpanRecord[];
  childRuns?: WorkbenchChildRun[];
  delegatedTasks?: WorkbenchDelegatedTask[];
  workbenchCaptureEnabled: boolean;
}

export const workbenchUrl = (path: string) => apiUrl(`/api/observability/workbench/${path}`);

export async function fetchWorkbenchRuns(params: URLSearchParams): Promise<WorkbenchRunsResponse> {
  return fetchJson<WorkbenchRunsResponse>(workbenchUrl(`runs?${params.toString()}`));
}

export async function fetchWorkbenchRun(traceId: string): Promise<WorkbenchRunPayload> {
  return fetchJson<WorkbenchRunPayload>(workbenchUrl(`runs/${encodeURIComponent(traceId)}`));
}

export async function fetchWorkbenchRunByRunId(runId: string): Promise<WorkbenchRunPayload> {
  return fetchJson<WorkbenchRunPayload>(workbenchUrl(`by-run/${encodeURIComponent(runId)}`));
}

export async function fetchWorkbenchBlobs(hashes: string[]): Promise<Record<string, string>> {
  if (!hashes.length) return {};
  const res = await fetchJson<{ blobs: Record<string, string> }>(workbenchUrl('blobs'), {
    method: 'POST',
    body: JSON.stringify({ hashes: hashes.slice(0, 100) }),
  });
  return res.blobs ?? {};
}

export async function submitContextFeedback(input: {
  turnId: string;
  rating: 'helpful' | 'irrelevant';
  reason?: string;
}): Promise<{ ok: boolean }> {
  return fetchJson<{ ok: boolean }>(workbenchUrl('feedback'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function fetchConversationDispatchedAgents(conversationId: string): Promise<WorkbenchDispatchedAgentsResponse> {
  return fetchJson<WorkbenchDispatchedAgentsResponse>(
    workbenchUrl(`conversations/${encodeURIComponent(conversationId)}/agents`),
  );
}

export async function stopWorkbenchSubagent(conversationId: string, childId: string): Promise<{ ok: boolean }> {
  return fetchJson<{ ok: boolean }>(
    workbenchUrl(`conversations/${encodeURIComponent(conversationId)}/subagents/${encodeURIComponent(childId)}/stop`),
    { method: 'POST' },
  );
}
