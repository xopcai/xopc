import type { Hono } from 'hono';

import { listAgentEntries } from '../../../agent/agent-scope.js';
import { detectAllExternalAgentRuntimesFast } from '../../../agent/external/registry.js';
import { listAutomations } from '../../../automations/storage/index.js';
import {
  buildChannelCatalogForConfig,
  buildChannelCatalogFromSnapshot,
  getChannelSetupStatus,
} from '../../../channels/catalog/channel-catalog-service.js';
import { normalizeConfiguredMcpServers } from '../../../config/mcp-config-normalize.js';
import type { Config } from '../../../config/schema.js';
import { listConnectorInstances } from '../../../connectors/instances.js';
import {
  getLatestDailyBriefing,
  listActiveConsumedAttentionKeys,
  listAutonomyPromotions,
  listProactiveInboxItems,
  listPulseDigests,
} from '../../../proactive-hub/index.js';
import { listMatters } from '../../../proactive-hub/matters.js';
import { inspectSelfConfig } from '../../../self-config/inspect.js';
import { listConnectorConnections } from '../../../storage/sqlite/index.js';
import { ProjectOperatingViewService } from '../../../tasks/project-operating-view-service.js';
import { getUserProfileSnapshot } from '../../../user-model/profile.js';
import { buildMobileChatStarters, type WelcomeReadinessSnapshot } from '../../chat-starters.js';
import { getAssistantOwnerId } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';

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

  authenticated.get('/api/chat/welcome-readiness', async (c) => {
    const ownerId = getAssistantOwnerId(c) ?? 'local-owner';
    return c.json({
      ok: true,
      payload: await collectWelcomeReadiness(ownerId),
    });
  });

  authenticated.get('/api/chat/starters', async (c) => {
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
      proactiveItems,
      pulseDigests,
      latestBriefing,
      pendingPromotions,
      consumedKeys,
      matters,
      projectNameLookup,
    });

    if (rawProjectId || preliminary.cards.length > 0) {
      return c.json({ ok: true, payload: preliminary });
    }

    const readiness = await collectWelcomeReadiness(ownerId).catch(() => undefined);
    const payload = buildMobileChatStarters({
      locale,
      now,
      limit,
      greeting,
      proactiveItems,
      pulseDigests,
      latestBriefing,
      pendingPromotions,
      consumedKeys,
      matters,
      readiness,
      projectNameLookup,
    });
    return c.json({ ok: true, payload });
  });
}
