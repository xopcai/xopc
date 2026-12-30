import { Hono } from 'hono';
import { z } from 'zod';

import {
  listExecutionContextAuditsForConversation,
  recordExecutionContextFeedback,
  type ExecutionContextAudit,
} from '../../../agent/context/audit.js';
import { listChildRuns, stopChildRun, type ChildRunView } from '../../../agent/orchestration/child-run-monitor.js';
import { CredentialResolver } from '../../../auth/credentials.js';
import { TracingConfigSchema } from '../../../observability/config.js';
import {
  configureTracing,
  getDebugBlobs,
  isWorkbenchCaptureEnabled,
  localStore,
  testLangfuse,
  tracingConfig,
  tracingStatus,
} from '../../../observability/runtime.js';
import type { TraceRecord } from '../../../observability/types.js';
import { listAiUsageTrace } from '../../../storage/sqlite/ai-usage-repository.js';
import { isXopcDatabaseOpen } from '../../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const traceIdSchema = z.string().regex(/^[0-9a-f]{32}$/);
const blobHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().regex(/^\d{1,16}:[0-9a-f]{32}$/).optional(),
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().positive().optional(),
  status: z.enum(['running', 'success', 'error', 'cancelled', 'suspended', 'interrupted']).optional(),
  conversationId: z.string().max(200).optional(), runId: z.string().max(200).optional(), agentId: z.string().max(200).optional(),
});
const workbenchQuerySchema = querySchema.extend({
  onlyInterventions: z.preprocess((v) => v === 'true' || v === true || v === '1', z.boolean()).optional(),
  includeAuxiliary: z.preprocess((v) => v === 'true' || v === true || v === '1', z.boolean()).optional(),
  search: z.string().max(200).optional(),
});

