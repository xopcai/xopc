import type { Hono } from 'hono';
import { FollowUpCreateSchema, FollowUpCommandSchema, ObservationPrepareRequestSchema, ObservationCommandRequestSchema, ObservationTrialRequestSchema, RoutineAdoptRequestSchema, RoutineCommandRequestSchema } from '@xopcai/gateway-contract';
import { ObservationConflictError } from '../../../home-intelligence/observation.js';
import {
  HomeAdvisorRefreshRequestSchema,
  HomeAdviceMetricsSchema,
  HomeOpportunityFeedbackUndoRequestSchema,
  HomeOpportunityHistoryResponseSchema,
  HomeOpportunityActionRequestSchema,
  HomeOpportunityFeedbackRequestSchema,
} from '@xopcai/gateway-contract';
import { listAgentEntries } from '../../../agent/agent-scope.js';
import { detectAllExternalAgentRuntimesFast } from '../../../agent/external/registry.js';
import { listAutomations } from '../../../automations/storage/index.js';
import {
  buildChannelCatalogForConfig,
  buildChannelCatalogFromSnapshot,
  getChannelSetupStatus,
} from '../../../channels/catalog/channel-catalog-service.js';
import { resumeApprovedConnectorAction } from '../../../connectors/approval-resume.js';
import { listConnectorInstances } from '../../../connectors/instances.js';
import { normalizeConfiguredMcpServers } from '../../../config/mcp-config-normalize.js';
import type { Config } from '../../../config/schema.js';
import { inspectSelfConfig } from '../../../self-config/inspect.js';


import {
  acknowledgeHomeAttention,
  decideConnectorApproval,
  listConnectorConnections,
} from '../../../storage/sqlite/index.js';
import { acknowledgeWorkbenchFollowUp, listUnreadWorkbenchFollowUps } from '../../../proactive-hub/proactivity/one-shot/queries.js';
import {
  getLatestDailyBriefing,
  listActiveConsumedAttentionKeys,
  listAutonomyPromotions,
  listProactiveInboxItems,
  listPulseDigests,
  clearAttentionConsumption,
  recordAttentionConsumption,
  recordProactiveApprovalForAutonomy,
  recordProactiveRejectionForAutonomy,
} from '../../../proactive-hub/index.js';
import { listMatters } from '../../../proactive-hub/matters.js';
import { getUserProfileSnapshot } from '../../../user-model/profile.js';
import { getAssistantOwnerId } from '../../security/gateway-principal.js';
import { HomeQueryService } from '../../../tasks/home-query-service.js';
import { ProjectOperatingViewService } from '../../../tasks/project-operating-view-service.js';
import { buildMobileChatStarters, type WelcomeReadinessSnapshot } from '../../../home-intelligence/chat-starters.js';
import {
  listPreparedHomeDrafts,
  preparePrivateDraftForOpportunity,
} from '../../../home-intelligence/draft-preparer.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import {
  HomeOpportunityActionError,
  HomeOpportunityNotFoundError,
} from '../../../home-intelligence/application-service.js';

export { buildHomeWorkbench, decisionFromTask } from '../../../tasks/home-query-service.js';

