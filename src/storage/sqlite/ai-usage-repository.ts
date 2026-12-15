import type { AiUsageEvent, AiUsageFinish } from '../../usage/types.js';
import type { CloudBillingReceipt, UsageBilling, UsageTotals } from '@xopcai/gateway-contract';
import { creditMicroSchema } from '@xopcai/gateway-contract';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

const ERROR_SUMMARY_LIMIT = 512;
export const AI_USAGE_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;

function boundedError(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const withoutSecrets = value
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+/gi, 'Bearer [REDACTED]')
    .replace(/(api[_-]?key|token|secret)\s*[=:]\s*[^\s,;]+/gi, '$1=[REDACTED]');
  return withoutSecrets.slice(0, ERROR_SUMMARY_LIMIT);
}

export function insertAiUsageEvent(event: AiUsageEvent): void {
  runSqliteWriteTransaction((db) => {
    db.prepare(`INSERT INTO ai_usage_events (
      id, trace_id, parent_event_id, conversation_id, run_id, agent_id,
      category, operation, trigger_kind, reason_key, provider, model, status,
      started_at, finished_at, duration_ms, input_tokens, output_tokens,
      cache_read_tokens, cache_write_tokens, reasoning_tokens, total_tokens, total_input_tokens,
      estimated_cost_microusd, cost_source, pricing_snapshot_json, error_summary,
      created_at, updated_at, otel_trace_id, otel_span_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        event.id, event.traceId, event.parentEventId ?? null, event.conversationId ?? null,
        event.runId ?? null, event.agentId ?? null, event.category, event.operation,
        event.trigger, event.reasonKey, event.provider, event.model, event.status,
        event.startedAt, event.finishedAt ?? null, event.durationMs ?? null,
        event.inputTokens ?? null, event.outputTokens ?? null, event.cacheReadTokens ?? null,
        event.cacheWriteTokens ?? null, event.reasoningTokens ?? null, event.totalTokens ?? null, event.totalInputTokens ?? null,
        event.estimatedCostMicrousd ?? null, event.costSource,
        event.pricingSnapshot ? JSON.stringify(event.pricingSnapshot) : null,
        boundedError(event.errorSummary) ?? null, event.startedAt, event.startedAt, event.otelTraceId ?? null, event.otelSpanId ?? null,
      );
  });
}

export function finishAiUsageEvent(id: string, finish: AiUsageFinish & { estimatedCostMicrousd?: number }): void {
  const finishedAt = finish.finishedAt ?? Date.now();
  const usage = finish.usage;
  runSqliteWriteTransaction((db) => {
    db.prepare(`UPDATE ai_usage_events SET
      status = ?, finished_at = ?, duration_ms = MAX(0, ? - started_at),
      input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?,
      reasoning_tokens = ?, total_tokens = ?, total_input_tokens = ?, estimated_cost_microusd = ?,
      error_summary = ?, updated_at = ?
      WHERE id = ? AND status = 'running'`)
      .run(
        finish.status, finishedAt, finishedAt, usage?.input ?? null, usage?.output ?? null,
        usage?.cacheRead ?? null, usage?.cacheWrite ?? null, usage?.reasoning ?? null,
        usage?.totalTokens ?? null, finish.totalInputTokens ?? null, finish.estimatedCostMicrousd ?? null,
        boundedError(finish.errorSummary) ?? null, finishedAt, id,
      );
  });
}

export function markStaleAiUsageEventsUnknown(cutoffMs: number, now = Date.now()): number {
  return runSqliteWriteTransaction((db) => Number(db.prepare(`UPDATE ai_usage_events
    SET status = 'unknown', finished_at = ?, duration_ms = MAX(0, ? - started_at), updated_at = ?
    WHERE status = 'running' AND started_at < ?`).run(now, now, now, cutoffMs).changes));
}

export function pruneAiUsageEvents(cutoffMs: number): number {
  return runSqliteWriteTransaction((db) => Number(db.prepare(`DELETE FROM ai_usage_events
    WHERE status <> 'running' AND started_at < ?`).run(cutoffMs).changes));
}

export function getAiUsageEvent(id: string): Record<string, unknown> | undefined {
  return getSqliteDatabase().prepare('SELECT * FROM ai_usage_events WHERE id = ?').get(id) as Record<string, unknown> | undefined;
}

export function setAiUsageCloudRequest(id: string, requestId: string): void {
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(requestId)) return;
  runSqliteWriteTransaction(db => {
    db.prepare(`UPDATE ai_usage_events SET cloud_request_id = ?, updated_at = ?
      WHERE id = ? AND provider = 'xopc-cloud' AND cloud_billing_json IS NULL`)
      .run(requestId, Date.now(), id);
  });
}

export function setAiUsageCloudReceipt(id: string, receipt: CloudBillingReceipt): void {
  if (!['settled', 'released', 'expired', 'reserved', 'pending'].includes(receipt.state)) return;
  const state = receipt.state === 'settled' ? 'settled'
    : ['released', 'expired'].includes(receipt.state) ? 'released' : 'pending';
  const charged = state === 'settled' ? receipt.chargedCreditMicro : state === 'released' ? '0' : null;
  if (state === 'settled' && charged === null) return;
  creditMicroSchema.parse(receipt.reservedCreditMicro);
  creditMicroSchema.parse(receipt.releasedCreditMicro);
  if (charged !== null) creditMicroSchema.parse(charged);
  const billing: UsageBilling = {
    source: 'xopc_cloud', state, requestId: receipt.requestId,
    reservedCreditMicro: state === 'pending' ? receipt.reservedCreditMicro : '0',
    chargedCreditMicro: charged, releasedCreditMicro: receipt.releasedCreditMicro,
  };
  runSqliteWriteTransaction(db => {
    db.prepare(`UPDATE ai_usage_events SET cloud_billing_json = ?, updated_at = ?
      WHERE id = ? AND provider = 'xopc-cloud' AND cloud_request_id = ?
      AND COALESCE(json_extract(cloud_billing_json, '$.state'), '') NOT IN ('settled', 'released')`)
      .run(JSON.stringify(billing), Date.now(), id, receipt.requestId);
  });
}

export type AiUsageQuery = {
  from: number;
  to: number;
  category?: string;
  provider?: string;
  model?: string;
  agentId?: string;
  conversationId?: string;
};

type UsageRow = Record<string, string | number | null>;

function queryWhere(query: AiUsageQuery): { sql: string; values: Array<string | number> } {
  const clauses = ['started_at >= ?', 'started_at < ?'];
  const values: Array<string | number> = [query.from, query.to];
  const filters: Array<[keyof AiUsageQuery, string]> = [
    ['category', 'category'], ['provider', 'provider'], ['model', 'model'],
    ['agentId', 'agent_id'], ['conversationId', 'conversation_id'],
  ];
  for (const [key, column] of filters) {
    const value = query[key];
    if (typeof value === 'string' && value) {
      clauses.push(`${column} = ?`);
      values.push(value);
    }
  }
  return { sql: clauses.join(' AND '), values };
}

export function pendingAiUsageCloudReceiptIds(query: AiUsageQuery): string[] {
  const { sql, values } = queryWhere(query);
  return (getSqliteDatabase().prepare(`SELECT id FROM ai_usage_events WHERE ${sql}
    AND provider = 'xopc-cloud' AND cloud_request_id IS NOT NULL
    AND COALESCE(json_extract(cloud_billing_json, '$.state'), '') NOT IN ('settled', 'released')
    ORDER BY updated_at ASC, id ASC LIMIT 4`).all(...values) as { id: string }[]).map(row => row.id);
}

export function markAiUsageCloudReceiptAttempt(id: string): void {
  runSqliteWriteTransaction(db => {
    db.prepare(`UPDATE ai_usage_events SET updated_at = ? WHERE id = ? AND provider = 'xopc-cloud'`)
      .run(Date.now(), id);
  });
}

function usd(microusd: number): string {
  return (microusd / 1_000_000).toFixed(6).replace(/0+$/, '').replace(/\.$/, '') || '0';
}

export type AiUsageTotals = {
  calls: number;
  succeededCalls: number;
  failedCalls: number;
  unknownCostCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  knownCostUsd: string;
  costCompleteness: 'complete' | 'partial' | 'unknown';
  billing: NonNullable<UsageTotals['billing']>;
};

export type ConversationAiUsageTotals = Pick<
  AiUsageTotals,
  'calls' | 'unknownCostCalls' | 'totalTokens' | 'knownCostUsd' | 'costCompleteness'
>;

export type TaskAiUsageTotals = {
  calls: number;
  succeededCalls: number;
  failedCalls: number;
  unknownCostCalls: number;
  totalTokens: number;
  estimatedCostMicrousd: number;
  knownCostUsd: string;
  durationMs: number;
  costCompleteness: 'complete' | 'partial' | 'unknown';
};

function totalsFromRow(row: UsageRow): AiUsageTotals {
  const calls = Number(row.calls ?? 0);
  const unknownCostCalls = Number(row.unknown_cost_calls ?? 0);
  return {
    calls,
    succeededCalls: Number(row.succeeded_calls ?? 0),
    failedCalls: Number(row.failed_calls ?? 0),
    unknownCostCalls,
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    cacheReadTokens: Number(row.cache_read_tokens ?? 0),
    cacheWriteTokens: Number(row.cache_write_tokens ?? 0),
    totalTokens: Number(row.total_tokens ?? 0),
    knownCostUsd: usd(Number(row.known_cost_microusd ?? 0)),
    costCompleteness: Number(row.external_calls ?? 0) === 0 || unknownCostCalls === Number(row.external_calls)
      ? 'unknown'
      : unknownCostCalls > 0 ? 'partial' : 'complete',
    billing: {
      external: { calls: Number(row.external_calls ?? 0), estimatedCostUsd: usd(Number(row.known_cost_microusd ?? 0)), unknownCostCalls },
      localCalls: Number(row.local_calls ?? 0),
      cloud: { calls: Number(row.cloud_calls ?? 0), settledCalls: Number(row.cloud_final_calls ?? 0),
        pendingCalls: Number(row.cloud_pending_calls ?? 0), unavailableCalls: Number(row.cloud_unavailable_calls ?? 0),
        chargedCreditMicro: Number(row.cloud_final_calls ?? 0) > 0 ? String(row.cloud_charged_micro ?? '0') : null,
        reservedCreditMicro: Number(row.cloud_known_reservations ?? 0) > 0 ? String(row.cloud_reserved_micro ?? '0') : null },
    },
  };
}

const TOTALS_SQL = `COUNT(*) AS calls,
  SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded_calls,
  SUM(CASE WHEN status IN ('failed', 'aborted', 'unknown') THEN 1 ELSE 0 END) AS failed_calls,
  SUM(CASE WHEN provider <> 'xopc-cloud' AND cost_source <> 'local' AND estimated_cost_microusd IS NULL THEN 1 ELSE 0 END) AS unknown_cost_calls,
  SUM(CASE WHEN provider <> 'xopc-cloud' AND cost_source <> 'local' THEN 1 ELSE 0 END) AS external_calls,
  SUM(CASE WHEN provider <> 'xopc-cloud' AND cost_source = 'local' THEN 1 ELSE 0 END) AS local_calls,
  SUM(CASE WHEN provider = 'xopc-cloud' THEN 1 ELSE 0 END) AS cloud_calls,
  SUM(CASE WHEN provider = 'xopc-cloud' AND json_extract(cloud_billing_json, '$.state') IN ('settled', 'released') THEN 1 ELSE 0 END) AS cloud_final_calls,
  SUM(CASE WHEN provider = 'xopc-cloud' AND json_extract(cloud_billing_json, '$.state') = 'pending' THEN 1 ELSE 0 END) AS cloud_pending_calls,
  SUM(CASE WHEN provider = 'xopc-cloud' AND cloud_billing_json IS NULL THEN 1 ELSE 0 END) AS cloud_unavailable_calls,
  SUM(CASE WHEN provider = 'xopc-cloud' AND cloud_billing_json IS NOT NULL THEN 1 ELSE 0 END) AS cloud_known_reservations,
  CAST(COALESCE(SUM(CASE WHEN provider = 'xopc-cloud' THEN CAST(json_extract(cloud_billing_json, '$.chargedCreditMicro') AS INTEGER) ELSE 0 END), 0) AS TEXT) AS cloud_charged_micro,
  CAST(COALESCE(SUM(CASE WHEN provider = 'xopc-cloud' THEN CAST(json_extract(cloud_billing_json, '$.reservedCreditMicro') AS INTEGER) ELSE 0 END), 0) AS TEXT) AS cloud_reserved_micro,
  COALESCE(SUM(input_tokens), 0) AS input_tokens,
  COALESCE(SUM(output_tokens), 0) AS output_tokens,
  COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
  COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
  COALESCE(SUM(total_tokens), 0) AS total_tokens,
  COALESCE(SUM(CASE WHEN provider <> 'xopc-cloud' AND cost_source <> 'local' THEN estimated_cost_microusd ELSE 0 END), 0) AS known_cost_microusd`;

/** Aggregate all retained AI usage records for the requested conversations. */
export function summarizeAiUsageByConversations(
  conversationIds: readonly string[],
): Map<string, ConversationAiUsageTotals> {
  const uniqueIds = [...new Set(conversationIds.filter(Boolean))];
  const result = new Map<string, ConversationAiUsageTotals>();
  const db = getSqliteDatabase();

  // Stay comfortably below SQLite's bound-parameter limit for unusually large pages.
  for (let offset = 0; offset < uniqueIds.length; offset += 500) {
    const batch = uniqueIds.slice(offset, offset + 500);
    const rows = db.prepare(`SELECT conversation_id, ${TOTALS_SQL}
      FROM ai_usage_events
      WHERE conversation_id IN (${batch.map(() => '?').join(', ')})
      GROUP BY conversation_id`).all(...batch) as UsageRow[];
    for (const row of rows) {
      const totals = totalsFromRow(row);
      result.set(String(row.conversation_id), {
        calls: totals.calls,
        unknownCostCalls: totals.unknownCostCalls,
        totalTokens: totals.totalTokens,
        knownCostUsd: totals.knownCostUsd,
        costCompleteness: totals.costCompleteness,
      });
    }
  }

  return result;
}

const EMPTY_TASK_USAGE: TaskAiUsageTotals = {
  calls: 0,
  succeededCalls: 0,
  failedCalls: 0,
  unknownCostCalls: 0,
  totalTokens: 0,
  estimatedCostMicrousd: 0,
  knownCostUsd: '0',
  durationMs: 0,
  costCompleteness: 'unknown',
};

function taskTotalsFromRow(row: UsageRow | undefined): TaskAiUsageTotals {
  if (!row) return { ...EMPTY_TASK_USAGE };
  const calls = Number(row.calls ?? 0);
  if (calls === 0) return { ...EMPTY_TASK_USAGE };
  const unknownCostCalls = Number(row.unknown_cost_calls ?? 0);
  const externalCalls = Number(row.external_calls ?? 0);
  const cloudCalls = Number(row.cloud_calls ?? 0);
  const cloudUnavailable = Number(row.cloud_unavailable_calls ?? 0);
  const externalMicrousd = Number(row.known_cost_microusd ?? 0);
  const cloudChargedMicro = Number(row.cloud_charged_micro ?? 0);
  const estimatedCostMicrousd = externalMicrousd + cloudChargedMicro;
  const pricedCalls = externalCalls + cloudCalls;
  const unknownTotal = unknownCostCalls + cloudUnavailable;
  return {
    calls,
    succeededCalls: Number(row.succeeded_calls ?? 0),
    failedCalls: Number(row.failed_calls ?? 0),
    unknownCostCalls: unknownTotal,
    totalTokens: Number(row.total_tokens ?? 0),
    estimatedCostMicrousd,
    knownCostUsd: usd(estimatedCostMicrousd),
    durationMs: Number(row.total_duration_ms ?? 0),
    costCompleteness: pricedCalls === 0
      ? (Number(row.local_calls ?? 0) > 0 ? 'complete' : 'unknown')
      : unknownTotal >= pricedCalls
        ? 'unknown'
        : unknownTotal > 0 ? 'partial' : 'complete',
  };
}

/**
 * Aggregate retained AI usage events matched by run IDs and/or conversation IDs.
 * Each physical ai_usage_events row is counted at most once.
 */
export function summarizeAiUsageForRuns(input: {
  runIds?: readonly string[];
  conversationIds?: readonly string[];
}): TaskAiUsageTotals {
  const runIds = [...new Set((input.runIds ?? []).filter(Boolean))];
  const conversationIds = [...new Set((input.conversationIds ?? []).filter(Boolean))];
  if (runIds.length === 0 && conversationIds.length === 0) {
    return { ...EMPTY_TASK_USAGE };
  }
  const clauses: string[] = [];
  const params: string[] = [];
  if (runIds.length > 0) {
    clauses.push(`run_id IN (${runIds.map(() => '?').join(', ')})`);
    params.push(...runIds);
  }
  if (conversationIds.length > 0) {
    clauses.push(`conversation_id IN (${conversationIds.map(() => '?').join(', ')})`);
    params.push(...conversationIds);
  }
  const row = getSqliteDatabase().prepare(`SELECT ${TOTALS_SQL},
      COALESCE(SUM(duration_ms), 0) AS total_duration_ms
    FROM ai_usage_events
    WHERE ${clauses.join(' OR ')}`).get(...params) as UsageRow | undefined;
  return taskTotalsFromRow(row);
}

/**
 * Aggregate retained AI usage for a single task across all of its task_runs (deduplicated per event).
 * Conversation-level fallback matching is bounded to each run's active time window so unrelated turns
 * in a shared conversation are never attributed to the task.
 */
export function summarizeAiUsageForTask(taskId: string): TaskAiUsageTotals {
  if (!taskId) return { ...EMPTY_TASK_USAGE };
  const row = getSqliteDatabase().prepare(`WITH matched_events AS (
      SELECT DISTINCT e.id
      FROM task_runs r
      JOIN ai_usage_events e
        ON e.run_id = r.run_id
        OR (
          r.conversation_id IS NOT NULL
          AND e.conversation_id = r.conversation_id
          AND e.started_at >= COALESCE(r.started_at, r.queued_at)
          AND (r.completed_at IS NULL OR e.started_at <= r.completed_at)
        )
      WHERE r.task_id = ?
    )
    SELECT ${TOTALS_SQL},
      COALESCE(SUM(e.duration_ms), 0) AS total_duration_ms
    FROM matched_events m
    JOIN ai_usage_events e ON e.id = m.id`).get(taskId) as UsageRow | undefined;
  return taskTotalsFromRow(row);
}

/** Compute total prior wall-clock run duration (ms) for a task excluding an optional current run ID. */
export function summarizeTaskPriorWallClockMs(taskId: string, excludeRunId?: string): number {
  if (!taskId) return 0;
  const row = getSqliteDatabase().prepare(
    `SELECT COALESCE(SUM(
       MAX(0, COALESCE(completed_at, heartbeat_at, started_at) - started_at)
     ), 0) AS wall_ms
     FROM task_runs
     WHERE task_id = ?
       AND started_at IS NOT NULL
       AND (? IS NULL OR run_id <> ?)`,
  ).get(taskId, excludeRunId ?? null, excludeRunId ?? null) as { wall_ms?: number | null } | undefined;
  return Number(row?.wall_ms ?? 0);
}

export function summarizeAiUsage(query: AiUsageQuery): {
  totals: AiUsageTotals;
  byCategory: Array<{ key: string; totals: AiUsageTotals }>;
  byModel: Array<{ key: string; provider: string; model: string; totals: AiUsageTotals }>;
} {
  const { sql, values } = queryWhere(query);
  const db = getSqliteDatabase();
  const totals = totalsFromRow(db.prepare(`SELECT ${TOTALS_SQL} FROM ai_usage_events WHERE ${sql}`).get(...values) as UsageRow);
  const byCategory = (db.prepare(`SELECT category AS key, ${TOTALS_SQL} FROM ai_usage_events
    WHERE ${sql} GROUP BY category ORDER BY known_cost_microusd DESC, calls DESC`).all(...values) as UsageRow[])
    .map(row => ({ key: String(row.key), totals: totalsFromRow(row) }));
  const byModel = (db.prepare(`SELECT provider || '/' || model AS key, provider, model, ${TOTALS_SQL}
    FROM ai_usage_events WHERE ${sql} GROUP BY provider, model
    ORDER BY known_cost_microusd DESC, calls DESC`).all(...values) as UsageRow[])
    .map(row => ({ key: String(row.key), provider: String(row.provider), model: String(row.model), totals: totalsFromRow(row) }));
  return { totals, byCategory, byModel };
}

function eventFromRow(row: UsageRow) {
  const pricingSnapshot = typeof row.pricing_snapshot_json === 'string'
    ? JSON.parse(row.pricing_snapshot_json) as Record<string, number>
    : undefined;
  const estimatedCostUsd = row.provider === 'xopc-cloud' || row.cost_source === 'local' || row.estimated_cost_microusd === null
    ? undefined : usd(Number(row.estimated_cost_microusd));
  const billing: UsageBilling = row.provider === 'xopc-cloud'
    ? (row.cloud_billing_json ? JSON.parse(String(row.cloud_billing_json)) : {
        source: 'xopc_cloud', state: 'unavailable', requestId: row.cloud_request_id ?? undefined,
        reservedCreditMicro: null, chargedCreditMicro: null, releasedCreditMicro: null,
      })
    : row.cost_source === 'local' ? { source: 'local' } : { source: 'external_provider', currency: 'USD', estimatedCostUsd };
  return {
    id: String(row.id), traceId: String(row.trace_id),
    otelTraceId: row.otel_trace_id ? String(row.otel_trace_id) : undefined,
    otelSpanId: row.otel_span_id ? String(row.otel_span_id) : undefined,
    parentEventId: row.parent_event_id ? String(row.parent_event_id) : undefined,
    conversationId: row.conversation_id ? String(row.conversation_id) : undefined,
    runId: row.run_id ? String(row.run_id) : undefined,
    agentId: row.agent_id ? String(row.agent_id) : undefined,
    category: String(row.category), operation: String(row.operation), trigger: String(row.trigger_kind),
    reasonKey: String(row.reason_key), provider: String(row.provider), model: String(row.model),
    status: String(row.status), startedAt: Number(row.started_at),
    finishedAt: row.finished_at === null ? undefined : Number(row.finished_at),
    durationMs: row.duration_ms === null ? undefined : Number(row.duration_ms),
    inputTokens: row.input_tokens === null ? undefined : Number(row.input_tokens),
    totalInputTokens: row.total_input_tokens === null ? undefined : Number(row.total_input_tokens),
    outputTokens: row.output_tokens === null ? undefined : Number(row.output_tokens),
    cacheReadTokens: row.cache_read_tokens === null ? undefined : Number(row.cache_read_tokens),
    cacheWriteTokens: row.cache_write_tokens === null ? undefined : Number(row.cache_write_tokens),
    reasoningTokens: row.reasoning_tokens === null ? undefined : Number(row.reasoning_tokens),
    totalTokens: row.total_tokens === null ? undefined : Number(row.total_tokens),
    estimatedCostUsd, billing,
    costSource: String(row.cost_source), pricingSnapshot,
    errorSummary: row.error_summary ? String(row.error_summary) : undefined,
  };
}

export function listAiUsageEvents(query: AiUsageQuery & { limit?: number; before?: { startedAt: number; id: string } }) {
  const { sql, values } = queryWhere(query);
  const clauses = [sql];
  if (query.before) {
    clauses.push('(started_at < ? OR (started_at = ? AND id < ?))');
    values.push(query.before.startedAt, query.before.startedAt, query.before.id);
  }
  const limit = Math.min(200, Math.max(1, query.limit ?? 50));
  const rows = getSqliteDatabase().prepare(`SELECT * FROM ai_usage_events WHERE ${clauses.join(' AND ')}
    ORDER BY started_at DESC, id DESC LIMIT ?`).all(...values, limit + 1) as UsageRow[];
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map(eventFromRow);
  const last = items.at(-1);
  return { items, nextCursor: hasMore && last ? `${last.startedAt}:${last.id}` : undefined };
}

export function getAiUsageEventView(id: string) {
  const row = getAiUsageEvent(id) as UsageRow | undefined;
  return row ? eventFromRow(row) : undefined;
}

export function listAiUsageTrace(traceId: string) {
  return (getSqliteDatabase().prepare(`SELECT * FROM ai_usage_events WHERE trace_id = ?
    ORDER BY started_at ASC, id ASC`).all(traceId) as UsageRow[]).map(eventFromRow);
}
