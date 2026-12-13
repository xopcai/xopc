export type DebugBlobKind =
  | 'system_stable'
  | 'system_dynamic'
  | 'tools_schema'
  | 'message_item'
  | 'generation_output'
  | 'tool_input'
  | 'tool_result';

export type DebugBlobWrite = {
  hash: string;
  kind: DebugBlobKind;
  content: string;
  rawBytes: number;
};

export type TraceRunStats = {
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
};

export type TraceRecord = {
  traceId: string; spanId: string; parentSpanId?: string; name: string;
  type: 'agent' | 'generation' | 'tool' | 'span';
  startedAt: number; endedAt?: number; status: string;
  attributes: Record<string, string | number | boolean>;
};
export type TraceQuery = {
  limit?: number; cursor?: string; status?: string; conversationId?: string;
  runId?: string; agentId?: string; from?: number; to?: number;
  onlyInterventions?: boolean; search?: string;
};