function attachSessionTitles(traces: TraceRecord[]): Array<TraceRecord & { sessionTitle?: string }> {
  if (!traces.length || !isXopcDatabaseOpen()) return traces;
  const convIds = [...new Set(
    traces
      .map((t) => (typeof t.attributes['xopc.conversationId'] === 'string' ? t.attributes['xopc.conversationId'] : ''))
      .filter(Boolean),
  )];
  if (!convIds.length) return traces;
  try {
    const db = getSqliteDatabase();
    const placeholders = convIds.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT conversation_id, name FROM sessions WHERE conversation_id IN (${placeholders})`)
      .all(...convIds) as Array<{ conversation_id: string; name?: string | null }>;
    const titleMap = new Map<string, string>();
    for (const row of rows) {
      const name = typeof row.name === 'string' ? row.name.trim() : '';
      if (name) titleMap.set(row.conversation_id, name);
    }
    if (!titleMap.size) return traces;
    return traces.map((t) => {
      const convId = typeof t.attributes['xopc.conversationId'] === 'string' ? t.attributes['xopc.conversationId'] : '';
      const sessionTitle = convId ? titleMap.get(convId) : undefined;
      return sessionTitle ? { ...t, sessionTitle } : t;
    });
  } catch {
    return traces;
  }
}

function collectPrimaryBlobHashes(spans: readonly TraceRecord[], maxHashes = 80): string[] {
  const hashes: string[] = [];
  const seen = new Set<string>();
  const add = (hash: unknown) => {
    if (typeof hash !== 'string' || !hash || seen.has(hash) || hashes.length >= maxHashes) return;
    seen.add(hash);
    hashes.push(hash);
  };
  for (const span of spans) {
    const attrs = span.attributes;
    add(attrs['xopc.debug.outputBlobHash']);
    add(attrs['xopc.debug.toolInputBlobHash']);
    add(attrs['xopc.debug.toolResultBlobHash']);
    const blobRefsRaw = attrs['xopc.debug.blobRefs'];
    if (typeof blobRefsRaw === 'string') {
      try {
        const refs = JSON.parse(blobRefsRaw) as {
          stablePromptHash?: string;
          dynamicPromptHash?: string;
          toolsHash?: string;
        };
        add(refs.stablePromptHash);
        add(refs.dynamicPromptHash);
        add(refs.toolsHash);
      } catch {}
    }
  }
  return hashes;
}

type WorkbenchChildRun = ChildRunView & {
  traceId?: string;
};

type WorkbenchDelegatedTask = {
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
};

async function findLatestTraceForConversation(conversationId: string): Promise<TraceRecord | undefined> {
  try {
    const res = await localStore().request('listWorkbench', {
      conversationId,
      limit: 1,
    }) as { traces: TraceRecord[] };
    return res.traces[0];
  } catch {
    return undefined;
  }
}

async function collectConversationDispatchedAgents(conversationId: string): Promise<{
  childRuns: WorkbenchChildRun[];
  delegatedTasks: WorkbenchDelegatedTask[];
}> {
  let childRuns: WorkbenchChildRun[] = [];
  try {
    const rawChildren = listChildRuns(conversationId).slice(0, 20);
    childRuns = await Promise.all(rawChildren.map(async (child) => {
      const latest = await findLatestTraceForConversation(child.id);
      return { ...child, ...(latest ? { traceId: latest.traceId } : {}) };
    }));
  } catch {}

  let delegatedTasks: WorkbenchDelegatedTask[] = [];
  if (isXopcDatabaseOpen()) {
    try {
      const db = getSqliteDatabase();
      const rows = db.prepare(`SELECT
          t.task_id AS taskId,
          t.title AS title,
          t.status AS status,
          t.updated_at AS updatedAt,
          COALESCE(ts.conversation_id, tc.active_conversation_id) AS taskConversationId,
          COALESCE(ts.agent_id, tc.current_executor_agent_id) AS agentId,
          ts.status AS sessionStatus
        FROM task_origin_links o
        JOIN tasks t ON t.task_id = o.task_id
        LEFT JOIN task_conversations tc ON tc.task_id = t.task_id
        LEFT JOIN task_sessions ts ON ts.task_session_id = (
          SELECT s.task_session_id FROM task_sessions s
          WHERE s.task_id = t.task_id AND s.conversation_id IS NOT NULL
          ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1
        )
        WHERE o.conversation_id = ?
        ORDER BY t.updated_at DESC
        LIMIT 15`).all(conversationId) as Array<{
        taskId: string;
        title: string;
        status: string;
        updatedAt: number;
        taskConversationId: string | null;
        agentId: string | null;
        sessionStatus: string | null;
      }>;

      delegatedTasks = await Promise.all(rows.map(async (row) => {
        const latest = row.taskConversationId
          ? await findLatestTraceForConversation(row.taskConversationId)
          : undefined;
        const stats = latest && 'stats' in latest
          ? (latest as TraceRecord & { stats?: { generations?: number; toolCalls?: number; tokens?: number } }).stats
          : undefined;
        return {
          taskId: row.taskId,
          title: row.title,
          status: row.status,
          updatedAt: row.updatedAt,
          ...(row.agentId ? { agentId: row.agentId } : {}),
          ...(row.taskConversationId ? { taskConversationId: row.taskConversationId } : {}),
          ...(row.sessionStatus ? { sessionStatus: row.sessionStatus } : {}),
          ...(latest ? { traceId: latest.traceId, traceStatus: latest.status } : {}),
          ...(stats ? { generations: stats.generations, toolCalls: stats.toolCalls, tokens: stats.tokens } : {}),
        };
      }));
    } catch {}
  }

  return { childRuns, delegatedTasks };
}

async function buildWorkbenchRunPayload(traceId: string) {
  const detail = await localStore().request('detail', traceId) as { trace: TraceRecord; spans: TraceRecord[] } | null;
  if (!detail) return null;

  const primaryHashes = collectPrimaryBlobHashes(detail.spans);
  const blobs = primaryHashes.length ? await getDebugBlobs(primaryHashes).catch(() => ({})) : {};

  const conversationId = typeof detail.trace.attributes['xopc.conversationId'] === 'string'
    ? detail.trace.attributes['xopc.conversationId']
    : undefined;
  const runId = typeof detail.trace.attributes['xopc.runId'] === 'string'
    ? detail.trace.attributes['xopc.runId']
    : undefined;

  let executionContextAudits: ExecutionContextAudit[] = [];
  let usageEvents: unknown[] = [];
  if (isXopcDatabaseOpen()) {
    if (conversationId) {
      try {
        const windowStart = Math.max(0, detail.trace.startedAt - 15_000);
        const windowEnd = (detail.trace.endedAt ?? Date.now()) + 15_000;
        executionContextAudits = listExecutionContextAuditsForConversation({
          conversationId,
          fromMs: windowStart,
          toMs: windowEnd,
          limit: 6,
        });
      } catch {}
    }
    if (runId) {
      try {
        usageEvents = listAiUsageTrace(runId);
      } catch {}
    }
  }

  const dispatched = conversationId
    ? await collectConversationDispatchedAgents(conversationId)
    : { childRuns: [], delegatedTasks: [] };

  // Locate related child traces executed within the run's timeframe.
  let relatedTraces: TraceRecord[] = [];
  try {
    const windowFrom = Math.max(0, detail.trace.startedAt - 1_000);
    const windowTo = (detail.trace.endedAt ?? Date.now()) + 2_000;
    const nearby = await localStore().request('listWorkbench', {
      from: windowFrom,
      to: windowTo,
      limit: 20,
    }) as { traces: TraceRecord[] };
    relatedTraces = nearby.traces.filter((item) => item.traceId !== traceId);
  } catch {}

  return {
    trace: detail.trace,
    spans: detail.spans,
    blobs,
    executionContextAudits,
    usageEvents,
    relatedTraces,
    childRuns: dispatched.childRuns,
    delegatedTasks: dispatched.delegatedTasks,
    workbenchCaptureEnabled: isWorkbenchCaptureEnabled(),
  };
}

export function registerObservabilityRoutes(authenticated: Hono, { service, strictRateLimitMiddleware }: AuthenticatedRouteDeps): void {
  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: 'Invalid tracing request' }, 400);
    return c.json({ error: 'Tracing service unavailable' }, 503);
  });
  app.get('/tracing/settings', async c => {
    const resolver = new CredentialResolver();
    const secret = process.env.LANGFUSE_SECRET_KEY || await resolver.revealGatewayStoredApiKey('langfuse');
    const pub = process.env.LANGFUSE_PUBLIC_KEY || await resolver.revealGatewayStoredApiKey('langfuse-public');
    return c.json({ config: tracingConfig(), credentials: {
      publicKeyConfigured: Boolean(pub), secretKeyConfigured: Boolean(secret),
      publicKeySource: process.env.LANGFUSE_PUBLIC_KEY ? 'environment' : pub ? 'stored' : 'none',
      secretKeySource: process.env.LANGFUSE_SECRET_KEY ? 'environment' : secret ? 'stored' : 'none',
      baseUrlSource: process.env.LANGFUSE_BASE_URL ? 'environment' : 'config',
    } });
  });
  app.patch('/tracing/settings', strictRateLimitMiddleware, async c => {
    const parsed = TracingConfigSchema.parse(await c.req.json());
    if (parsed.capture === 'detailed') parsed.detailedUntil = Date.now() + 30 * 60 * 1000;
    else delete parsed.detailedUntil;
    const next = { ...service.currentConfig, observability: { tracing: parsed } };
    const result = await service.saveConfig(next);
    if (!result.saved) return c.json({ error: 'Could not save tracing configuration' }, 500);
    await configureTracing(parsed);
    return c.json({ ok: true, config: parsed });
  });
  app.put('/tracing/langfuse/credentials', strictRateLimitMiddleware, async c => {
    const body = z.object({ publicKey: z.string().trim().min(1).max(512).optional(), secretKey: z.string().trim().min(1).max(512).optional() }).strict().parse(await c.req.json());
    const resolver = new CredentialResolver();
    if (body.publicKey) await resolver.saveApiKey('langfuse-public', body.publicKey, { profileName: 'default' });
    if (body.secretKey) await resolver.saveApiKey('langfuse', body.secretKey, { profileName: 'default' });
    await configureTracing(service.currentConfig.observability?.tracing);
    return c.json({ ok: true });
  });
  app.post('/tracing/langfuse/credentials/:field/reveal', strictRateLimitMiddleware, async c => {
    const field = z.enum(['publicKey', 'secretKey']).parse(c.req.param('field'));
    const environmentKey = field === 'publicKey' ? 'LANGFUSE_PUBLIC_KEY' : 'LANGFUSE_SECRET_KEY';
    const provider = field === 'publicKey' ? 'langfuse-public' : 'langfuse';
    const key = process.env[environmentKey] || await new CredentialResolver().revealGatewayStoredApiKey(provider);
    c.header('Cache-Control', 'no-store');
    return c.json({ key: key || null });
  });
  app.delete('/tracing/langfuse/credentials', strictRateLimitMiddleware, async c => {
    const resolver = new CredentialResolver();
    await resolver.deleteProviderCredential('langfuse'); await resolver.deleteProviderCredential('langfuse-public');
    await configureTracing(service.currentConfig.observability?.tracing);
    return c.json({ ok: true });
  });
  app.post('/tracing/langfuse/test', strictRateLimitMiddleware, async c => c.json({ ok: await testLangfuse() }));
  app.get('/tracing/status', async c => c.json(await tracingStatus()));
  app.get('/traces', async c => c.json(await localStore().request('list', querySchema.parse(c.req.query()))));
  app.post('/traces/prune', strictRateLimitMiddleware, async c => { await localStore().request('prune'); return c.json({ ok: true }); });
  app.delete('/traces', strictRateLimitMiddleware, async c => { await localStore().clear(); return c.json({ ok: true }); });
  app.get('/traces/:traceId/export', async c => {
    const id = traceIdSchema.parse(c.req.param('traceId'));
    const data = await localStore().request('detail', id);
    if (!data) return c.json({ error: 'Trace not found' }, 404);
    c.header('Content-Disposition', `attachment; filename="trace-${id}.json"`);
    return c.json(data);
  });
  app.get('/traces/:traceId', async c => {
    const data = await localStore().request('detail', traceIdSchema.parse(c.req.param('traceId')));
    return data ? c.json(data) : c.json({ error: 'Trace not found' }, 404);
  });
  app.get('/workbench/runs', async c => {
    const result = await localStore().request('listWorkbench', workbenchQuerySchema.parse(c.req.query())) as {
      traces: TraceRecord[];
      nextCursor: string | null;
    };
    return c.json({
      ...result,
      traces: attachSessionTitles(result.traces ?? []),
      workbenchCaptureEnabled: isWorkbenchCaptureEnabled(),
    });
  });
  app.get('/workbench/by-run/:runId', async c => {
    const runId = z.string().trim().min(1).max(200).parse(c.req.param('runId'));
    const found = await localStore().request('listWorkbench', { runId, limit: 10, includeAuxiliary: true }) as { traces: TraceRecord[] };
    const first = found.traces.find((item) => item.type === 'agent' || item.name === 'agent.run') ?? found.traces[0];
    if (!first) return c.json({ error: 'Run trace not found' }, 404);
    const payload = await buildWorkbenchRunPayload(first.traceId);
    return payload ? c.json(payload) : c.json({ error: 'Trace not found' }, 404);
  });
  app.get('/workbench/runs/:traceId', async c => {
    const id = traceIdSchema.parse(c.req.param('traceId'));
    const payload = await buildWorkbenchRunPayload(id);
    return payload ? c.json(payload) : c.json({ error: 'Trace not found' }, 404);
  });
  app.post('/workbench/blobs', async c => {
    const body = z.object({ hashes: z.array(blobHashSchema).max(100) }).strict().parse(await c.req.json());
    const blobs = await getDebugBlobs(body.hashes);
    return c.json({ blobs });
  });
  app.get('/workbench/conversations/:conversationId/agents', async c => {
    const conversationId = z.string().trim().min(1).max(200).parse(c.req.param('conversationId'));
    const dispatched = await collectConversationDispatchedAgents(conversationId);
    return c.json(dispatched);
  });
  app.post('/workbench/conversations/:conversationId/subagents/:childId/stop', strictRateLimitMiddleware, async c => {
    const conversationId = z.string().trim().min(1).max(200).parse(c.req.param('conversationId'));
    const childId = z.string().trim().min(1).max(200).parse(c.req.param('childId'));
    try {
      stopChildRun(conversationId, childId);
      return c.json({ ok: true });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : 'Unable to stop subagent' }, 404);
    }
  });
  app.post('/workbench/feedback', strictRateLimitMiddleware, async c => {
    const body = z.object({
      turnId: z.string().trim().min(1).max(200),
      rating: z.enum(['helpful', 'irrelevant']),
      reason: z.string().trim().max(500).optional(),
    }).strict().parse(await c.req.json());
    if (!isXopcDatabaseOpen()) return c.json({ ok: false, error: 'Database unavailable' }, 503);
    const saved = recordExecutionContextFeedback(body);
    return c.json({ ok: saved });
  });
  authenticated.route('/api/observability', app);
}
