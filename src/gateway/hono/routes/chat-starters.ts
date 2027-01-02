import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Context, Hono } from 'hono';
import { z } from 'zod';

import { listAgentEntries } from '../../../agent/agent-scope.js';
import { detectAllExternalAgentRuntimesFast } from '../../../agent/external/registry.js';
import { isUserAutomation } from '../../../automations/domain/defaults.js';
import { listAutomations } from '../../../automations/storage/index.js';
import {
  buildChannelCatalogForConfig,
  buildChannelCatalogFromSnapshot,
  getChannelSetupStatus,
} from '../../../channels/catalog/channel-catalog-service.js';
import { normalizeConfiguredMcpServers } from '../../../config/mcp-config-normalize.js';
import type { Config } from '../../../config/schema.js';
import { listConnectorInstances } from '../../../connectors/instances.js';
import { getMemoryFileStore, parseMemoryDocument } from '../../../memory-store/index.js';
import {
  listAutonomyPromotions,
  listProactiveInboxItems,
  listPulseDigests,
  recordProactiveRejectionForAutonomy,
} from '../../../proactive-hub/index.js';
import { inspectSelfConfig } from '../../../self-config/inspect.js';
import { DurableState } from '../../../storage/sqlite/durable-state.js';
import { listConnectorConnections } from '../../../storage/sqlite/index.js';
import { ProjectOperatingViewService } from '../../../tasks/project-operating-view-service.js';
import { TaskReadModelProjector } from '../../../tasks/task-read-model-projector.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { getUserProfileSnapshot } from '../../../user-model/profile.js';
import {
  buildMobileChatStarters,
  type StarterTaskSnapshot,
  type WelcomeReadinessSnapshot,
} from '../../chat-starters.js';
import {
  getPersistedPersonalizedChatStarters,
  loadChatStarterCatalog,
  synthesizePersonalizedChatStarters,
} from '../../chat-starters/index.js';
import { getAssistantOwnerId } from '../../security/gateway-principal.js';
import { isCloudCellMode } from '../../security/cloud-edge-assertion.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const Feedback = z.object({
  cardId: z.string().trim().min(1).max(240),
  action: z.enum(['discussed', 'already_done', 'snoozed', 'less_like_this']),
  expectedRevision: z.number().int().positive().optional(),
}).strict();

const starterFeedback = new DurableState<Array<{ id: string; until: number }>>('chat.starter-feedback');
const starterRotationByOwner = new Map<string, number>();

