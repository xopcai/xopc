import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import {
  AutomationCancelOutputSchema,
  AutomationDeleteOutputSchema,
  AutomationIdeaActivateRequestSchema,
  AutomationIdeaCategorySchema,
  AutomationIdeaFeedbackRequestSchema,
  AutomationMutationOutputSchema,
  AutomationReadAllOutputSchema,
  AutomationReadOutputSchema,
  AutomationRunMutationOutputSchema,
  ProductReadContracts,
} from '@xopcai/gateway-contract';
import { CapabilityError } from '../../../capabilities/runtime/dispatcher.js';
import { createAutomationDispatcher } from '../../../automations/api/dispatcher.js';
import { capabilityHttpContext, capabilityHttpError } from '../../../capabilities/adapters/http.js';
import {
  listAutomationIdeasForOwner,
  recordAutomationIdeaFeedback,
} from '../../../automations/ideas/index.js';
import { getAutomationSetup, openAutomationConfiguration } from '../../../automations/configuration-conversation.js';
import { resolveDefaultAgentId } from '../../../agent/agent-scope.js';
import type { Config } from '../../../config/schema.js';
import { getAssistantOwnerId } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';

function parseProjectId(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed || undefined;
}

export function registerAutomationRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;
  const capabilities = createAutomationDispatcher(service.automationServiceInstance, service.projects, () => service.currentConfig);
  const queueRun = async (c: Context, command: 'run' | 'rerun', id: string) => {
    try {
      const caller = capabilityHttpContext(c);
      const operation = `xopc.automations.${command}`;
      const { run } = AutomationRunMutationOutputSchema.parse(await capabilities.call(operation, { id }, caller,
        { ...capabilities.describe(operation, caller), idempotencyKey: c.req.header('idempotency-key') ?? randomUUID() }));
      return c.json({ run }, command === 'rerun' ? 201 : 200);
    } catch (error) { return capabilityHttpError(c, error); }
  };

  authenticated.post('/api/automations/configuration-conversations', async (c) => {
    try {
      const body = await c.req.json().catch(() => { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); });
      if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).some(key => !['automationId', 'projectId', 'runId'].includes(key))
        || (body.automationId !== undefined && typeof body.automationId !== 'string')
        || (body.projectId !== undefined && typeof body.projectId !== 'string')
        || (body.runId !== undefined && typeof body.runId !== 'string')) {
        throw new CapabilityError('INVALID_INPUT', 'Invalid automation configuration scope');
      }
      const projectId = body.projectId?.trim() || undefined;
      if (projectId && !service.projects?.get(projectId)) throw new CapabilityError('NOT_FOUND', 'Project not found');
      const conversationId = openAutomationConfiguration({ agentId: resolveDefaultAgentId(),
        automationId: body.automationId?.trim() || undefined, projectId, runId: body.runId?.trim() || undefined });
      return c.json({ conversationId }, 200);
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.get('/api/automations/configuration-conversations/:conversationId', async (c) => {
    try {
      const setup = getAutomationSetup(c.req.param('conversationId'));
      if (!setup) throw new CapabilityError('NOT_FOUND', 'Configuration conversation not found');
      const automation = setup.automationId ? await service.automationServiceInstance.get(setup.automationId) : null;
      return c.json({ automation, deleted: Boolean(setup.automationId && !automation) });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.get('/api/automations', async (c) => {
    try {
      const { items, executionSummaries } = ProductReadContracts['xopc.automations.list'].output.parse(await capabilities.call('xopc.automations.list',
        { projectId: parseProjectId(c.req.query('projectId')) }, capabilityHttpContext(c)));
      return c.json({ automations: items, executionSummaries });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automations', async (c) => {
    try {
      const body = await c.req.json().catch(() => { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); });
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.automations.create';
      const { automation } = AutomationMutationOutputSchema.parse(await capabilities.call(operation, body, caller,
        { ...capabilities.describe(operation, caller), idempotencyKey: c.req.header('idempotency-key') ?? randomUUID() }));
      return c.json({ automation }, 201);
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.get('/api/automations/metrics', async (c) => {
    try {
      const { metrics } = ProductReadContracts['xopc.automations.metrics'].output.parse(await capabilities.call('xopc.automations.metrics', {}, capabilityHttpContext(c)));
      return c.json(metrics);
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.get('/api/automations/ideas', async (c) => {
    try {
      const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
      const rawLocale = c.req.query('locale');
      const locale: 'zh' | 'en' = rawLocale?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
      const projectId = parseProjectId(c.req.query('projectId'));
      const rawLimit = Number(c.req.query('limit'));
      const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 6 ? rawLimit : 3;
      const rawCategory = c.req.query('category')?.trim();
      const parsedCategory = rawCategory ? AutomationIdeaCategorySchema.safeParse(rawCategory) : undefined;
      if (parsedCategory && !parsedCategory.success) {
        throw new CapabilityError('INVALID_INPUT', 'Invalid automation idea category');
      }
      const query = c.req.query('q')?.trim() || undefined;
      const includeGraduated = c.req.query('includeGraduated') === 'true' || c.req.query('includeGraduated') === '1';

      const payload = await listAutomationIdeasForOwner(
        {
          config: service.currentConfig as Config,
          ownerId,
          projects: service.projects,
          notes: service.notesServiceInstance,
        },
        {
          locale,
          projectId,
          limit,
          category: parsedCategory?.data,
          query,
          includeGraduated,
        },
      );
      return c.json({ ok: true, payload });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automations/ideas/feedback', deps.strictRateLimitMiddleware, async (c) => {
    try {
      const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
      const body = await c.req.json().catch(() => { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); });
      const parsed = AutomationIdeaFeedbackRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new CapabilityError('INVALID_INPUT', 'Invalid automation idea feedback');
      }
      recordAutomationIdeaFeedback(ownerId, parsed.data);
      return c.json({ ok: true });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automations/ideas/activate', deps.strictRateLimitMiddleware, async (c) => {
    try {
      const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
      const body = await c.req.json().catch(() => { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); });
      const parsed = AutomationIdeaActivateRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new CapabilityError('INVALID_INPUT', 'Invalid automation idea activation payload');
      }
      const { ideaId, intentKey, draft } = parsed.data;
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.automations.create';
      const { automation } = AutomationMutationOutputSchema.parse(
        await capabilities.call(
          operation,
          {
            name: draft.name,
            ...(draft.description ? { description: draft.description } : {}),
            ...(draft.projectId ? { projectId: draft.projectId } : {}),
            enabled: true,
            trigger: {
              kind: 'schedule',
              schedule: {
                kind: 'cron',
                expr: draft.cron,
                ...(draft.tz ? { tz: draft.tz } : {}),
              },
            },
            action: {
              kind: 'agent',
              instruction: draft.instruction,
            },
            delivery: {
              notificationPolicy: 'attention',
              destinations: [{ key: 'gateway', kind: 'gateway_event' }],
            },
          },
          caller,
          {
            ...capabilities.describe(operation, caller),
            idempotencyKey: c.req.header('idempotency-key') ?? randomUUID(),
          },
        ),
      );
      recordAutomationIdeaFeedback(ownerId, {
        ideaId,
        ...(intentKey ? { intentKey } : {}),
        action: 'accept',
      });
      return c.json({ ok: true, automation }, 201);
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automations/ideas/refresh', deps.strictRateLimitMiddleware, async (c) => {
    try {
      const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
      const rawLocale = c.req.query('locale');
      const locale: 'zh' | 'en' = rawLocale?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
      const projectId = parseProjectId(c.req.query('projectId'));
      const rawLimit = Number(c.req.query('limit'));
      const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 6 ? rawLimit : 3;
      const payload = await listAutomationIdeasForOwner(
        {
          config: service.currentConfig as Config,
          ownerId,
          projects: service.projects,
          notes: service.notesServiceInstance,
        },
        {
          locale,
          projectId,
          limit,
          forceRefresh: true,
        },
      );
      return c.json({ ok: true, payload });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automations/draft', async (c) => {
    try {
      const input = await c.req.json().catch(() => { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); });
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.automations.draft';
      return c.json(await capabilities.call(operation, input, caller, {
        ...capabilities.describe(operation, caller), idempotencyKey: c.req.header('idempotency-key') ?? randomUUID(),
      }), 201);
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automations/simulate', async (c) => {
    try {
      const body = await c.req.json().catch(() => { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); });
      return c.json(await capabilities.call('xopc.automations.simulate', body, capabilityHttpContext(c)));
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.get('/api/automation-runs', async (c) => {
    const automationId = c.req.query('automationId')?.trim();
    const projectId = parseProjectId(c.req.query('projectId'));
    try {
      const { items, nextCursor, hasMore } = ProductReadContracts['xopc.automations.history'].output.parse(await capabilities.call('xopc.automations.history', {
        automationId: automationId || undefined, projectId, cursor: c.req.query('cursor'),
        limit: c.req.query('limit') === undefined ? undefined : Number(c.req.query('limit')),
      }, capabilityHttpContext(c)));
      return c.json({ runs: items, nextCursor, hasMore });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.get('/api/automation-events', async (c) => {
    try {
      const { items } = ProductReadContracts['xopc.automations.events'].output.parse(await capabilities.call('xopc.automations.events', {
        type: c.req.query('type'), source: c.req.query('source'),
        limit: c.req.query('limit') === undefined ? undefined : Number(c.req.query('limit')),
      }, capabilityHttpContext(c)));
      return c.json({ items });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.get('/api/automation-deliveries', async (c) => {
    try {
      const { items } = ProductReadContracts['xopc.automations.deliveries'].output.parse(await capabilities.call('xopc.automations.deliveries', {
        runId: c.req.query('runId'), status: c.req.query('status'),
        limit: c.req.query('limit') === undefined ? undefined : Number(c.req.query('limit')),
      }, capabilityHttpContext(c)));
      return c.json({ items });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automation-events/:eventId/replay', async (c) => {
    try {
      const idempotencyKey = c.req.header('idempotency-key')?.trim();
      if (!idempotencyKey) throw new CapabilityError('INVALID_INPUT', 'Idempotency-Key is required');
      const body = await c.req.json().catch(() => { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); });
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.automations.replay_event';
      return c.json(await capabilities.call(operation, { ...body, id: c.req.param('eventId') }, caller,
        { ...capabilities.describe(operation, caller), idempotencyKey }), 202);
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automation-deliveries/:runId/:destinationKey/retry', async (c) => {
    try {
      const idempotencyKey = c.req.header('idempotency-key')?.trim();
      if (!idempotencyKey) throw new CapabilityError('INVALID_INPUT', 'Idempotency-Key is required');
      const body = await c.req.json().catch(() => { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); });
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.automations.retry_delivery';
      return c.json(await capabilities.call(operation, {
        ...body,
        runId: c.req.param('runId'),
        destinationKey: c.req.param('destinationKey'),
      }, caller, { ...capabilities.describe(operation, caller), idempotencyKey }), 202);
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.get('/api/automation-runs/product-events', async (c) => {
    try {
      const { items } = ProductReadContracts['xopc.automations.product_events'].output.parse(await capabilities.call('xopc.automations.product_events', {
        eventType: c.req.query('eventType'), source: c.req.query('source'),
        payloadKey: c.req.query('payloadKey'), payloadValue: c.req.query('payloadValue'),
        limit: c.req.query('limit') === undefined ? undefined : Number(c.req.query('limit')),
      }, capabilityHttpContext(c)));
      return c.json({ items });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.get('/api/automation-runs/:runId', async (c) => {
    try {
      const { run } = ProductReadContracts['xopc.automations.get_run'].output.parse(await capabilities.call('xopc.automations.get_run', { id: c.req.param('runId') }, capabilityHttpContext(c)));
      return c.json({ run });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.get('/api/automation-runs/:runId/events', async (c) => {
    try {
      const { events } = ProductReadContracts['xopc.automations.run_events'].output.parse(await capabilities.call('xopc.automations.run_events', { id: c.req.param('runId') }, capabilityHttpContext(c)));
      return c.json({ events });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automation-runs/:runId/read', async (c) => {
    try {
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.automations.read';
      const { marked } = AutomationReadOutputSchema.parse(await capabilities.call(operation, { id: c.req.param('runId') }, caller,
        { ...capabilities.describe(operation, caller), idempotencyKey: c.req.header('idempotency-key') ?? randomUUID() }));
      return c.json({ marked });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automation-runs/read-all', async (c) => {
    try {
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.automations.read_all';
      const { count } = AutomationReadAllOutputSchema.parse(await capabilities.call(operation, { projectId: parseProjectId(c.req.query('projectId')) }, caller,
        { ...capabilities.describe(operation, caller), idempotencyKey: c.req.header('idempotency-key') ?? randomUUID() }));
      return c.json({ count });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automation-runs/:runId/rerun', async (c) => {
    return queueRun(c, 'rerun', c.req.param('runId'));
  });

  authenticated.post('/api/automation-runs/:runId/repair-draft', async (c) => {
    try {
      const text = await c.req.text();
      let body: unknown;
      try { body = text ? JSON.parse(text) : {}; } catch { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new CapabilityError('INVALID_INPUT', 'Expected a request object');
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.automations.repair_draft';
      return c.json(await capabilities.call(operation, { ...body, id: c.req.param('runId') }, caller, {
        ...capabilities.describe(operation, caller), idempotencyKey: c.req.header('idempotency-key') ?? randomUUID(),
      }), 201);
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automation-runs/:runId/cancel', async (c) => {
    try {
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.automations.cancel';
      const { cancelled, confirmed } = AutomationCancelOutputSchema.parse(await capabilities.call(operation, { id: c.req.param('runId') }, caller,
        { ...capabilities.describe(operation, caller), idempotencyKey: c.req.header('idempotency-key') ?? randomUUID() }));
      return c.json({ cancelled, confirmed });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.get('/api/automations/:id', async (c) => {
    try {
      const { automation } = ProductReadContracts['xopc.automations.get'].output.parse(await capabilities.call('xopc.automations.get',
        { id: c.req.param('id') }, capabilityHttpContext(c)));
      return c.json({ automation });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.patch('/api/automations/:id', async (c) => {
    try {
      const body = await c.req.json().catch(() => { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); });
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new CapabilityError('INVALID_INPUT', 'Expected a patch object');
      const { expectedRevision: suppliedRevision, ...patch } = body;
      const key = c.req.header('idempotency-key');
      if (key !== undefined && suppliedRevision === undefined) {
        throw new CapabilityError('INVALID_INPUT', 'Idempotent automation changes require expectedRevision from the original read');
      }
      const id = c.req.param('id');
      const expectedRevision = suppliedRevision !== undefined ? suppliedRevision : (await service.automationServiceInstance.get(id))?.updatedAtMs;
      if (expectedRevision === undefined) throw new CapabilityError('NOT_FOUND', 'Automation not found');
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.automations.update';
      const { automation } = AutomationMutationOutputSchema.parse(await capabilities.call(operation, { id, expectedRevision, patch }, caller,
        { ...capabilities.describe(operation, caller), idempotencyKey: key ?? randomUUID() }));
      return c.json({ automation });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.delete('/api/automations/:id', async (c) => {
    try {
      const text = await c.req.text();
      let body: unknown = {};
      try { body = text ? JSON.parse(text) : {}; }
      catch { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); }
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'expectedRevision')) {
        throw new CapabilityError('INVALID_INPUT', 'Only expectedRevision is accepted');
      }
      const suppliedRevision = (body as { expectedRevision?: unknown }).expectedRevision;
      const key = c.req.header('idempotency-key');
      if (key !== undefined && suppliedRevision === undefined) throw new CapabilityError('INVALID_INPUT', 'Idempotent deletion requires the original expectedRevision');
      const id = c.req.param('id');
      const expectedRevision = suppliedRevision !== undefined ? suppliedRevision : (await service.automationServiceInstance.get(id))?.updatedAtMs ?? null;
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.automations.delete';
      const { removed } = AutomationDeleteOutputSchema.parse(await capabilities.call(operation, { id, expectedRevision }, caller,
        { ...capabilities.describe(operation, caller), idempotencyKey: key ?? randomUUID() }));
      return c.json({ removed });
    } catch (error) { return capabilityHttpError(c, error); }
  });

  authenticated.post('/api/automations/:id/run', async (c) => {
    return queueRun(c, 'run', c.req.param('id'));
  });

  for (const command of ['pause', 'resume'] as const) {
    authenticated.post(`/api/automations/:id/${command}`, async (c) => {
      try {
        const text = await c.req.text();
        let body: unknown = {};
        try { body = text ? JSON.parse(text) : {}; }
        catch { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)
          || Object.keys(body).some(key => key !== 'expectedRevision')) {
          throw new CapabilityError('INVALID_INPUT', 'Only expectedRevision is accepted');
        }
        const suppliedRevision = (body as { expectedRevision?: unknown }).expectedRevision;
        const key = c.req.header('idempotency-key');
        if (key !== undefined && suppliedRevision === undefined) {
          throw new CapabilityError('INVALID_INPUT', 'Idempotent automation changes require expectedRevision from the original read');
        }
        const id = c.req.param('id');
        const expectedRevision = suppliedRevision !== undefined ? suppliedRevision : (await service.automationServiceInstance.get(id))?.updatedAtMs;
        if (expectedRevision === undefined) throw new CapabilityError('NOT_FOUND', 'Automation not found');
        const caller = capabilityHttpContext(c);
        const operation = 'xopc.automations.set_enabled';
        const { automation } = AutomationMutationOutputSchema.parse(await capabilities.call(operation,
          { id, enabled: command === 'resume', expectedRevision }, caller,
          { ...capabilities.describe(operation, caller), idempotencyKey: key ?? randomUUID() }));
        return c.json({ automation });
      } catch (error) { return capabilityHttpError(c, error); }
    });
  }
}
