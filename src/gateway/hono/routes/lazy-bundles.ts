import { MCP_BRIDGE_PATH } from '../../../mcp/connection-grants.js';
import {
  MCP_OAUTH_AS_METADATA_PATH,
  MCP_OAUTH_BASE_PATH,
  MCP_RESOURCE_METADATA_PATH,
  MCP_ROOT_RESOURCE_METADATA_PATH,
  REMOTE_MCP_PATH,
} from '../../../mcp/remote-config.js';

import {
  anyOf,
  anyOfMatchers,
  appBundle,
  authBundle,
  exact,
  exactPaths,
  exclude,
  excludePaths,
  prefix,
  prefixPaths,
  prefixSubpaths,
  regex,
  resourcePrefixSubpaths,
  resourceSubpaths,
  routeTemplates,
  subpaths,
  templates,
  type AppLazyRouteBundle,
  type AuthenticatedLazyRouteBundle,
  type PathMatcher,
} from './lazy-bundles/matchers.js';

export {
  anyOfMatchers,
  exactPaths,
  excludePaths,
  prefixPaths,
  resourcePrefixSubpaths,
  resourceSubpaths,
  routeTemplates,
  type AppLazyRouteBundle,
  type AuthenticatedLazyRouteBundle,
  type PathMatcher,
};

const HEX_64 = 'a'.repeat(64);