/** Register chat welcome-readiness and new-chat starter endpoints. */
export function registerChatStarterRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;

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
        return listAutomations().some(isUserAutomation);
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

    const activeProjectsResult = (() => {
      try {
        return service.projects.list({ status: 'active', limit: 1, sortBy: 'updatedAt', sortOrder: 'desc' });
      } catch {
        return null;
      }
    })();
    const hasProjects = (activeProjectsResult?.total ?? 0) > 0;
    const firstActiveProject = activeProjectsResult?.items?.[0];
    const recentProject = firstActiveProject?.id && firstActiveProject?.name
      ? { id: firstActiveProject.id, name: firstActiveProject.name }
      : undefined;

    const hasUserProfile = (() => {
      try {
        const profilePath = join(getMemoryFileStore().getMemoryDir(), 'PROFILE.md');
        if (existsSync(profilePath)) {
          const parsed = parseMemoryDocument('PROFILE.md', readFileSync(profilePath, 'utf8'));
          if ((parsed.narrativeSummary && parsed.narrativeSummary.trim().length > 0) || parsed.entries.length > 0) {
            return true;
          }
        }
      } catch {
        // Fall through to structured user profile check.
      }
      try {
        const snapshot = getUserProfileSnapshot();
        return Boolean(snapshot.callName?.trim() || snapshot.role?.trim());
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
      hasCustomSkills,
      hasAutomations,
      hasNotes: (notesResult?.total ?? 0) > 0,
      hasLocalApps,
      hasProjects,
      hasUserProfile,
      ...(recentProject ? { recentProject } : {}),
      agentCount,
      hasExternalAgents,
      detectedExternalRuntimes,
    };
  }

  authenticated.get('/api/chat/welcome-readiness', async (c) => {
    const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
    return c.json({
      ok: true,
      payload: await collectWelcomeReadiness(ownerId),
    });
  });

  authenticated.post('/api/chat/starters/feedback', deps.strictRateLimitMiddleware, async c => {
    const ownerId = getAssistantOwnerId(c);
    if (!ownerId) return c.json({ ok: false, error: 'Owner access is required' }, 403);
    const parsed = Feedback.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: 'Invalid starter feedback' }, 400);
    const { cardId, action, expectedRevision } = parsed.data;
    const now = Date.now();
    try {
      if (cardId.startsWith('proactive:') && (action === 'already_done' || action === 'less_like_this')) {
        const idempotencyKey = `starter:${action}:${cardId}`;
        const item = await service.proactiveHubInstance.resolveItem(
          cardId.slice('proactive:'.length),
          action === 'already_done' ? { action, idempotencyKey } : { action: 'mute_rule', mode: 'digest_only', idempotencyKey },
          ownerId,
        );
        if (action === 'less_like_this') {
          recordProactiveRejectionForAutonomy({
            ownerId, kind: item.category, projectId: item.provenance.matchedProjectId, title: item.title,
          });
        }
      } else {
        // Hide only this suggestion. Discussing or snoozing it must not pause a recurring watch.
        const until = action === 'snoozed' ? now + 4 * 3_600_000
          : action === 'discussed' ? now + 86_400_000
          : Number.MAX_SAFE_INTEGER;
        starterFeedback.update(ownerId, previous => ({
          value: [{ id: cardId, until }, ...(previous ?? []).filter(entry => entry.id !== cardId && entry.until > now)].slice(0, 200),
          result: undefined,
        }));
      }
      service.emit?.('proactive.attention.synced', { itemKey: cardId, action });
      return c.json({ ok: true });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : 'Starter feedback failed' }, 409);
    }
  });

  function collectConnectedCapabilities(config: Config, ownerId: string): Set<string> {
    const connected = new Set<string>();
    const register = (raw: string | undefined) => {
      const lower = raw?.trim().toLocaleLowerCase() ?? '';
      if (!lower) return;
      if (lower.includes('github')) connected.add('github');
      if (lower.includes('calendar') || lower.includes('gcal')) connected.add('calendar');
      if (lower.includes('mail') || lower.includes('gmail') || lower.includes('outlook')) connected.add('mail');
      if (lower.includes('dingtalk') || lower.includes('feishu') || lower.includes('slack') || lower.includes('linear')) {
        connected.add('communication');
      }
    };
    try {
      for (const key of Object.keys(normalizeConfiguredMcpServers(config.mcp?.servers))) register(key);
    } catch { /* ignore */ }
    try {
      for (const instance of listConnectorInstances(config)) {
        if (instance.enabled === false) continue;
        register(instance.connectorId);
        register((instance as { instanceId?: string }).instanceId);
        register((instance as { displayName?: string }).displayName);
      }
    } catch { /* ignore */ }
    try {
      for (const conn of listConnectorConnections({ principalId: ownerId })) {
        if (conn.status !== 'active') continue;
        register(conn.connectorId);
        register(conn.provider);
      }
    } catch { /* ignore */ }
    return connected;
  }

  async function handleChatStartersRequest(
    c: Context,
    options: { forceRefresh: boolean },
  ) {
    const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
    const rawLocale = c.req.query('locale');
    const locale: 'zh' | 'en' = rawLocale?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
    const rawProjectId = c.req.query('projectId')?.trim() || undefined;
    const rawTaskId = c.req.query('taskId')?.trim() || undefined;
    const rawLimit = Number(c.req.query('limit'));
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 5 ? rawLimit : 5;
    const now = Date.now();

    const profileSnapshot = (() => {
      try {
        return getUserProfileSnapshot();
      } catch {
        return {};
      }
    })();
    const greeting = {
      ...(profileSnapshot.callName ? { callName: profileSnapshot.callName } : {}),
      ...(profileSnapshot.timezone ? { timezone: profileSnapshot.timezone } : {}),
    };

    const projectNameLookup = (projectId: string): string | undefined => {
      try {
        return service.projects?.getWithDetails?.(projectId)?.name ?? service.projects?.get?.(projectId)?.name;
      } catch {
        return undefined;
      }
    };

    const taskSnapshot = ((): StarterTaskSnapshot | undefined => {
      if (!rawTaskId) return undefined;
      try {
        const task = new TaskRepository().get(rawTaskId);
        if (!task) return undefined;
        const model = new TaskReadModelProjector().project(task);
        const runs = new TaskRunRepository();
        const latest = runs.getLatestRoot(task.id);
        const receipt = latest?.contractVersion === task.latestContractVersion
          ? runs.getReceipt(latest.id)
          : undefined;
        const recentFailure = receipt && (receipt.status === 'failed' || receipt.verification.status === 'failed')
          ? receipt.failure?.recoveryAction || receipt.summary
          : receipt?.failure?.recoveryAction;
        return {
          taskId: task.id,
          title: task.title,
          status: model.status,
          ...(model.attention[0]?.summary ? { attentionSummary: model.attention[0].summary } : {}),
          ...(recentFailure ? { recentFailure } : {}),
          ...(receipt?.nextAction ? { nextAction: receipt.nextAction } : {}),
          updatedAt: task.updatedAt,
          ...(task.projectId ? { projectId: task.projectId } : {}),
          ...(task.projectId && projectNameLookup(task.projectId) ? { projectName: projectNameLookup(task.projectId) } : {}),
        };
      } catch {
        return undefined;
      }
    })();

    const projectOperatingView = (() => {
      if (rawTaskId || !rawProjectId || !service.projects) return undefined;
      try {
        return new ProjectOperatingViewService(service.projects).get(rawProjectId);
      } catch {
        return undefined;
      }
    })();

    const proactiveItems = (() => {
      try {
        return listProactiveInboxItems(ownerId, {
          includeActed: false,
          limit: 12,
          ...(rawTaskId ? { taskId: rawTaskId } : rawProjectId ? { projectId: rawProjectId } : {}),
        });
      } catch {
        return [];
      }
    })();

    const pulseDigests = (() => {
      if (rawTaskId || rawProjectId) return [];
      try {
        return listPulseDigests(ownerId);
      } catch {
        return [];
      }
    })();

    const pendingPromotions = (() => {
      if (rawTaskId || rawProjectId) return [];
      try {
        return listAutonomyPromotions(ownerId, { status: 'pending' });
      } catch {
        return [];
      }
    })();

    const cloudCell = isCloudCellMode();
    const consumedKeys = new Set(starterFeedback.get(ownerId)?.filter(entry => entry.until > now).map(entry => entry.id));
    const preliminary = buildMobileChatStarters({
      consumedKeys,
      locale,
      now,
      limit,
      cloudCell,
      taskId: rawTaskId,
      taskSnapshot,
      projectId: rawTaskId ? undefined : rawProjectId,
      projectName: !rawTaskId && rawProjectId ? projectNameLookup(rawProjectId) : undefined,
      projectOperatingView,
      greeting,
      proactiveItems,
      pulseDigests,
      pendingPromotions,
      projectNameLookup,
    });

    if (rawTaskId || rawProjectId || (!options.forceRefresh && preliminary.cards.length > 0)) {
      return c.json({ ok: true, payload: preliminary });
    }

    const config = service.currentConfig as Config;
    const [readiness, loadedCatalog] = await Promise.all([
      collectWelcomeReadiness(ownerId).catch(() => undefined),
      loadChatStarterCatalog({
        config,
        locale,
        forceRefresh: options.forceRefresh,
        now,
      }),
    ]);

    const connectedCapabilities = collectConnectedCapabilities(config, ownerId);
    if (readiness?.hasWebSearch) connectedCapabilities.add('web_search');
    if (readiness?.hasBrowser) connectedCapabilities.add('browser');
    if (readiness?.hasNotes) connectedCapabilities.add('notes');
    if (readiness?.hasProjects) connectedCapabilities.add('projects');
    if (readiness?.hasChannels) connectedCapabilities.add('channels');

    let personalizedRecord = options.forceRefresh
      ? undefined
      : getPersistedPersonalizedChatStarters(ownerId, now);
    if (!personalizedRecord) {
      const projectsList = (() => {
        try {
          const raw = service.projects?.list?.({ status: 'active' });
          return Array.isArray(raw) ? raw : (raw?.items ?? []);
        } catch {
          return [];
        }
      })();
      personalizedRecord = synthesizePersonalizedChatStarters({
        ownerId,
        mode: 'heuristic',
        now,
        projects: projectsList,
        role: profileSnapshot.role,
      });
    }

    const rawOffset = c.req.query('offset');
    let exploreOffset = 0;
    if (rawOffset !== undefined) {
      const parsedOffset = Number(rawOffset);
      if (Number.isInteger(parsedOffset) && parsedOffset >= 0 && parsedOffset <= 50) {
        exploreOffset = parsedOffset;
      }
    } else if (options.forceRefresh) {
      exploreOffset = (starterRotationByOwner.get(ownerId) ?? 0) + 1;
      starterRotationByOwner.set(ownerId, exploreOffset);
    } else {
      exploreOffset = starterRotationByOwner.get(ownerId) ?? 0;
    }

    const payload = buildMobileChatStarters({
      consumedKeys,
      locale,
      now,
      limit,
      cloudCell,
      greeting,
      proactiveItems,
      pulseDigests,
      pendingPromotions,
      readiness,
      projectNameLookup,
      catalogSource: loadedCatalog.catalogSource,
      storeCatalog: loadedCatalog.entries,
      personalizedStarters: personalizedRecord.items,
      connectedCapabilities,
      userRole: profileSnapshot.role,
      exploreOffset,
    });
    return c.json({ ok: true, payload });
  }

  authenticated.get('/api/chat/starters', (c) => handleChatStartersRequest(c, { forceRefresh: false }));

  authenticated.post('/api/chat/starters/refresh', deps.strictRateLimitMiddleware, (c) =>
    handleChatStartersRequest(c, { forceRefresh: true }));
}
