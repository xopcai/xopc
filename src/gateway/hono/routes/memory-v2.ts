import type { Context, Hono } from 'hono';

import { resolveDefaultAgentId } from '../../../agent/agent-scope.js';
import {
  applyQuickProfileCorrection,
  getMemoryFileStore,
  getMemoryStoreMeta,
  runDreamingConsolidation,
  type MemoryDocKind,
  type MemoryPatchOp,
} from '../../../memory-store/index.js';
import type { AuthenticatedRouteDeps } from './deps.js';

async function readJsonBody(c: Context): Promise<Record<string, unknown>> {
  return await c.req.json().catch(() => ({})) as Record<string, unknown>;
}

function safeDefaultAgentId(): string {
  try {
    return resolveDefaultAgentId();
  } catch {
    return 'main';
  }
}

export function registerMemoryV2Routes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const getConfig = () => deps.service.getConfig();
  const strictWrite = deps.strictRateLimitMiddleware ?? (async (_c: Context, next: () => Promise<void>) => {
    await next();
  });

  authenticated.get('/api/memory/tree', (c) => {
    const store = getMemoryFileStore();
    const tree = store.getTree();
    const lastDreamingAtRaw = getMemoryStoreMeta('last_dreaming_at');
    const lastDreamingSummary = getMemoryStoreMeta('last_dreaming_summary');
    return c.json({
      ...tree,
      lastDreamingAt: lastDreamingAtRaw ? Number(lastDreamingAtRaw) : undefined,
      lastDreamingSummary: lastDreamingSummary || undefined,
    });
  });

  authenticated.get('/api/memory/docs/:docId', (c) => {
    const store = getMemoryFileStore();
    const docId = c.req.param('docId');
    const doc = docId === 'profile' ? store.readProfile() : store.readDoc(docId);
    if (!doc) return c.json({ error: 'Memory document not found' }, 404);
    return c.json({ doc });
  });

  authenticated.post('/api/memory/docs', async (c) => {
    const input = await readJsonBody(c);
    const kind = String(input.kind ?? 'topic') as Exclude<MemoryDocKind, 'profile' | 'archive'>;
    if (!['project', 'topic', 'agent', 'journal'].includes(kind)) {
      return c.json({ error: 'Invalid memory document kind' }, 400);
    }
    const title = String(input.title ?? '').trim();
    if (!title) return c.json({ error: 'Title is required' }, 400);
    const store = getMemoryFileStore();
    const doc = await store.createDoc(
      {
        kind,
        title,
        ...(typeof input.slug === 'string' && input.slug.trim() ? { slug: input.slug.trim() } : {}),
        ...(typeof input.projectId === 'string' && input.projectId.trim() ? { projectId: input.projectId.trim() } : {}),
        ...(typeof input.agentId === 'string' && input.agentId.trim() ? { agentId: input.agentId.trim() } : {}),
        ...(typeof input.summary === 'string' ? { summary: input.summary } : {}),
      },
      { actor: 'user' },
    );
    return c.json({ doc }, 201);
  });

  authenticated.put('/api/memory/docs/:docId/raw', async (c) => {
    const docId = c.req.param('docId');
    const input = await readJsonBody(c);
    if (typeof input.rawMarkdown !== 'string') {
      return c.json({ error: 'rawMarkdown string is required' }, 400);
    }
    const store = getMemoryFileStore();
    try {
      const result = await store.replaceRawDoc(docId, input.rawMarkdown, {
        actor: 'user',
        reason: typeof input.reason === 'string' ? input.reason : undefined,
      });
      return c.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save document';
      const status = /not found/i.test(msg) ? 404 : 500;
      return c.json({ error: msg }, status);
    }
  });

  authenticated.post('/api/memory/docs/:docId/patch', async (c) => {
    const docId = c.req.param('docId');
    const input = await readJsonBody(c);
    const action = String(input.action ?? '') as MemoryPatchOp['action'];
    if (!['add', 'replace', 'remove', 'toggle_pin', 'toggle_check', 'set_summary', 'update_meta'].includes(action)) {
      return c.json({ error: 'Invalid patch action' }, 400);
    }
    const store = getMemoryFileStore();
    try {
      const receipt = await store.patchDoc(
        docId,
        {
          action,
          ...(typeof input.section === 'string' ? { section: input.section } : {}),
          ...(typeof input.content === 'string' ? { content: input.content } : {}),
          ...(typeof input.match === 'string' ? { match: input.match } : {}),
          ...(typeof input.entryKey === 'string' ? { entryKey: input.entryKey } : {}),
          ...(typeof input.pinned === 'boolean' ? { pinned: input.pinned } : {}),
          ...(typeof input.isHardRule === 'boolean' ? { isHardRule: input.isHardRule } : {}),
          ...(typeof input.checked === 'boolean' ? { checked: input.checked } : {}),
          ...(typeof input.recordHistory === 'boolean' ? { recordHistory: input.recordHistory } : {}),
          ...(typeof input.title === 'string' ? { title: input.title } : {}),
          ...(typeof input.summary === 'string' ? { summary: input.summary } : {}),
          ...(typeof input.projectId === 'string' ? { projectId: input.projectId } : {}),
          origin: 'explicit',
        },
        {
          actor: 'user',
          reason: typeof input.reason === 'string' ? input.reason : undefined,
          skipSuppressionCheck: true,
        },
      );
      const doc = store.readDoc(docId);
      return c.json({ receipt, doc });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Patch failed' }, 400);
    }
  });

  authenticated.delete('/api/memory/docs/:docId', async (c) => {
    const docId = c.req.param('docId');
    const store = getMemoryFileStore();
    try {
      const result = await store.deleteDoc(docId, { actor: 'user' });
      return result.deleted ? c.json(result) : c.json({ error: 'Memory document not found' }, 404);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Delete failed' }, 400);
    }
  });

  authenticated.post('/api/memory/quick-correct', strictWrite, async (c) => {
    const input = await readJsonBody(c);
    const instruction = String(input.instruction ?? '').trim();
    if (!instruction) return c.json({ error: 'instruction is required' }, 400);
    try {
      const result = await applyQuickProfileCorrection({
        config: getConfig(),
        agentId: safeDefaultAgentId(),
        instruction,
      });
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Quick correction failed' }, 400);
    }
  });

  authenticated.get('/api/memory/search', (c) => {
    const query = (c.req.query('q') ?? '').trim();
    const includeArchive = c.req.query('includeArchive') === 'true';
    const rawLimit = Number(c.req.query('limit') ?? 20);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.trunc(rawLimit))) : 20;
    const store = getMemoryFileStore();
    const hits = query ? store.search(query, { includeArchive, limit }) : [];
    return c.json({ query, hits });
  });

  authenticated.get('/api/memory/revisions', (c) => {
    const docId = c.req.query('docId') || undefined;
    const rawLimit = Number(c.req.query('limit') ?? 40);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.trunc(rawLimit))) : 40;
    const beforeCreatedAt = c.req.query('before') ? Number(c.req.query('before')) : undefined;
    const store = getMemoryFileStore();
    const revisions = store.listRevisions({
      docId,
      limit,
      ...(beforeCreatedAt && Number.isFinite(beforeCreatedAt) ? { beforeCreatedAt } : {}),
    });
    return c.json({ revisions });
  });

  authenticated.post('/api/memory/revisions/:revisionId/revert', async (c) => {
    const revisionId = c.req.param('revisionId');
    const store = getMemoryFileStore();
    const result = await store.revertRevision(revisionId);
    if (!result.reverted) return c.json({ error: 'Revision not found' }, 404);
    const doc = result.docId ? store.readDoc(result.docId) : undefined;
    return c.json({ ...result, doc });
  });

  authenticated.post('/api/memory/consolidate', strictWrite, async (c) => {
    try {
      const result = await runDreamingConsolidation({
        config: getConfig(),
        agentId: safeDefaultAgentId(),
        trigger: 'manual',
      });
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Consolidation failed' }, 500);
    }
  });

  authenticated.post('/api/memory/reindex', (c) => {
    const store = getMemoryFileStore();
    const stats = store.reindexAll();
    store.regenerateIndex();
    return c.json({ ok: true, ...stats });
  });

  authenticated.post('/api/memory/debug-recall', async (c) => {
    const input = await readJsonBody(c);
    const query = String(input.query ?? '').trim();
    const store = getMemoryFileStore();
    const result = store.debugRecall({
      query,
      ...(typeof input.agentId === 'string' && input.agentId.trim() ? { agentId: input.agentId.trim() } : {}),
      ...(typeof input.projectId === 'string' && input.projectId.trim() ? { projectId: input.projectId.trim() } : {}),
      ...(typeof input.projectSlug === 'string' && input.projectSlug.trim() ? { projectSlug: input.projectSlug.trim() } : {}),
    });
    return c.json(result);
  });

  authenticated.post('/api/memory/feedback', async (c) => {
    const input = await readJsonBody(c);
    const entryKey = String(input.entryKey ?? '').trim();
    const docId = String(input.docId ?? '').trim();
    const rating = input.rating;
    if (!entryKey || !docId || (rating !== 'helpful' && rating !== 'irrelevant')) {
      return c.json({ error: 'entryKey, docId, and rating (helpful|irrelevant) are required' }, 400);
    }
    const store = getMemoryFileStore();
    store.recordFeedback(entryKey, docId, rating);
    return c.json({ ok: true });
  });

  const getMemorySettings = () => {
    const userContext = deps.service.currentConfig.userContext;
    return {
      memoryEnabled: userContext.enabled
        && userContext.userModel.enabled
        && userContext.knowledgeMemory.enabled,
      showMemoryReferences: userContext.userModel.showMemoryReferences,
      sensitiveWritePolicy: userContext.userModel.sensitiveWritePolicy,
    };
  };

  authenticated.get('/api/memory/settings', (c) => c.json({ settings: getMemorySettings() }));

  authenticated.patch('/api/memory/settings', strictWrite, async (c) => {
    const input = await readJsonBody(c);
    const memoryEnabled = input.memoryEnabled;
    const showMemoryReferences = input.showMemoryReferences;
    const sensitiveWritePolicy = input.sensitiveWritePolicy;
    if ((memoryEnabled !== undefined && typeof memoryEnabled !== 'boolean')
      || (showMemoryReferences !== undefined && typeof showMemoryReferences !== 'boolean')
      || (sensitiveWritePolicy !== undefined && !['deny', 'confirm', 'allow'].includes(String(sensitiveWritePolicy)))
      || (memoryEnabled === undefined && showMemoryReferences === undefined && sensitiveWritePolicy === undefined)) {
      return c.json({ error: 'At least one valid memory setting is required' }, 400);
    }
    const nextConfig = structuredClone(deps.service.currentConfig);
    if (typeof memoryEnabled === 'boolean') {
      if (memoryEnabled) {
        nextConfig.userContext.enabled = true;
      }
      nextConfig.userContext.userModel.enabled = memoryEnabled;
      nextConfig.userContext.knowledgeMemory.enabled = memoryEnabled;
    }
    if (typeof showMemoryReferences === 'boolean') {
      nextConfig.userContext.userModel.showMemoryReferences = showMemoryReferences;
    }
    if (sensitiveWritePolicy === 'deny' || sensitiveWritePolicy === 'confirm' || sensitiveWritePolicy === 'allow') {
      nextConfig.userContext.userModel.sensitiveWritePolicy = sensitiveWritePolicy;
    }
    const result = await deps.service.saveConfig(nextConfig);
    return result.saved
      ? c.json({ settings: getMemorySettings() })
      : c.json({ error: result.error ?? 'Failed to save memory settings' }, 500);
  });

  authenticated.get('/api/memory/export', (c) => {
    const store = getMemoryFileStore();
    const docs = store.listDocs({ includeArchive: true }).map((meta) => {
      const full = store.readDoc(meta.docId);
      return {
        docId: meta.docId,
        relPath: meta.relPath,
        title: meta.title,
        kind: meta.kind,
        scopeType: meta.scopeType,
        scopeId: meta.scopeId,
        rawMarkdown: full?.rawMarkdown ?? '',
      };
    });
    return c.json({
      exportedAt: new Date().toISOString(),
      memoryDir: store.getMemoryDir(),
      indexMarkdown: store.readIndex(),
      docs,
    });
  });
}