/** Register the unified work-home read model and its decision actions. */
export function registerHomeRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;
  const home = new HomeQueryService(service, (locale) => service.homeIntelligence.getAdvisor(locale), listUnreadWorkbenchFollowUps);

  authenticated.get('/api/home', async (c) => {
    const locale = c.req.query('locale');
    return c.json({ ...await home.getSnapshot(locale, c.req.query('attention') === 'all'),
      observation: service.currentConfig.userContext.enabled && service.currentConfig.userContext.homeIntelligence.enabled
        ? service.homeIntelligence.getObservation() : undefined });
  });

  async function collectWelcomeReadiness(ownerId: string): Promise<WelcomeReadinessSnapshot> {
    const config = service.currentConfig as Config;
    const [inspection, notesResult] = await Promise.all([
      inspectSelfConfig(config, { domain: 'all', ownerId }),
      (async () => {
        try {
          return await service.notesServiceInstance?.listNotes({ limit: 1 });
        } catch {
          return null;
        }
      })(),
    ]);

    const byDomain = new Map(inspection.domains.map((entry) => [entry.domain, entry]));
    const webSearch = byDomain.get('web_search');
    const channels = byDomain.get('channels');
    const voice = byDomain.get('voice');
    const browser = byDomain.get('browser');
    const computer = byDomain.get('computer');

    const mcpServers = normalizeConfiguredMcpServers(config.mcp?.servers);
    const hasMcpServers = Object.keys(mcpServers).length > 0;
    const hasConnectorInstances = (() => {
      try {
        return listConnectorInstances(config).some((instance) => instance.enabled !== false);
      } catch {
        return false;
      }
    })();
    const hasActiveConnectorConnections = (() => {
      try {
        return listConnectorConnections({ principalId: ownerId }).some((conn) => conn.status === 'active');
      } catch {
        return false;
      }
    })();

    const voiceDetails = voice?.details as {
      tts?: { enabled?: boolean; provider?: string; trigger?: string; readiness?: string };
      stt?: { enabled?: boolean; readiness?: string };
    } | undefined;
    const realtimeOmniKey = config.voice?.realtime?.omni?.apiKey;
    const hasRealtimeVoice = Boolean(
      (typeof realtimeOmniKey === 'string' && realtimeOmniKey.trim().length > 0)
      || config.voice?.realtime?.boson,
    );
    const hasSttReady = voiceDetails?.stt?.enabled === true && voiceDetails?.stt?.readiness === 'ready';
    const hasExplicitTts =
      voiceDetails?.tts?.enabled === true
      && voiceDetails?.tts?.readiness === 'ready'
      && (voiceDetails.tts.trigger !== 'off' || voiceDetails.tts.provider !== 'edge');

    const hasCustomSkills = (() => {
      try {
        return service.marketplace.getSkillsApi().catalog.some(
          (skill) => skill.source !== 'builtin' && skill.enabled !== false,
        );
      } catch {
        return false;
      }
    })();

    const hasAutomations = (() => {
      try {
        return listAutomations().length > 0;
      } catch {
        return false;
      }
    })();

    const hasLocalApps = (() => {
      try {
        return service.localApps.list().length > 0;
      } catch {
        return false;
      }
    })();

    const hasProjects = (() => {
      try {
        return service.projects.list({ status: 'active', limit: 1 }).total > 0;
      } catch {
        return false;
      }
    })();

    const enabledAgents = (() => {
      try {
        return listAgentEntries().filter((entry) => entry.enabled !== false);
      } catch {
        return [];
      }
    })();

    const agentCount = enabledAgents.length > 0 ? enabledAgents.length : 1;
    const connectedExternalKinds = new Set(
      enabledAgents
        .map((entry) => entry.execution?.kind)
        .filter((kind): kind is NonNullable<typeof kind> => Boolean(kind)),
    );
    const hasExternalAgents = connectedExternalKinds.size > 0;
    const detectedExternalRuntimes = (() => {
      try {
        return detectAllExternalAgentRuntimesFast()
          .filter((entry) => entry.installed && !connectedExternalKinds.has(entry.kind))
          .map((entry) => entry.kind);
      } catch {
        return [];
      }
    })();

    const hasCatalogChannelReady = (() => {
      try {
        const loader = typeof service.getExtensionLoader === 'function' ? service.getExtensionLoader() : undefined;
        const snapshot = loader?.getManifestSnapshot();
        const catalog = snapshot
          ? buildChannelCatalogFromSnapshot(snapshot)
          : buildChannelCatalogForConfig(config);
        return catalog.entries.some((entry) => {
          const status = getChannelSetupStatus(config, entry.id, entry);
          return status.enabled && status.ready;
        });
      } catch {
        return false;
      }
    })();

    return {
      hasWebSearch: webSearch?.configured === true,
      hasConnectedTools: hasMcpServers || hasConnectorInstances || hasActiveConnectorConnections,
      hasChannels: channels?.ready === true || channels?.configured === true || hasCatalogChannelReady,
      hasVoice: hasRealtimeVoice || hasSttReady || hasExplicitTts,
      hasBrowser: browser?.configured === true,
      hasComputer: computer?.configured === true,
      hasCustomSkills,
      hasAutomations,
      hasNotes: (notesResult?.total ?? 0) > 0,
      hasLocalApps,
      hasProjects,
      agentCount,
      hasExternalAgents,
      detectedExternalRuntimes,
    };
  }

  authenticated.get('/api/home/welcome-readiness', async (c) => {
    const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
    return c.json({
      ok: true,
      payload: await collectWelcomeReadiness(ownerId),
    });
  });

  authenticated.get('/api/home/starters', async (c) => {
    const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
    const rawLocale = c.req.query('locale');
    const locale: 'zh' | 'en' = rawLocale?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
    const rawProjectId = c.req.query('projectId')?.trim() || undefined;
    const rawLimit = Number(c.req.query('limit'));
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 5 ? rawLimit : 5;
    const now = Date.now();

    const greeting = (() => {
      try {
        const profile = getUserProfileSnapshot();
        return { callName: profile.callName, timezone: profile.timezone };
      } catch {
        return {};
      }
    })();

    const projectNameLookup = (projectId: string): string | undefined => {
      try {
        return service.projects?.getWithDetails?.(projectId)?.name ?? service.projects?.get?.(projectId)?.name;
      } catch {
        return undefined;
      }
    };

    const projectOperatingView = (() => {
      if (!rawProjectId || !service.projects) return undefined;
      try {
        return new ProjectOperatingViewService(service.projects).get(rawProjectId);
      } catch {
        return undefined;
      }
    })();

    const advisor = (() => {
      try {
        return service.homeIntelligence?.getAdvisor?.(locale);
      } catch {
        return undefined;
      }
    })();

    const proactiveItems = (() => {
      try {
        return listProactiveInboxItems(ownerId, { includeActed: false, limit: 12 });
      } catch {
        return [];
      }
    })();

    const pulseDigests = (() => {
      if (rawProjectId) return [];
      try {
        return listPulseDigests(ownerId);
      } catch {
        return [];
      }
    })();

    const matters = (() => {
      try {
        return listMatters(ownerId, { includeClosed: false });
      } catch {
        return [];
      }
    })();

    const latestBriefing = (() => {
      if (rawProjectId) return undefined;
      try {
        return getLatestDailyBriefing(ownerId, now);
      } catch {
        return undefined;
      }
    })();

    const preparedDrafts = (() => {
      try {
        return new Map(listPreparedHomeDrafts(ownerId, now).map((draft) => [draft.opportunityId, draft]));
      } catch {
        return undefined;
      }
    })();

    const pendingPromotions = (() => {
      if (rawProjectId) return [];
      try {
        return listAutonomyPromotions(ownerId, { status: 'pending' });
      } catch {
        return [];
      }
    })();

    const consumedKeys = listActiveConsumedAttentionKeys(ownerId, now);

    const preliminary = buildMobileChatStarters({
      locale,
      now,
      limit,
      projectId: rawProjectId,
      projectName: rawProjectId ? projectNameLookup(rawProjectId) : undefined,
      projectOperatingView,
      greeting,
      advisor,
      proactiveItems,
      pulseDigests,
      latestBriefing,
      preparedDrafts,
      pendingPromotions,
      consumedKeys,
      matters,
      projectNameLookup,
    });

    if (rawProjectId || preliminary.cards.length > 0 || preliminary.clarification) {
      return c.json({ ok: true, payload: preliminary });
    }

    const readiness = await collectWelcomeReadiness(ownerId).catch(() => undefined);
    const payload = buildMobileChatStarters({
      locale,
      now,
      limit,
      greeting,
      advisor,
      proactiveItems,
      pulseDigests,
      latestBriefing,
      preparedDrafts,
      pendingPromotions,
      consumedKeys,
      matters,
      readiness,
      projectNameLookup,
    });
    return c.json({ ok: true, payload });
  });

  authenticated.get('/api/home/drafts', (c) => {
    const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
    return c.json({ ok: true, payload: { drafts: listPreparedHomeDrafts(ownerId) } });
  });

  authenticated.post('/api/home/opportunities/:id/prepare-draft', deps.strictRateLimitMiddleware, async (c) => {
    const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
    const rawLocale = c.req.query('locale');
    const locale: 'zh' | 'en' = rawLocale?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
    const opportunityId = c.req.param('id');
    const advisor = service.homeIntelligence?.getAdvisor?.(locale);
    const opportunity = advisor?.state === 'ready'
      ? [advisor.primary, ...advisor.alternatives].find((item) => item.id === opportunityId)
      : undefined;
    if (!opportunity) {
      return c.json({ ok: false, error: 'Home opportunity is unavailable' }, 404);
    }
    const draft = await preparePrivateDraftForOpportunity({
      ownerId,
      opportunity,
      locale,
      force: true,
    });
    return c.json({ ok: true, payload: draft }, 201);
  });

  authenticated.get('/api/home/follow-ups',(c)=>c.json({items:service.homeIntelligence.followUps.list()}));
  authenticated.post('/api/home/follow-ups',deps.strictRateLimitMiddleware,async(c)=>{
    const parsed=FollowUpCreateSchema.safeParse(await c.req.json().catch(()=>null));
    if(!parsed.success)return c.json({ok:false,error:'Invalid continuing goal'},400);
    try{return c.json(service.homeIntelligence.followUps.create(parsed.data));}
    catch(err){if(err instanceof ObservationConflictError)return c.json({ok:false,error:err.message},409);throw err;}
  });
  authenticated.post('/api/home/follow-ups/:id/command',deps.strictRateLimitMiddleware,async(c)=>{
    const parsed=FollowUpCommandSchema.safeParse(await c.req.json().catch(()=>null));
    if(!parsed.success)return c.json({ok:false,error:'Invalid goal action'},400);
    try{return c.json(await service.homeIntelligence.followUps.command(c.req.param('id'),parsed.data));}
    catch(err){if(err instanceof ObservationConflictError)return c.json({ok:false,error:err.message},409);throw err;}
  });

  authenticated.get('/api/home/routines', (c) => c.json({ items:service.homeIntelligence.routines?.list()??[] }));
  authenticated.post('/api/home/routines/adopt',deps.strictRateLimitMiddleware,async(c)=>{
    const parsed=RoutineAdoptRequestSchema.safeParse(await c.req.json().catch(()=>null));
    if(!parsed.success)return c.json({ok:false,error:'Invalid routine agreement'},400);
    if(!service.homeIntelligence.routines)return c.json({ok:false,error:'Routines unavailable'},503);
    try{return c.json(service.homeIntelligence.routines.adopt(parsed.data));}
    catch(err){if(err instanceof ObservationConflictError)return c.json({ok:false,error:err.message},409);throw err;}
  });
  authenticated.post('/api/home/routines/:id/command',deps.strictRateLimitMiddleware,async(c)=>{
    const parsed=RoutineCommandRequestSchema.safeParse(await c.req.json().catch(()=>null));
    if(!parsed.success)return c.json({ok:false,error:'Invalid routine command'},400);
    if(!service.homeIntelligence.routines)return c.json({ok:false,error:'Routines unavailable'},503);
    try{return c.json(await service.homeIntelligence.routines.command(c.req.param('id'),parsed.data));}
    catch(err){if(err instanceof ObservationConflictError)return c.json({ok:false,error:err.message},409);throw err;}
  });

  authenticated.post('/api/home/observation/command', deps.strictRateLimitMiddleware, async (c) => {
    const parsed = ObservationCommandRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid observation command' }, 400);
    try { return c.json(service.homeIntelligence.observationCommand(parsed.data)); }
    catch (err) { if (err instanceof ObservationConflictError) return c.json({ ok: false, error: err.message }, 409); throw err; }
  });

  authenticated.post('/api/home/observation/prepare', deps.strictRateLimitMiddleware, async (c) => {
    const parsed = ObservationPrepareRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ok:false,error:'Invalid draft request'},400);
    try { return c.json(service.homeIntelligence.prepareObservation(parsed.data)); }
    catch (err) { if (err instanceof ObservationConflictError) return c.json({ok:false,error:err.message},409); throw err; }
  });

  authenticated.post('/api/home/observation/trial', deps.strictRateLimitMiddleware, async (c) => {
    const parsed = ObservationTrialRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid observation trial' }, 400);
    try { return c.json(service.homeIntelligence.trial(parsed.data)); }
    catch (err) {
      if (err instanceof ObservationConflictError || err instanceof HomeOpportunityActionError) return c.json({ ok: false, error: err.message }, 409);
      throw err;
    }
  });

  authenticated.post('/api/home/observation/discussion', deps.strictRateLimitMiddleware, async (c) => {
    const parsed = ObservationTrialRequestSchema.pick({ topicId: true, expectedRevision: true, idempotencyKey: true }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid discussion request' }, 400);
    try { return c.json(service.homeIntelligence.discussObservation(parsed.data)); }
    catch (err) { if (err instanceof ObservationConflictError) return c.json({ ok: false, error: err.message }, 409); throw err; }
  });

  authenticated.get('/api/home/advisor/metrics', (c) => {
    const rawSince = c.req.query('since');
    const since = rawSince === undefined ? undefined : Number(rawSince);
    if (since !== undefined && (!Number.isSafeInteger(since) || since < 0)) {
      return c.json({ ok: false, error: 'since must be a non-negative integer timestamp' }, 400);
    }
    return c.json(HomeAdviceMetricsSchema.parse(service.homeIntelligence.getMetrics(since)));
  });

  authenticated.get('/api/home/advisor/history', (c) => c.json(HomeOpportunityHistoryResponseSchema.parse({
    items: service.homeIntelligence.getHistory(),
  })));

  authenticated.post('/api/home/advisor/refresh', deps.strictRateLimitMiddleware, async (c) => {
    const parsed = HomeAdvisorRefreshRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid refresh request' }, 400);
    const generationId = service.homeIntelligence.requestRefresh(
      'manual_refresh', parsed.data.idempotencyKey, parsed.data.locale,
    );
    return c.json({ ok: true, generationId }, 202);
  });

  authenticated.post('/api/home/opportunities/:id/action', deps.strictRateLimitMiddleware, async (c) => {
    const parsed = HomeOpportunityActionRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid opportunity action' }, 400);
    try {
      const opportunityId = c.req.param('id');
      const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
      const advisorBefore = (() => {
        try { return service.homeIntelligence.getAdvisor(); } catch { return undefined; }
      })();
      const matchedOpp = advisorBefore?.state === 'ready'
        ? [advisorBefore.primary, ...advisorBefore.alternatives].find((item) => item.id === opportunityId)
        : undefined;
      const result = service.homeIntelligence.act(opportunityId, parsed.data);
      const receipt = recordAttentionConsumption(ownerId, {
        itemKey: `opportunity:${opportunityId}`,
        surface: 'workbench',
        action: 'consumed',
      });
      service.emit?.('proactive.attention.synced', receipt);
      if (matchedOpp && (result.outcome === 'task' || result.outcome === 'chat_draft')) {
        recordProactiveApprovalForAutonomy({
          ownerId,
          kind: matchedOpp.kind,
          projectId: matchedOpp.projectId,
          title: matchedOpp.title,
          risk: matchedOpp.risk,
        });
      }
      return c.json(result);
    } catch (error) {
      if (error instanceof HomeOpportunityNotFoundError) return c.json({ ok: false, error: error.message }, 404);
      if (error instanceof ObservationConflictError || error instanceof HomeOpportunityActionError || (error instanceof Error && error.message.includes('stale'))) {
        return c.json({ ok: false, error: error.message }, 409);
      }
      throw error;
    }
  });

  authenticated.post('/api/home/opportunities/:id/feedback', deps.strictRateLimitMiddleware, async (c) => {
    const parsed = HomeOpportunityFeedbackRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid opportunity feedback' }, 400);
    try {
      const opportunityId = c.req.param('id');
      const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
      const advisorBefore = (() => {
        try { return service.homeIntelligence.getAdvisor(); } catch { return undefined; }
      })();
      const matchedOpp = advisorBefore?.state === 'ready'
        ? [advisorBefore.primary, ...advisorBefore.alternatives].find((item) => item.id === opportunityId)
        : undefined;
      service.homeIntelligence.feedback(opportunityId, parsed.data);
      const syncAction = parsed.data.kind === 'snoozed'
        ? 'snoozed'
        : parsed.data.kind === 'already_done'
          ? 'done'
          : 'muted';
      const receipt = recordAttentionConsumption(ownerId, {
        itemKey: `opportunity:${opportunityId}`,
        surface: 'workbench',
        action: syncAction,
        ...(parsed.data.snoozedUntil ? { untilMs: parsed.data.snoozedUntil } : {}),
      });
      service.emit?.('proactive.attention.synced', receipt);
      if (matchedOpp && (parsed.data.kind === 'irrelevant' || parsed.data.kind === 'less_like_this')) {
        recordProactiveRejectionForAutonomy({
          ownerId,
          kind: matchedOpp.kind,
          projectId: matchedOpp.projectId,
          title: matchedOpp.title,
        });
      }
      return c.json({ ok: true });
    } catch (error) {
      if (error instanceof HomeOpportunityNotFoundError) return c.json({ ok: false, error: error.message }, 404);
      if (error instanceof Error && (error.message.includes('stale') || error.message.includes('snoozedUntil'))) {
        return c.json({ ok: false, error: error.message }, 409);
      }
      throw error;
    }
  });

  authenticated.post('/api/home/opportunities/:id/feedback/undo', deps.strictRateLimitMiddleware, async (c) => {
    const parsed = HomeOpportunityFeedbackUndoRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid feedback undo request' }, 400);
    const opportunityId = c.req.param('id');
    const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
    try {
      service.homeIntelligence.undoFeedback(opportunityId, parsed.data.idempotencyKey);
      const cleared = clearAttentionConsumption(ownerId, `opportunity:${opportunityId}`);
      if (cleared) {
        service.emit?.('proactive.attention.synced', {
          itemKey: `opportunity:${opportunityId}`,
          surface: 'workbench',
          action: 'restored',
        });
      }
      return c.json({ ok: true });
    } catch (error) {
      if (error instanceof Error) return c.json({ ok: false, error: error.message }, 409);
      throw error;
    }
  });

  authenticated.post('/api/home/decisions/respond', deps.strictRateLimitMiddleware, async (c) => {
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const decision = body.decision === 'approve' ? 'approve' : body.decision === 'deny' ? 'deny' : undefined;
    if (!decision) return c.json({ ok: false, error: 'Decision must be approve or deny' }, 400);
    if (body.kind === 'connector_approval' && typeof body.approvalId === 'string') {
      const approval = decideConnectorApproval(body.approvalId, decision === 'approve' ? 'approved' : 'denied');
      if (!approval) return c.json({ ok: false, error: 'Approval not found' }, 404);
      if (approval.status !== (decision === 'approve' ? 'approved' : 'denied')) {
        return c.json({ ok: false, error: `Approval is ${approval.status}` }, 409);
      }
      const resumed = await resumeApprovedConnectorAction(approval, service.connectionRecovery);
      return c.json({ ok: true, status: approval.status, resumed });
    }
    return c.json({ ok: false, error: 'Unsupported decision kind' }, 400);
  });

  authenticated.post('/api/home/attention/acknowledge', deps.strictRateLimitMiddleware, async (c) => {
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    if (body.kind === 'one_shot_follow_up') {
      const ownerId = getAssistantOwnerId(c);
      if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
      const outreachId = typeof body.outreachId === 'string' && body.outreachId.trim()
        ? body.outreachId.trim()
        : typeof body.runId === 'string' ? body.runId.trim() : '';
      if (!outreachId) return c.json({ ok: false, error: 'outreachId is required' }, 400);
      const acknowledged = acknowledgeWorkbenchFollowUp(ownerId, outreachId);
      if (!acknowledged) return c.json({ ok: false, error: 'Published workbench follow-up reminder not found' }, 404);
      service.emit?.('proactivity.follow_up.updated', {
        followUpId: acknowledged.followUpId,
        taskId: acknowledged.taskId,
        outreachId,
        destination: 'workbench',
      });
      service.emit?.('task.changed', { taskId: acknowledged.taskId });
      return c.json({ ok: true, status: 'acknowledged', followUpId: acknowledged.followUpId, taskId: acknowledged.taskId });
    }
    const kind = body.kind === 'automation_run' ? body.kind : undefined;
    const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
    if (!kind || !runId) return c.json({ ok: false, error: 'kind and runId are required' }, 400);
    acknowledgeHomeAttention(kind, runId);
    return c.json({ ok: true, status: 'acknowledged' });
  });

  authenticated.post('/api/home/attention/retry', deps.strictRateLimitMiddleware, async (c) => {
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const kind = body.kind === 'automation_run' ? body.kind : undefined;
    const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
    if (!kind || !runId) return c.json({ ok: false, error: 'kind and runId are required' }, 400);

    if (kind === 'automation_run') {
      try {
        const run = await service.automationServiceInstance.rerunFromRun(runId);
        acknowledgeHomeAttention(kind, runId);
        return c.json({ ok: true, runId: run.id }, 202);
      } catch (error) {
        return c.json({ ok: false, error: error instanceof Error ? error.message : 'Failed to retry automation' }, 400);
      }
    }

  });
}