// Matchers are evaluated in registry order: place narrower sub-route bundles before broader prefix bundles.
export const AUTHENTICATED_LAZY_ROUTE_BUNDLES: readonly AuthenticatedLazyRouteBundle[] = [
  // ── Host Power & Signals ────────────────────────────────────────────────────
  authBundle(
    'desktop-power',
    anyOf(
      exact('/api/desktop/power-state', '/api/desktop/power-commands/next'),
      subpaths('/api/desktop/power-commands', ['result']),
    ),
    () => import('./desktop-power.js').then((m) => m.registerDesktopPowerRoutes),
    { blockedInCloudCell: 'Desktop power management' },
  ),
  authBundle(
    'signal-hooks',
    templates(
      '/api/signal-hooks',
      '/api/signal-hooks/:hookId',
      '/api/signal-hooks/:hookId/rotate-secret',
      '/api/signal-hooks/:hookId/test',
    ),
    () => import('./signal-hooks.js').then((m) => m.registerSignalHookRoutes),
  ),

  // ── Tasks, Artifacts & User Profile ─────────────────────────────────────────
  authBundle(
    'task-retry',
    subpaths('/api/tasks', ['retry']),
    () => import('./task-retry.js').then((m) => m.registerTaskRetryRoutes),
  ),
  authBundle(
    'task-external-actions',
    templates('/api/tasks/:taskId/external-actions', '/api/tasks/:taskId/external-actions/:actionId/decision'),
    () => import('./task-external-actions.js').then((m) => m.registerTaskExternalActionRoutes),
  ),
  authBundle(
    'task-orchestration-live',
    templates(
      '/api/tasks/:taskId/live-activity',
      '/api/tasks/:taskId/worker-history',
      '/api/tasks/:taskId/worktree/merge',
      '/api/sessions/:conversationId/handoff-back-to-assistant',
    ),
    () => import('./task-orchestration-live.js').then((m) => m.registerTaskOrchestrationLiveRoutes),
  ),
  authBundle(
    'space',
    templates(
      '/api/spaces/items',
      '/api/spaces/items/:itemId',
      '/api/spaces/items/:itemId/restore',
      '/api/spaces/items/:itemId/purge',
      '/api/spaces/items/:itemId/versions',
      '/api/spaces/items/:itemId/versions/:versionId/content',
      '/api/spaces/artifacts/:artifactId',
      '/api/spaces/deliveries/:deliveryId',
    ),
    () => import('./space.js').then((m) => m.registerSpaceRoutes),
  ),
  authBundle(
    'user-avatar',
    exact('/api/user-context/avatar'),
    () => import('./user-avatar.js').then((m) => m.registerUserAvatarRoutes),
  ),
  authBundle(
    'self-config',
    anyOf(exact('/api/self-config/inspect', '/api/self-config/changes'), subpaths('/api/self-config/changes', ['rollback'])),
    () => import('./self-config.js').then((m) => m.registerSelfConfigRoutes),
  ),
  authBundle(
    'location-sharing',
    templates(
      '/api/user-context/environment/location-shares',
      '/api/user-context/environment/location-shares/:id',
      '/api/user-context/environment/location-shares/:id/samples',
    ),
    () => import('./location-sharing.js').then((m) => m.registerLocationSharingRoutes),
  ),
  authBundle(
    'endpoint-environment',
    templates('/api/user-context/environment', '/api/user-context/environment/endpoints/:endpointId'),
    () => import('./endpoint-environment.js').then((m) => m.registerEndpointEnvironmentRoutes),
  ),

  // ── Session Sub-Routes, Rich UI & Assistant ─────────────────────────────────
  authBundle(
    'session-unread',
    templates('/api/sessions/unread-summary', '/api/sessions/read-all', '/api/sessions/:key/read', '/api/sessions/:key/unread'),
    () => import('./session-unread.js').then((m) => m.registerSessionUnreadRoutes),
  ),
  authBundle(
    'ui-surfaces',
    templates('/api/ui-surfaces/:surfaceId', '/api/ui-surfaces/:surfaceId/actions', '/api/conversations/:conversationId/ui-surfaces'),
    () => import('./ui-surfaces.js').then((m) => m.registerUiSurfaceRoutes),
  ),
  authBundle(
    'mcp-apps',
    templates('/api/mcp-apps/:surfaceId/resource', '/api/mcp-apps/:surfaceId/tools/call', '/api/mcp-apps/:surfaceId/context'),
    () => import('./mcp-apps.js').then((m) => m.registerMcpAppRoutes),
  ),
  authBundle(
    'session-input-control',
    subpaths('/api/sessions', ['input-control']),
    () => import('./session-input-control.js').then((m) => m.registerSessionInputControlRoutes),
  ),
  authBundle(
    'session-authorization',
    anyOf(
      subpaths('/api/sessions', ['interaction-policy', 'approvals']),
      templates('/api/sessions/:conversationId/approvals/:grantId'),
      exact('/api/settings/trust-policy'),
    ),
    () => import('./session-authorization.js').then((m) => m.registerSessionAuthorizationRoutes),
  ),
  authBundle(
    'session-handoff',
    subpaths('/api/sessions', ['handoff']),
    () => import('./session-handoff.js').then((m) => m.registerSessionHandoffRoutes),
  ),
  authBundle(
    'secret-requests',
    anyOf(subpaths('/api/sessions', ['secret-requests']), subpaths('/api/secret-requests', ['responses'])),
    () => import('./secret-requests.js').then((m) => m.registerSecretRequestRoutes),
  ),
  authBundle(
    'chat-schedules',
    anyOf(exact('/api/chat-schedules'), prefixSubpaths('/api/sessions', ['schedules'])),
    () => import('./chat-schedules.js').then((m) => m.registerChatScheduleRoutes),
  ),
  authBundle(
    'next-turn-suggestions',
    subpaths('/api/sessions', ['next-turn-suggestion']),
    () => import('./next-turn-suggestions.js').then((m) => m.registerNextTurnSuggestionRoutes),
  ),
  authBundle(
    'async-handles',
    anyOf(
      subpaths('/api/sessions', ['async-handles']),
      templates('/api/sessions/:conversationId/async-handles/:handleId/cancel', '/api/sessions/:conversationId/async-handles/:handleId/dismiss'),
    ),
    () => import('./async-handles.js').then((m) => m.registerAsyncHandlesRoutes),
  ),
  authBundle(
    'assistant',
    prefix('/api/assistant'),
    () => import('./assistant.js').then((m) => m.registerAssistantRoutes),
  ),
  authBundle(
    'proactivity',
    prefix('/api/proactivity'),
    async () => {
      const [{ registerProactivityRoutes }, { getAssistantOwnerId }] = await Promise.all([
        import('../../../proactive-hub/proactivity/routes.js'),
        import('../../security/gateway-principal.js'),
      ]);
      return (authenticated, deps) => registerProactivityRoutes(authenticated, deps, getAssistantOwnerId);
    },
  ),
  authBundle(
    'proactive',
    templates('/api/proactive/inbox', '/api/proactive/inbox/:itemId/act', '/api/proactive/feedback'),
    () => import('./proactive.js').then((m) => m.registerProactiveRoutes),
  ),

  // ── Plugins & Local Apps ────────────────────────────────────────────────────
  authBundle(
    'agent-plugins',
    anyOf(exact('/api/extensions/inspect', '/api/extensions/install'), prefix('/api/extensions/agent-plugins')),
    () => import('./agent-plugins.js').then((m) => m.registerAgentPluginRoutes),
  ),
  authBundle(
    'local-app-development',
    subpaths('/api/local-apps', ['development-conversation']),
    () => import('./local-app-development.js').then((m) => m.registerLocalAppDevelopmentRoutes),
  ),
  authBundle(
    'local-app-store',
    templates(
      '/api/local-apps/store',
      '/api/local-apps/store/:name',
      '/api/local-apps/:appId/upgrade',
      '/api/local-apps/:appId/store',
    ),
    () => import('./local-app-store.js').then((m) => m.registerLocalAppStoreRoutes),
  ),
  authBundle(
    'local-app-spaces',
    templates(
      '/api/spaces/layout',
      '/api/local-apps/promote',
      '/api/local-apps/capture',
      '/api/local-apps/blueprint/import',
      '/api/local-apps/blueprint/fetch-remote',
      '/api/local-apps/mobile-jobs',
      '/api/local-apps/mobile-create',
      '/api/local-apps/:appId/bundle/:releaseId',
      '/api/local-apps/:appId/records/sync',
      '/api/local-apps/:appId/records/seed',
      '/api/local-apps/:appId/records/:collection',
      '/api/local-apps/:appId/records/:collection/:recordId',
      '/api/local-apps/:appId/records/:collection/:recordId/review',
      '/api/local-apps/:appId/memory-slices',
      '/api/local-apps/:appId/blueprint/export',
      '/api/local-apps/:appId/share',
      '/api/local-apps/:appId/share/publish',
      '/api/local-apps/:appId/share/policy',
      '/api/local-apps/:appId/share/renew',
      '/api/local-apps/:appId/share/collaborators',
      '/api/local-apps/:appId/share/collaborators/:email',
      '/api/local-apps/:appId/share/sync',
      '/api/local-apps/:appId/mobile-refine',
      '/api/local-apps/:appId/blueprint/confirm',
      '/api/local-apps/:appId/mobile-publish',
      '/api/local-apps/:appId/mobile-job',
      '/api/local-apps/:appId/quick-settings',
      '/api/local-apps/:appId/rollback',
    ),
    () => import('./local-app-spaces.js').then((m) => m.registerLocalAppSpacesRoutes),
  ),
  authBundle(
    'local-app-capabilities',
    templates(
      '/api/local-app-capabilities/:appId',
      '/api/local-app-capabilities/:appId/:operationId/invocations',
      '/api/local-app-capabilities/:appId/runs/:runId/events',
    ),
    () => import('./local-app-capabilities.js').then((m) => m.registerLocalAppCapabilityRoutes),
  ),
  authBundle(
    'local-app-previews',
    templates(
      '/api/local-app-previews/:appId/sessions',
      '/api/local-app-previews/sessions/:leaseId',
      '/api/local-app-previews/sessions/:leaseId/requests',
    ),
    () => import('./local-app-previews.js').then((m) => m.registerLocalAppPreviewRoutes),
  ),

  // ── Inbound MCP, Endpoint Devices & Desktop Host ────────────────────────────
  authBundle(
    'mcp-bridge',
    exact(MCP_BRIDGE_PATH),
    () => import('./mcp-bridge.js').then((m) => m.registerMcpBridgeRoutes),
    { blockedInCloudCell: 'Local MCP stdio bridge' },
  ),
  authBundle(
    'mcp-server-admin',
    templates(
      '/api/mcp-server/overview',
      '/api/mcp-server/config',
      '/api/mcp-server/audit',
      '/api/mcp-server/grants/local',
      '/api/mcp-server/grants/local/:id',
      '/api/mcp-server/grants/remote',
      '/api/mcp-server/grants/remote/:id',
      '/api/mcp-server/oauth-clients/:id',
    ),
    () => import('./mcp-server-admin.js').then((m) => m.registerMcpServerAdminRoutes),
    { blockedInCloudCell: 'Inbound MCP server administration' },
  ),
  authBundle(
    'capability-operations',
    prefix('/api/capabilities/operations'),
    () => import('./capability-operations.js').then((m) => m.registerCapabilityOperationRoutes),
  ),
  authBundle(
    'desktop-host',
    anyOf(
      exact(
        '/api/desktop-host/compatibility',
        '/api/desktop-host/pairing-setups',
        '/api/desktop-host/status',
        '/api/desktop-host/observation',
        '/api/desktop-host/screen',
        '/api/desktop-host/execution',
        '/api/desktop-host/operations',
      ),
      templates('/api/desktop-host/operations/:operationId', '/api/desktop-host/operations/:operationId/review'),
      subpaths('/api/desktop-host/devices', ['observation', 'screen', 'execution']),
    ),
    () => import('./desktop-host.js').then((m) => m.registerDesktopHostRoutes),
    { blockedInCloudCell: 'Local desktop host bridge' },
  ),
  authBundle(
    'device-authorizations',
    templates('/api/endpoint-tools/target-authorizations', '/api/endpoint-tools/target-authorizations/:id'),
    () => import('./device-authorizations.js').then((m) => m.registerDeviceAuthorizationRoutes),
  ),
  authBundle(
    'device-settings',
    exclude(templates('/api/endpoint-tools/devices/:deviceId'), exactPaths('/api/endpoint-tools/devices/revoke')),
    () => import('./endpoint-tools.js').then((m) => m.registerDeviceSettingsRoutes),
  ),
  authBundle(
    'device-hosts',
    exact('/api/endpoint-tools/hosts/enrollment'),
    () => import('./device-hosts.js').then((m) => m.registerDeviceHostRoutes),
    { blockedInCloudCell: 'Local device host enrollment' },
  ),
  authBundle(
    'device-connections',
    exact(
      '/api/endpoint-tools/device-connections',
      '/api/endpoint-tools/device-connections/folders',
      '/api/endpoint-tools/device-connections/chat',
      '/api/endpoint-tools/device-connections/capabilities',
    ),
    () => import('./device-connections.js').then((m) => m.registerDeviceConnectionRoutes),
  ),
  authBundle(
    'device-targets',
    templates('/api/endpoint-tools/targets/:targetId'),
    () => import('./device-targets.js').then((m) => m.registerDeviceTargetRoutes),
  ),
  authBundle(
    'device-providers',
    templates(
      '/api/endpoint-tools/providers',
      '/api/endpoint-tools/providers/admission',
      '/api/endpoint-tools/provider-operations/:id',
      '/api/endpoint-tools/interactions/:id',
      '/api/endpoint-tools/artifact-transfers',
      '/api/endpoint-tools/artifact-transfers/:id',
      '/api/endpoint-tools/delegations',
      '/api/endpoint-tools/delegations/:id',
      '/api/endpoint-tools/invocations/:id/artifact',
    ),
    () => import('./device-providers.js').then((m) => m.registerDeviceProviderRoutes),
  ),
  authBundle(
    'endpoint-compatibility',
    exact('/api/endpoint-tools/compatibility'),
    () => import('./endpoint-compatibility.js').then((m) => m.registerEndpointCompatibilityRoutes),
  ),
  authBundle(
    'endpoint-artifact-grants',
    regex(
      /^\/api\/endpoint-tools\/artifacts\/[a-f0-9]{64}\/download-grant$/i,
      `/api/endpoint-tools/artifacts/${HEX_64}/download-grant`,
    ),
    () => import('./endpoint-artifacts.js').then((m) => m.registerAuthenticatedEndpointArtifactRoutes),
  ),

  // ── Imports, Runtimes, Media, Files, Channels & Browser ─────────────────────
  authBundle(
    'imports',
    prefix('/api/imports'),
    () => import('./imports.js').then((m) => m.registerImportRoutes),
    { blockedInCloudCell: 'Local CLI imports' },
  ),
  authBundle(
    'browser-session',
    exact('/api/browser-session'),
    () => import('./browser-session.js').then((m) => m.registerBrowserSessionRoutes),
  ),
  authBundle(
    'runtime-tools',
    prefix('/api/runtime-tools'),
    () => import('./runtime-tools.js').then((m) => m.registerRuntimeToolsRoutes),
    { blockedInCloudCell: 'Managed host runtime toolchains' },
  ),
  authBundle(
    'music-generation',
    anyOf(
      templates(
        '/api/music-generation/settings',
        '/api/music-generation/settings/credentials/:providerId',
        '/api/music-generation/sessions/:sessionId/jobs',
      ),
      regex(
        /^\/api\/music-generation\/sessions\/[^/]+\/jobs\/[0-9a-f]{64}\/audio$/,
        `/api/music-generation/sessions/session-1/jobs/${HEX_64}/audio`,
      ),
    ),
    () => import('./music-generation.js').then((m) => m.registerMusicGenerationRoutes),
  ),
  authBundle(
    'video-generation',
    templates(
      '/api/video-generation/settings',
      '/api/video-generation/sessions/:sessionId/jobs',
      '/api/video-generation/sessions/:sessionId/jobs/confirm-draft',
      '/api/video-generation/sessions/:sessionId/jobs/:jobId/video',
    ),
    () => import('./video-generation.js').then((m) => m.registerVideoGenerationRoutes),
  ),
  authBundle('media', prefix('/api/media'), () => import('./media.js').then((m) => m.registerMediaRoutes)),
  authBundle('files', prefix('/api/files'), () => import('./files.js').then((m) => m.registerFilesRoutes)),
  authBundle(
    'host-fs',
    prefix('/api/host/fs'),
    () => import('./host-fs.js').then((m) => m.registerHostFsRoutes),
    { blockedInCloudCell: 'Host filesystem browsing' },
  ),
  authBundle('channels', prefix('/api/channels'), () => import('./channels.js').then((m) => m.registerChannelRoutes)),
  authBundle(
    'browser-install',
    exact('/api/browser/playwright/install/stream', '/api/browser/playwright/install/cancel'),
    () => import('./browser-install.js').then((m) => m.registerBrowserInstallRoutes),
    { blockedInCloudCell: 'Local Playwright browser installation' },
  ),
  authBundle(
    'browser-setup',
    exact('/api/browser/setup'),
    () => import('./browser-setup.js').then((m) => m.registerBrowserSetupRoutes),
    { blockedInCloudCell: 'Local browser extension setup' },
  ),
  // `browser-install` and `browser-setup` above already matched their specialized paths.
  authBundle('browser', prefix('/api/browser'), () => import('./browser.js').then((m) => m.registerBrowserRoutes)),

  // ── Config, Diagnostics, Agents, Models & Workspace ─────────────────────────
  authBundle(
    'config',
    // Include /api/gateway and /api/tools config endpoints before extension-gateway catches /api/gateway.
    prefix(
      '/api/config',
      '/api/gateway/cors-origin-candidates',
      '/api/gateway/reveal-auth-secret',
      '/api/tools/web/reveal-search-api-key',
    ),
    () => import('./config.js').then((m) => m.registerConfigRoutes),
  ),
  authBundle(
    'doctor',
    prefix('/api/doctor', '/api/migrations'),
    async () => {
      const [{ registerDoctorRoutes }, { registerMigrationRoutes }] = await Promise.all([
        import('./doctor.js'),
        import('./migrations.js'),
      ]);
      return (authenticated, deps) => {
        registerDoctorRoutes(authenticated, deps);
        registerMigrationRoutes(authenticated, deps);
      };
    },
  ),
  authBundle('support', prefix('/api/support'), () => import('./support.js').then((m) => m.registerSupportRoutes)),
  authBundle(
    'image-generation',
    anyOf(prefix('/api/image-generation'), subpaths('/api/agents', ['image-generation', 'image-generation/setup'])),
    () => import('./image-generation-setup-routes.js').then((m) => m.registerImageGenerationSetupRoutes),
  ),
  authBundle(
    'agent-store',
    templates('/api/agents/store', '/api/agents/store/:name', '/api/agents/:agentId/upgrade', '/api/agents/:agentId/store'),
    () => import('./agent-store.js').then((m) => m.registerAgentStoreRoutes),
  ),
  authBundle('agents', prefix('/api/agents'), () => import('./agents.js').then((m) => m.registerAgentsRoutes)),
  authBundle(
    'global-defaults',
    prefix('/api/global-defaults'),
    () => import('./global-defaults.js').then((m) => m.registerGlobalDefaultsRoutes),
  ),
  authBundle(
    'auth-registry-extensions',
    prefix('/api/auth', '/api/registry', '/api/extensions', '/api/marketplace'),
    () => import('./auth-registry-extensions.js').then((m) => m.registerAuthRegistryExtensionsRoutes),
  ),
  authBundle(
    'mobile-model-settings',
    exact('/api/mobile/model-settings'),
    () => import('./mobile-model-settings.js').then((m) => m.registerMobileModelSettingsRoutes),
  ),
  authBundle(
    'models',
    prefix('/api/models', '/api/models-json', '/api/providers', '/api/capabilities/readiness'),
    () => import('./models.js').then((m) => m.registerModelsRoutes),
  ),
  authBundle('ai-assist', prefix('/api/ai'), () => import('./ai-assist.js').then((m) => m.registerAiAssistRoutes)),
  authBundle(
    'commands-skills',
    prefix('/api/commands', '/api/review', '/api/skills', '/api/chat/skills', '/api/chat/workspace-trust', '/api/chat/capabilities'),
    () => import('./commands-skills.js').then((m) => m.registerCommandsSkillsRoutes),
  ),
  authBundle(
    'automations',
    prefix('/api/automations', '/api/automation-runs', '/api/automation-events', '/api/automation-deliveries'),
    () => import('../../../automations/api/routes.js').then((m) => m.registerAutomationRoutes),
  ),
  authBundle(
    'notes',
    exclude(prefix('/api/notes'), resourcePrefixSubpaths('/api/notes', ['hosted-publications'])),
    () => import('./notes.js').then((m) => m.registerNotesRoutes),
  ),
  authBundle(
    'chat-starters',
    exact('/api/chat/welcome-readiness', '/api/chat/starters', '/api/chat/starters/feedback'),
    () => import('./chat-starters.js').then((m) => m.registerChatStarterRoutes),
  ),

  // ── Observability, Sharing, Remote Access, Voice, Memory & Tools ────────────
  authBundle(
    'logs',
    prefix('/api/logs'),
    () => import('./logs.js').then((m) => m.registerLogsRoutes),
    { blockedInCloudCell: 'Host gateway logs' },
  ),
  authBundle(
    'observability',
    prefix('/api/observability'),
    () => import('./observability.js').then((m) => m.registerObservabilityRoutes),
    { blockedInCloudCell: 'Host tracing and debug workbench' },
  ),
  authBundle('usage', prefix('/api/usage'), () => import('./usage.js').then((m) => m.registerUsageRoutes)),
  authBundle(
    'shares-hosted',
    anyOf(
      exact('/api/shares/auto'),
      prefix('/api/hosted-publications'),
      prefixSubpaths('/api/notes', ['hosted-publications']),
      prefixSubpaths('/api/sessions', ['share-preview', 'hosted-shares']),
    ),
    () => import('./shares.js').then((m) => m.registerHostedShareRoutes),
  ),
  authBundle(
    'shares-local',
    prefix('/api/shares'),
    () => import('./shares.js').then((m) => m.registerLocalShareRoutes),
    { blockedInCloudCell: 'Local direct sharing' },
  ),
  authBundle(
    'site-shares',
    prefix('/api/site-shares'),
    () => import('./site-shares.js').then((m) => m.registerSiteShareRoutes),
    { blockedInCloudCell: 'Local direct sharing' },
  ),
  authBundle(
    'tunnel',
    prefix('/api/tunnel'),
    () => import('./tunnel.js').then((m) => m.registerTunnelRoutes),
    { blockedInCloudCell: 'Self-hosted tunnel' },
  ),
  authBundle(
    'p2p-link',
    prefix('/api/p2p-link'),
    () => import('./p2p-link.js').then((m) => m.registerP2pLinkRoutes),
    { blockedInCloudCell: 'Self-hosted P2P link' },
  ),
  authBundle(
    'exposure',
    prefix('/api/exposure'),
    () => import('./exposure.js').then((m) => m.registerExposureRoutes),
    { blockedInCloudCell: 'Tailscale exposure' },
  ),
  authBundle(
    'extension-gateway',
    prefix('/api/gateway'),
    () => import('./extension-gateway.js').then((m) => m.registerExtensionGatewayRoutes),
  ),
  authBundle(
    'update',
    prefix('/api/update'),
    () => import('./update.js').then((m) => m.registerUpdateRoutes),
    { blockedInCloudCell: 'Software updates' },
  ),
  authBundle('voice', prefix('/api/voice'), () => import('./voice.js').then((m) => m.registerVoiceRoutes)),
  authBundle('memory-v2', prefix('/api/memory'), () => import('./memory-v2.js').then((m) => m.registerMemoryV2Routes)),
  authBundle(
    'user-model',
    prefix('/api/user-model', '/api/memory-learning', '/api/turns'),
    () => import('./user-model.js').then((m) => m.registerUserModelRoutes),
  ),
  authBundle('connectors', prefix('/api/connectors'), () => import('./connectors.js').then((m) => m.registerConnectorRoutes)),
  authBundle('capabilities', prefix('/api/capabilities'), () => import('./capabilities.js').then((m) => m.registerCapabilityRoutes)),
  authBundle(
    'tui',
    anyOf(
      exact(
        '/api/tui/startup-resources',
        '/api/tui/diff',
        '/api/tui/manage',
        '/api/tui/side',
        '/api/tui/capabilities/skills',
        '/api/tui/capabilities/mcp',
        '/api/tui/capabilities/plugins',
      ),
      templates(
        '/api/tui/sessions/:id/policy',
        '/api/tui/sessions/:id/search',
        '/api/tui/sessions/:id/side',
        '/api/tui/sessions/:id/checkpoints',
        '/api/tui/sessions/:id/checkpoints/:turnId/diff',
        '/api/tui/sessions/:id/rewind',
        '/api/tui/sessions/:id/jobs',
        '/api/tui/sessions/:id/jobs/:jobId',
        '/api/tui/sessions/:id/jobs/:jobId/stop',
        '/api/tui/sessions/:id/jobs/:jobId/stdin',
        '/api/tui/sessions/:id/jobs/:jobId/resize',
        '/api/tui/sessions/:id/jobs/:jobId/terminal-ticket',
        '/api/tui/sessions/:id/subagents',
        '/api/tui/sessions/:id/subagents/:childId',
        '/api/tui/sessions/:id/subagents/:childId/stop',
        '/api/tui/sessions/:id/subagents/:childId/steer',
        '/api/tui/sessions/:id/subagents/:childId/resume',
        '/api/tui/sessions/:id/subagents/:childId/transcript',
      ),
    ),
    () => import('./tui.js').then((m) => m.registerTuiRoutes),
  ),
  authBundle(
    'mcp',
    templates(
      '/api/mcp/servers',
      '/api/mcp/servers/:id',
      '/api/mcp/servers/:id/tools',
      '/api/mcp/servers/:id/probe',
      '/api/mcp/servers/:id/auth',
      '/api/mcp/drafts',
      '/api/mcp/drafts/:id',
      '/api/mcp/drafts/:id/probe',
      '/api/mcp/drafts/:id/commit',
      '/api/mcp/drafts/:id/tools',
      '/api/mcp/drafts/:id/auth',
      '/api/mcp/drafts/:id/auth/redirect',
      '/api/mcp/auth/:attemptId',
      '/api/mcp/auth/:attemptId/redirect',
      '/api/mcp/setup/:goalId',
      '/api/mcp/setup/conversations/:sessionId',
    ),
    () => import('./mcp.js').then((m) => m.registerMcpRoutes),
  ),
  authBundle(
    'calendar',
    templates(
      '/api/calendar/occurrences',
      '/api/calendar/agenda',
      '/api/calendar/sources',
      '/api/calendar/events',
      '/api/calendar/events/upsert',
      '/api/calendar/events/batch-upsert',
      '/api/calendar/events/:eventId',
      '/api/calendar/conflicts',
      '/api/calendar/free-slots',
    ),
    () => import('./calendar.js').then((m) => m.registerCalendarRoutes),
  ),
  authBundle(
    'screenshot-ai',
    exact('/api/screenshot/analyze'),
    () => import('./screenshot-ai.js').then((m) => m.registerScreenshotAiRoutes),
  ),
  authBundle('backup', exact('/api/backup/export'), () => import('./backup.js').then((m) => m.registerBackupRoutes)),
];

export const APP_LAZY_ROUTE_BUNDLES: readonly AppLazyRouteBundle[] = [
  appBundle(
    'mcp-remote',
    [
      REMOTE_MCP_PATH,
      MCP_RESOURCE_METADATA_PATH,
      MCP_ROOT_RESOURCE_METADATA_PATH,
      MCP_OAUTH_AS_METADATA_PATH,
      MCP_OAUTH_BASE_PATH,
    ],
    exact(
      REMOTE_MCP_PATH,
      MCP_RESOURCE_METADATA_PATH,
      MCP_ROOT_RESOURCE_METADATA_PATH,
      MCP_OAUTH_AS_METADATA_PATH,
      `${MCP_OAUTH_BASE_PATH}/jwks`,
      `${MCP_OAUTH_BASE_PATH}/register`,
      `${MCP_OAUTH_BASE_PATH}/authorize`,
      `${MCP_OAUTH_BASE_PATH}/token`,
      `${MCP_OAUTH_BASE_PATH}/revoke`,
    ),
    () => import('./mcp-remote.js').then((m) => m.registerRemoteMcpRoutes),
    { blockedInCloudCell: 'Inbound remote MCP server' },
  ),
  appBundle(
    'shares-public',
    ['/s', '/site'],
    anyOf(prefix('/s'), templates('/site/:token/thumbnail')),
    () => import('./shares.js').then((m) => m.registerSharePublicRoutes),
    { blockedInCloudCell: 'Local direct sharing' },
  ),
];

export function findAuthenticatedLazyRouteBundle(path: string): AuthenticatedLazyRouteBundle | undefined {
  return AUTHENTICATED_LAZY_ROUTE_BUNDLES.find((bundle) => bundle.match(path));
}

export function findAppLazyRouteBundle(path: string): AppLazyRouteBundle | undefined {
  return APP_LAZY_ROUTE_BUNDLES.find((bundle) => bundle.match(path));
}
