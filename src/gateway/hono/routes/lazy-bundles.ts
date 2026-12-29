import type { Hono } from 'hono';

import { MCP_BRIDGE_PATH } from '../../../mcp/connection-grants.js';
import {
  MCP_OAUTH_AS_METADATA_PATH,
  MCP_OAUTH_BASE_PATH,
  MCP_RESOURCE_METADATA_PATH,
  MCP_ROOT_RESOURCE_METADATA_PATH,
  REMOTE_MCP_PATH,
} from '../../../mcp/remote-config.js';

import type { GatewayService } from '../../service.js';
import type { AuthenticatedRouteDeps } from './deps.js';

export type PathMatcher = (path: string) => boolean;

export type AuthenticatedLazyRouteBundle = {
  id: string;
  samplePaths: readonly string[];
  match: PathMatcher;
  /** When set, rejected with 403 `unavailable_in_cloud_cell` in hosted Cloud Cells (`XOPC_CLOUD_CELL=true`). */
  blockedInCloudCell?: string;
  load: () => Promise<{ register: (authenticated: Hono, deps: AuthenticatedRouteDeps) => void }>;
};

export type AppLazyRouteBundle = {
  id: string;
  prefixes: readonly string[];
  samplePaths: readonly string[];
  match: PathMatcher;
  /** When set, rejected with 403 `unavailable_in_cloud_cell` in hosted Cloud Cells (`XOPC_CLOUD_CELL=true`). */
  blockedInCloudCell?: string;
  load: () => Promise<{
    registerOnApp: (app: Hono, service: GatewayService) => void;
  }>;
};

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Matches only exact pathname strings. */
export function exactPaths(...paths: readonly string[]): PathMatcher {
  const exactSet = new Set(paths);
  return (path) => exactSet.has(path);
}

/** Matches any path equal to `prefix` or starting with `${prefix}/` (segment-boundary safe). */
export function prefixPaths(...prefixes: readonly string[]): PathMatcher {
  return (path) => prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * Matches `<basePrefix>/<single-segment>/<subpath>` for any declared subpath.
 * Example: `resourceSubpaths('/api/sessions', ['input-control', 'handoff'])`.
 */
export function resourceSubpaths(
  basePrefix: string,
  subpaths: readonly string[],
): PathMatcher {
  const escapedBase = escapeRegexLiteral(basePrefix.replace(/\/+$/, ''));
  const escapedSubpaths = subpaths.map((sub) =>
    sub.split('/').map(escapeRegexLiteral).join('\\/'),
  );
  const pattern = new RegExp(`^${escapedBase}\\/[^/]+\\/(?:${escapedSubpaths.join('|')})$`);
  return (path) => pattern.test(path);
}

/**
 * Matches `<basePrefix>/<single-segment>/<subpath>` and any nested path beneath it.
 * Example: `resourcePrefixSubpaths('/api/notes', ['hosted-publications'])`.
 */
export function resourcePrefixSubpaths(
  basePrefix: string,
  subpaths: readonly string[],
): PathMatcher {
  const escapedBase = escapeRegexLiteral(basePrefix.replace(/\/+$/, ''));
  const escapedSubpaths = subpaths.map((sub) =>
    sub.split('/').map(escapeRegexLiteral).join('\\/'),
  );
  const pattern = new RegExp(
    `^${escapedBase}\\/[^/]+\\/(?:${escapedSubpaths.join('|')})(?:\\/.*)?$`,
  );
  return (path) => pattern.test(path);
}

/**
 * Compiles Hono-style parameterized route templates (`:param` matches `[^/]+`).
 */
export function routeTemplates(...templates: readonly string[]): PathMatcher {
  const compiled = templates.map((template) => {
    const regexBody = template
      .split('/')
      .map((segment) =>
        segment.startsWith(':') ? '[^/]+' : escapeRegexLiteral(segment),
      )
      .join('\\/');
    return new RegExp(`^${regexBody}$`);
  });
  return (path) => compiled.some((re) => re.test(path));
}

/** Combines multiple path matchers with logical OR. */
export function anyOfMatchers(...matchers: readonly PathMatcher[]): PathMatcher {
  return (path) => matchers.some((matcher) => matcher(path));
}

/** Matches `include` unless `exclude` also matches. */
export function excludePaths(include: PathMatcher, exclude: PathMatcher): PathMatcher {
  return (path) => include(path) && !exclude(path);
}

export const AUTHENTICATED_LAZY_ROUTE_BUNDLES: readonly AuthenticatedLazyRouteBundle[] = [
  {
    id: 'desktop-power',
    blockedInCloudCell: 'Desktop power management',
    samplePaths: [
      '/api/desktop/power-state',
      '/api/desktop/power-commands/next',
      '/api/desktop/power-commands/req-1/result',
    ],
    match: anyOfMatchers(
      exactPaths('/api/desktop/power-state', '/api/desktop/power-commands/next'),
      resourceSubpaths('/api/desktop/power-commands', ['result']),
    ),
    load: async () => {
      const { registerDesktopPowerRoutes } = await import('./desktop-power.js');
      return { register: registerDesktopPowerRoutes };
    },
  },
  {
    id: 'signal-hooks',
    samplePaths: [
      '/api/signal-hooks',
      '/api/signal-hooks/hk_sample',
      '/api/signal-hooks/hk_sample/rotate-secret',
      '/api/signal-hooks/hk_sample/test',
    ],
    match: routeTemplates(
      '/api/signal-hooks',
      '/api/signal-hooks/:hookId',
      '/api/signal-hooks/:hookId/rotate-secret',
      '/api/signal-hooks/:hookId/test',
    ),
    load: async () => {
      const { registerSignalHookRoutes } = await import('./signal-hooks.js');
      return { register: registerSignalHookRoutes };
    },
  },
  {
    id: 'task-retry',
    samplePaths: ['/api/tasks/task-id/retry'],
    match: resourceSubpaths('/api/tasks', ['retry']),
    load: async () => {
      const { registerTaskRetryRoutes } = await import('./task-retry.js');
      return { register: registerTaskRetryRoutes };
    },
  },
  {
    id: 'task-external-actions',
    samplePaths: ['/api/tasks/task-id/external-actions', '/api/tasks/task-id/external-actions/action-id/decision'],
    match: routeTemplates('/api/tasks/:taskId/external-actions', '/api/tasks/:taskId/external-actions/:actionId/decision'),
    load: async () => {
      const { registerTaskExternalActionRoutes } = await import('./task-external-actions.js');
      return { register: registerTaskExternalActionRoutes };
    },
  },
  {
    id: 'task-orchestration-live',
    samplePaths: [
      '/api/tasks/task-id/live-activity',
      '/api/tasks/task-id/worker-history',
      '/api/tasks/task-id/worktree/merge',
      '/api/sessions/session-id/handoff-back-to-assistant',
    ],
    match: routeTemplates(
      '/api/tasks/:taskId/live-activity',
      '/api/tasks/:taskId/worker-history',
      '/api/tasks/:taskId/worktree/merge',
      '/api/sessions/:conversationId/handoff-back-to-assistant',
    ),
    load: async () => {
      const { registerTaskOrchestrationLiveRoutes } = await import('./task-orchestration-live.js');
      return { register: registerTaskOrchestrationLiveRoutes };
    },
  },
  {
    id: 'space',
    samplePaths: [
      '/api/spaces/items',
      '/api/spaces/items/item-1/versions/ver-1/content',
      '/api/spaces/artifacts/media-1',
    ],
    match: routeTemplates(
      '/api/spaces/items',
      '/api/spaces/items/:itemId',
      '/api/spaces/items/:itemId/restore',
      '/api/spaces/items/:itemId/purge',
      '/api/spaces/items/:itemId/versions',
      '/api/spaces/items/:itemId/versions/:versionId/content',
      '/api/spaces/artifacts/:artifactId',
      '/api/spaces/deliveries/:deliveryId',
    ),
    load: async () => {
      const { registerSpaceRoutes } = await import('./space.js');
      return { register: registerSpaceRoutes };
    },
  },
  {
    id: 'user-avatar',
    samplePaths: ['/api/user-context/avatar'],
    match: exactPaths('/api/user-context/avatar'),
    load: async () => {
      const { registerUserAvatarRoutes } = await import('./user-avatar.js');
      return { register: registerUserAvatarRoutes };
    },
  },
  {
    id: 'self-config',
    samplePaths: [
      '/api/self-config/inspect',
      '/api/self-config/changes/chg-1/rollback',
    ],
    match: anyOfMatchers(
      exactPaths(
        '/api/self-config/inspect',
        '/api/self-config/changes',
      ),
      resourceSubpaths('/api/self-config/changes', ['rollback']),
    ),
    load: async () => {
      const { registerSelfConfigRoutes } = await import('./self-config.js');
      return { register: registerSelfConfigRoutes };
    },
  },
  {
    id: 'location-sharing',
    samplePaths: [
      '/api/user-context/environment/location-shares',
      '/api/user-context/environment/location-shares/share-1/samples',
    ],
    match: routeTemplates(
      '/api/user-context/environment/location-shares',
      '/api/user-context/environment/location-shares/:id',
      '/api/user-context/environment/location-shares/:id/samples',
    ),
    load: async () => {
      const { registerLocationSharingRoutes } = await import('./location-sharing.js');
      return { register: registerLocationSharingRoutes };
    },
  },
  {
    id: 'endpoint-environment',
    samplePaths: [
      '/api/user-context/environment',
      '/api/user-context/environment/endpoints/phone',
    ],
    match: routeTemplates(
      '/api/user-context/environment',
      '/api/user-context/environment/endpoints/:endpointId',
    ),
    load: async () => {
      const { registerEndpointEnvironmentRoutes } = await import('./endpoint-environment.js');
      return { register: registerEndpointEnvironmentRoutes };
    },
  },
  {
    id: 'session-unread',
    samplePaths: ['/api/sessions/unread-summary', '/api/sessions/read-all', '/api/sessions/session-1/read', '/api/sessions/session-1/unread'],
    match: routeTemplates('/api/sessions/unread-summary', '/api/sessions/read-all', '/api/sessions/:key/read', '/api/sessions/:key/unread'),
    load: async () => {
      const { registerSessionUnreadRoutes } = await import('./session-unread.js');
      return { register: registerSessionUnreadRoutes };
    },
  },
  {
    id: 'ui-surfaces',
    samplePaths: [
      '/api/ui-surfaces/surface-1',
      '/api/ui-surfaces/surface-1/actions',
      '/api/conversations/session-1/ui-surfaces',
    ],
    match: routeTemplates(
      '/api/ui-surfaces/:surfaceId',
      '/api/ui-surfaces/:surfaceId/actions',
      '/api/conversations/:conversationId/ui-surfaces',
    ),
    load: async () => {
      const { registerUiSurfaceRoutes } = await import('./ui-surfaces.js');
      return { register: registerUiSurfaceRoutes };
    },
  },
  {
    id: 'mcp-apps',
    samplePaths: [
      '/api/mcp-apps/surface-1/resource',
      '/api/mcp-apps/surface-1/tools/call',
      '/api/mcp-apps/surface-1/context',
    ],
    match: routeTemplates(
      '/api/mcp-apps/:surfaceId/resource',
      '/api/mcp-apps/:surfaceId/tools/call',
      '/api/mcp-apps/:surfaceId/context',
    ),
    load: async () => {
      const { registerMcpAppRoutes } = await import('./mcp-apps.js');
      return { register: registerMcpAppRoutes };
    },
  },
  {
    id: 'session-input-control',
    samplePaths: ['/api/sessions/session-1/input-control'],
    match: resourceSubpaths('/api/sessions', ['input-control']),
    load: async () => {
      const { registerSessionInputControlRoutes } = await import('./session-input-control.js');
      return { register: registerSessionInputControlRoutes };
    },
  },
  {
    id: 'session-authorization',
    samplePaths: [
      '/api/sessions/session-1/interaction-policy',
      '/api/sessions/session-1/approvals',
      '/api/sessions/session-1/approvals/grant-1',
      '/api/settings/trust-policy',
    ],
    match: anyOfMatchers(
      resourceSubpaths('/api/sessions', ['interaction-policy', 'approvals']),
      routeTemplates('/api/sessions/:conversationId/approvals/:grantId'),
      exactPaths('/api/settings/trust-policy'),
    ),
    load: async () => {
      const { registerSessionAuthorizationRoutes } = await import('./session-authorization.js');
      return { register: registerSessionAuthorizationRoutes };
    },
  },
  {
    id: 'session-handoff',
    samplePaths: ['/api/sessions/session-1/handoff'],
    match: resourceSubpaths('/api/sessions', ['handoff']),
    load: async () => {
      const { registerSessionHandoffRoutes } = await import('./session-handoff.js');
      return { register: registerSessionHandoffRoutes };
    },
  },
  {
    id: 'secret-requests',
    samplePaths: [
      '/api/sessions/session-1/secret-requests',
      '/api/secret-requests/req-1/responses',
    ],
    match: anyOfMatchers(
      resourceSubpaths('/api/sessions', ['secret-requests']),
      resourceSubpaths('/api/secret-requests', ['responses']),
    ),
    load: async () => {
      const { registerSecretRequestRoutes } = await import('./secret-requests.js');
      return { register: registerSecretRequestRoutes };
    },
  },
  {
    id: 'chat-schedules',
    samplePaths: [
      '/api/chat-schedules',
      '/api/sessions/session-1/schedules',
      '/api/sessions/session-1/schedules/cs_1/activate',
      '/api/sessions/session-1/schedules/cs_1/cancel-draft',
      '/api/sessions/session-1/schedules/cs_1/trigger',
    ],
    match: anyOfMatchers(
      exactPaths('/api/chat-schedules'),
      resourcePrefixSubpaths('/api/sessions', ['schedules']),
    ),
    load: async () => {
      const { registerChatScheduleRoutes } = await import('./chat-schedules.js');
      return { register: registerChatScheduleRoutes };
    },
  },
  {
    id: 'next-turn-suggestions',
    samplePaths: [
      '/api/sessions/session-1/next-turn-suggestion',
    ],
    match: resourceSubpaths('/api/sessions', [
      'next-turn-suggestion',
    ]),
    load: async () => {
      const { registerNextTurnSuggestionRoutes } = await import('./next-turn-suggestions.js');
      return { register: registerNextTurnSuggestionRoutes };
    },
  },
  {
    id: 'async-handles',
    samplePaths: [
      '/api/sessions/session-1/async-handles',
      '/api/sessions/session-1/async-handles/handle-1/cancel',
      '/api/sessions/session-1/async-handles/handle-1/dismiss',
    ],
    match: anyOfMatchers(
      resourceSubpaths('/api/sessions', ['async-handles']),
      routeTemplates(
        '/api/sessions/:conversationId/async-handles/:handleId/cancel',
        '/api/sessions/:conversationId/async-handles/:handleId/dismiss',
      ),
    ),
    load: async () => {
      const { registerAsyncHandlesRoutes } = await import('./async-handles.js');
      return { register: registerAsyncHandlesRoutes };
    },
  },
  {
    id: 'assistant',
    samplePaths: ['/api/assistant', '/api/assistant/profile'],
    match: prefixPaths('/api/assistant'),
    load: async () => {
      const { registerAssistantRoutes } = await import('./assistant.js');
      return { register: registerAssistantRoutes };
    },
  },
  {
    id: 'proactivity',
    samplePaths: [
      '/api/proactivity/settings',
      '/api/proactivity/following',
      '/api/proactivity/matters',
      '/api/proactivity/matters/task-1',
      '/api/proactivity/matters/task-1/lifecycle',
      '/api/proactivity/matters/task-1/takeover',
      '/api/proactivity/matters/task-1/triggers',
      '/api/proactivity/attention/thread-1',
    ],
    match: prefixPaths('/api/proactivity'),
    load: async () => {
      const [{ registerProactivityRoutes }, { getAssistantOwnerId }] = await Promise.all([
        import('../../../proactive-hub/proactivity/routes.js'),
        import('../../security/gateway-principal.js'),
      ]);
      return {
        register: (authenticated, deps) => {
          registerProactivityRoutes(authenticated, deps, getAssistantOwnerId);
        },
      };
    },
  },
  {
    id: 'proactive',
    samplePaths: [
      '/api/proactive/inbox',
      '/api/proactive/inbox/item-1/act',
      '/api/proactive/feedback',
    ],
    match: routeTemplates(
      '/api/proactive/inbox',
      '/api/proactive/inbox/:itemId/act',
      '/api/proactive/feedback',
    ),
    load: async () => {
      const { registerProactiveRoutes } = await import('./proactive.js');
      return { register: registerProactiveRoutes };
    },
  },
  {
    id: 'agent-plugins',
    samplePaths: [
      '/api/extensions/inspect',
      '/api/extensions/install',
      '/api/extensions/agent-plugins/demo',
    ],
    match: anyOfMatchers(
      exactPaths('/api/extensions/inspect', '/api/extensions/install'),
      prefixPaths('/api/extensions/agent-plugins'),
    ),
    load: async () => {
      const { registerAgentPluginRoutes } = await import('./agent-plugins.js');
      return { register: registerAgentPluginRoutes };
    },
  },
  {
    id: 'local-app-development',
    samplePaths: ['/api/local-apps/app-1/development-conversation'],
    match: resourceSubpaths('/api/local-apps', ['development-conversation']),
    load: async () => {
      const { registerLocalAppDevelopmentRoutes } = await import('./local-app-development.js');
      return { register: registerLocalAppDevelopmentRoutes };
    },
  },
  {
    id: 'local-app-store',
    samplePaths: [
      '/api/local-apps/store',
      '/api/local-apps/store/install',
      '/api/local-apps/store/morning-brief',
      '/api/local-apps/app-1/upgrade',
      '/api/local-apps/app-1/store',
    ],
    match: routeTemplates(
      '/api/local-apps/store',
      '/api/local-apps/store/:name',
      '/api/local-apps/:appId/upgrade',
      '/api/local-apps/:appId/store',
    ),
    load: async () => {
      const { registerLocalAppStoreRoutes } = await import('./local-app-store.js');
      return { register: registerLocalAppStoreRoutes };
    },
  },
  {
    id: 'local-app-spaces',
    samplePaths: [
      '/api/spaces/layout',
      '/api/local-apps/promote',
      '/api/local-apps/capture',
      '/api/local-apps/blueprint/import',
      '/api/local-apps/blueprint/fetch-remote',
      '/api/local-apps/mobile-jobs',
      '/api/local-apps/mobile-create',
      '/api/local-apps/app-1/bundle/rel-1',
      '/api/local-apps/app-1/records/expenses',
      '/api/local-apps/app-1/records/expenses/rec-1',
      '/api/local-apps/app-1/records/expenses/rec-1/review',
      '/api/local-apps/app-1/records/sync',
      '/api/local-apps/app-1/records/seed',
      '/api/local-apps/app-1/memory-slices',
      '/api/local-apps/app-1/blueprint/export',
      '/api/local-apps/app-1/share',
      '/api/local-apps/app-1/share/publish',
      '/api/local-apps/app-1/share/policy',
      '/api/local-apps/app-1/share/renew',
      '/api/local-apps/app-1/share/collaborators',
      '/api/local-apps/app-1/share/collaborators/bob@example.com',
      '/api/local-apps/app-1/share/sync',
      '/api/local-apps/app-1/mobile-refine',
      '/api/local-apps/app-1/blueprint/confirm',
      '/api/local-apps/app-1/mobile-publish',
      '/api/local-apps/app-1/mobile-job',
      '/api/local-apps/app-1/quick-settings',
      '/api/local-apps/app-1/rollback',
    ],
    match: routeTemplates(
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
    load: async () => {
      const { registerLocalAppSpacesRoutes } = await import('./local-app-spaces.js');
      return { register: registerLocalAppSpacesRoutes };
    },
  },
  {
    id: 'local-app-capabilities',
    samplePaths: [
      '/api/local-app-capabilities/catalog',
      '/api/local-app-capabilities/app-1/xopc.notes.get/invocations',
      '/api/local-app-capabilities/app-1/runs/run-1/events',
    ],
    match: routeTemplates(
      '/api/local-app-capabilities/:appId',
      '/api/local-app-capabilities/:appId/:operationId/invocations',
      '/api/local-app-capabilities/:appId/runs/:runId/events',
    ),
    load: async () => {
      const { registerLocalAppCapabilityRoutes } = await import('./local-app-capabilities.js');
      return { register: registerLocalAppCapabilityRoutes };
    },
  },
  {
    id: 'local-app-previews',
    samplePaths: [
      '/api/local-app-previews/app-1/sessions',
      '/api/local-app-previews/sessions/lease-1/requests',
    ],
    match: routeTemplates(
      '/api/local-app-previews/:appId/sessions',
      '/api/local-app-previews/sessions/:leaseId',
      '/api/local-app-previews/sessions/:leaseId/requests',
    ),
    load: async () => {
      const { registerLocalAppPreviewRoutes } = await import('./local-app-previews.js');
      return { register: registerLocalAppPreviewRoutes };
    },
  },
  {
    id: 'mcp-bridge',
    blockedInCloudCell: 'Local MCP stdio bridge',
    samplePaths: [MCP_BRIDGE_PATH],
    match: exactPaths(MCP_BRIDGE_PATH),
    load: async () => {
      const { registerMcpBridgeRoutes } = await import('./mcp-bridge.js');
      return { register: registerMcpBridgeRoutes };
    },
  },
  {
    id: 'mcp-server-admin',
    blockedInCloudCell: 'Inbound MCP server administration',
    samplePaths: [
      '/api/mcp-server/overview',
      '/api/mcp-server/grants/local/conn-1',
      '/api/mcp-server/oauth-clients/client-1',
    ],
    match: routeTemplates(
      '/api/mcp-server/overview',
      '/api/mcp-server/config',
      '/api/mcp-server/audit',
      '/api/mcp-server/grants/local',
      '/api/mcp-server/grants/local/:id',
      '/api/mcp-server/grants/remote',
      '/api/mcp-server/grants/remote/:id',
      '/api/mcp-server/oauth-clients/:id',
    ),
    load: async () => {
      const { registerMcpServerAdminRoutes } = await import('./mcp-server-admin.js');
      return { register: registerMcpServerAdminRoutes };
    },
  },
  {
    id: 'capability-operations',
    samplePaths: [
      '/api/capabilities/operations',
      '/api/capabilities/operations/xopc.notes.get/invocations',
    ],
    match: prefixPaths('/api/capabilities/operations'),
    load: async () => {
      const { registerCapabilityOperationRoutes } = await import('./capability-operations.js');
      return { register: registerCapabilityOperationRoutes };
    },
  },
  {
    id: 'desktop-host',
    blockedInCloudCell: 'Local desktop host bridge',
    samplePaths: [
      '/api/desktop-host/status',
      '/api/desktop-host/operations/op-1/review',
      '/api/desktop-host/devices/device-1/screen',
    ],
    match: anyOfMatchers(
      exactPaths(
        '/api/desktop-host/compatibility',
        '/api/desktop-host/pairing-setups',
        '/api/desktop-host/status',
        '/api/desktop-host/observation',
        '/api/desktop-host/screen',
        '/api/desktop-host/execution',
        '/api/desktop-host/operations',
      ),
      routeTemplates(
        '/api/desktop-host/operations/:operationId',
        '/api/desktop-host/operations/:operationId/review',
      ),
      resourceSubpaths('/api/desktop-host/devices', ['observation', 'screen', 'execution']),
    ),
    load: async () => {
      const { registerDesktopHostRoutes } = await import('./desktop-host.js');
      return { register: registerDesktopHostRoutes };
    },
  },
  {
    id: 'device-authorizations',
    samplePaths: [
      '/api/endpoint-tools/target-authorizations',
      '/api/endpoint-tools/target-authorizations/grant-1',
    ],
    match: routeTemplates(
      '/api/endpoint-tools/target-authorizations',
      '/api/endpoint-tools/target-authorizations/:id',
    ),
    load: async () => {
      const { registerDeviceAuthorizationRoutes } = await import('./device-authorizations.js');
      return { register: registerDeviceAuthorizationRoutes };
    },
  },
  {
    id: 'device-settings',
    samplePaths: ['/api/endpoint-tools/devices/phone-1'],
    match: excludePaths(
      routeTemplates('/api/endpoint-tools/devices/:deviceId'),
      exactPaths('/api/endpoint-tools/devices/revoke'),
    ),
    load: async () => {
      const { registerDeviceSettingsRoutes } = await import('./endpoint-tools.js');
      return { register: registerDeviceSettingsRoutes };
    },
  },
  {
    id: 'device-hosts',
    blockedInCloudCell: 'Local device host enrollment',
    samplePaths: ['/api/endpoint-tools/hosts/enrollment'],
    match: exactPaths('/api/endpoint-tools/hosts/enrollment'),
    load: async () => {
      const { registerDeviceHostRoutes } = await import('./device-hosts.js');
      return { register: registerDeviceHostRoutes };
    },
  },
  {
    id: 'device-connections',
    samplePaths: [
      '/api/endpoint-tools/device-connections',
      '/api/endpoint-tools/device-connections/capabilities',
    ],
    match: exactPaths(
      '/api/endpoint-tools/device-connections',
      '/api/endpoint-tools/device-connections/folders',
      '/api/endpoint-tools/device-connections/chat',
      '/api/endpoint-tools/device-connections/capabilities',
    ),
    load: async () => {
      const { registerDeviceConnectionRoutes } = await import('./device-connections.js');
      return { register: registerDeviceConnectionRoutes };
    },
  },
  {
    id: 'device-targets',
    samplePaths: ['/api/endpoint-tools/targets/target-1'],
    match: routeTemplates('/api/endpoint-tools/targets/:targetId'),
    load: async () => {
      const { registerDeviceTargetRoutes } = await import('./device-targets.js');
      return { register: registerDeviceTargetRoutes };
    },
  },
  {
    id: 'device-providers',
    samplePaths: [
      '/api/endpoint-tools/providers',
      '/api/endpoint-tools/invocations/inv-1/artifact',
    ],
    match: routeTemplates(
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
    load: async () => {
      const { registerDeviceProviderRoutes } = await import('./device-providers.js');
      return { register: registerDeviceProviderRoutes };
    },
  },
  {
    id: 'endpoint-compatibility',
    samplePaths: ['/api/endpoint-tools/compatibility'],
    match: exactPaths('/api/endpoint-tools/compatibility'),
    load: async () => {
      const { registerEndpointCompatibilityRoutes } = await import('./endpoint-compatibility.js');
      return { register: registerEndpointCompatibilityRoutes };
    },
  },
  {
    id: 'endpoint-artifact-grants',
    samplePaths: [`/api/endpoint-tools/artifacts/${'a'.repeat(64)}/download-grant`],
    match: (path) => /^\/api\/endpoint-tools\/artifacts\/[a-f0-9]{64}\/download-grant$/i.test(path),
    load: async () => {
      const { registerAuthenticatedEndpointArtifactRoutes } = await import('./endpoint-artifacts.js');
      return { register: registerAuthenticatedEndpointArtifactRoutes };
    },
  },
  {
    id: 'imports',
    blockedInCloudCell: 'Local CLI imports',
    samplePaths: ['/api/imports/sources', '/api/imports/runs'],
    match: prefixPaths('/api/imports'),
    load: async () => {
      const { registerImportRoutes } = await import('./imports.js');
      return { register: registerImportRoutes };
    },
  },
  {
    id: 'browser-session',
    samplePaths: ['/api/browser-session'],
    match: exactPaths('/api/browser-session'),
    load: async () => {
      const { registerBrowserSessionRoutes } = await import('./browser-session.js');
      return { register: registerBrowserSessionRoutes };
    },
  },
  {
    id: 'runtime-tools',
    blockedInCloudCell: 'Managed host runtime toolchains',
    samplePaths: ['/api/runtime-tools/status'],
    match: prefixPaths('/api/runtime-tools'),
    load: async () => {
      const { registerRuntimeToolsRoutes } = await import('./runtime-tools.js');
      return { register: registerRuntimeToolsRoutes };
    },
  },
  {
    id: 'music-generation',
    samplePaths: [
      '/api/music-generation/settings',
      `/api/music-generation/sessions/session-1/jobs/${'a'.repeat(64)}/audio`,
    ],
    match: anyOfMatchers(
      routeTemplates(
        '/api/music-generation/settings',
        '/api/music-generation/settings/credentials/:providerId',
        '/api/music-generation/sessions/:sessionId/jobs',
      ),
      (path) => /^\/api\/music-generation\/sessions\/[^/]+\/jobs\/[0-9a-f]{64}\/audio$/.test(path),
    ),
    load: async () => {
      const { registerMusicGenerationRoutes } = await import('./music-generation.js');
      return { register: registerMusicGenerationRoutes };
    },
  },
  {
    id: 'video-generation',
    samplePaths: [
      '/api/video-generation/settings',
      '/api/video-generation/sessions/session-1/jobs/job-1/video',
    ],
    match: routeTemplates(
      '/api/video-generation/settings',
      '/api/video-generation/sessions/:sessionId/jobs',
      '/api/video-generation/sessions/:sessionId/jobs/confirm-draft',
      '/api/video-generation/sessions/:sessionId/jobs/:jobId/video',
    ),
    load: async () => {
      const { registerVideoGenerationRoutes } = await import('./video-generation.js');
      return { register: registerVideoGenerationRoutes };
    },
  },
  {
    id: 'media',
    samplePaths: ['/api/media/playback-ticket'],
    match: prefixPaths('/api/media'),
    load: async () => {
      const { registerMediaRoutes } = await import('./media.js');
      return { register: registerMediaRoutes };
    },
  },
  {
    id: 'files',
    samplePaths: ['/api/files/file-id/versions'],
    match: prefixPaths('/api/files'),
    load: async () => {
      const { registerFilesRoutes } = await import('./files.js');
      return { register: registerFilesRoutes };
    },
  },
  {
    id: 'host-fs',
    blockedInCloudCell: 'Host filesystem browsing',
    samplePaths: ['/api/host/fs/list'],
    match: prefixPaths('/api/host/fs'),
    load: async () => {
      const { registerHostFsRoutes } = await import('./host-fs.js');
      return { register: registerHostFsRoutes };
    },
  },
  {
    id: 'channels',
    samplePaths: ['/api/channels/catalog', '/api/channels/telegram/pairing'],
    match: prefixPaths('/api/channels'),
    load: async () => {
      const { registerChannelRoutes } = await import('./channels.js');
      return { register: registerChannelRoutes };
    },
  },
  {
    id: 'browser-install',
    blockedInCloudCell: 'Local Playwright browser installation',
    samplePaths: [
      '/api/browser/playwright/install/stream',
      '/api/browser/playwright/install/cancel',
    ],
    match: exactPaths(
      '/api/browser/playwright/install/stream',
      '/api/browser/playwright/install/cancel',
    ),
    load: async () => {
      const { registerBrowserInstallRoutes } = await import('./browser-install.js');
      return { register: registerBrowserInstallRoutes };
    },
  },
  {
    id: 'browser-setup',
    blockedInCloudCell: 'Local browser extension setup',
    samplePaths: ['/api/browser/setup'],
    match: exactPaths('/api/browser/setup'),
    load: async () => {
      const { registerBrowserSetupRoutes } = await import('./browser-setup.js');
      return { register: registerBrowserSetupRoutes };
    },
  },
  {
    id: 'browser',
    samplePaths: [
      '/api/browser/status',
      '/api/browser/profile/clear-site',
      '/api/browser/playbooks',
      '/api/browser/playbooks/pb-1',
      '/api/browser/chrome-attach/discover',
      '/api/browser/vault',
      '/api/browser/vault/audit',
      '/api/browser/vault/providers',
      '/api/browser/vault/import-csv',
      '/api/browser/vault/vault-1',
      '/api/browser/tabs',
      '/api/browser/preview/conv-1/outcome-thumbnail',
      '/api/browser/managed/conv-1/viewport',
      '/api/browser/managed/conv-1/pause-grace',
      '/api/browser/managed/conv-1/recover-assistance',
      '/api/browser/managed/conv-1/stop',
      '/api/browser/managed/conv-1/focus-window',
      '/api/browser/managed/conv-1/vault-fill',
      '/api/browser/managed/conv-1/vault-totp',
      '/api/browser/managed/conv-1/vault-save',
      '/api/browser/assistance/conv-1/vault',
      '/api/browser/assistance/conv-1/vault-login',
      '/api/browser/assistance/conv-1/vault-otp',
      '/api/browser/extension/conv-1/assistance',
      '/api/browser/extension/conv-1/handback',
      '/api/browser/extension/conv-1/focus',
      '/api/browser/extension/conv-1/resume',
    ],
    // `browser-install` and `browser-setup` above already matched their specialized paths;
    // this catches browser control and live preview availability.
    match: prefixPaths('/api/browser'),
    load: async () => {
      const { registerBrowserRoutes } = await import('./browser.js');
      return { register: registerBrowserRoutes };
    },
  },
  {
    id: 'config',
    samplePaths: [
      '/api/config',
      '/api/gateway/cors-origin-candidates',
      '/api/gateway/reveal-auth-secret',
      '/api/tools/web/reveal-search-api-key',
    ],
    match: prefixPaths(
      '/api/config',
      // Some config handlers use /api/gateway and
      // /api/tools paths; without these prefixes the extension-gateway bundle
      // matches first and returns 404 (no handler for multi-segment paths).
      '/api/gateway/cors-origin-candidates',
      '/api/gateway/reveal-auth-secret',
      '/api/tools/web/reveal-search-api-key',
    ),
    load: async () => {
      const { registerConfigRoutes } = await import('./config.js');
      return { register: registerConfigRoutes };
    },
  },
  {
    id: 'doctor',
    samplePaths: ['/api/doctor', '/api/migrations'],
    match: prefixPaths('/api/doctor', '/api/migrations'),
    load: async () => {
      const { registerDoctorRoutes } = await import('./doctor.js');
      const { registerMigrationRoutes } = await import('./migrations.js');
      return {
        register: (authenticated, deps) => {
          registerDoctorRoutes(authenticated, deps);
          registerMigrationRoutes(authenticated, deps);
        },
      };
    },
  },
  {
    id: 'support',
    samplePaths: ['/api/support/report'],
    match: prefixPaths('/api/support'),
    load: async () => {
      const { registerSupportRoutes } = await import('./support.js');
      return { register: registerSupportRoutes };
    },
  },
  {
    id: 'image-generation',
    samplePaths: [
      '/api/image-generation/catalog',
      '/api/agents/main/image-generation',
      '/api/agents/main/image-generation/setup',
    ],
    match: anyOfMatchers(
      prefixPaths('/api/image-generation'),
      resourceSubpaths('/api/agents', ['image-generation', 'image-generation/setup']),
    ),
    load: async () => {
      const { registerImageGenerationSetupRoutes } = await import('./image-generation-setup-routes.js');
      return { register: registerImageGenerationSetupRoutes };
    },
  },
  {
    id: 'agent-store',
    samplePaths: [
      '/api/agents/store',
      '/api/agents/store/install',
      '/api/agents/store/pr-reviewer',
      '/api/agents/pr-reviewer/upgrade',
      '/api/agents/pr-reviewer/store',
    ],
    match: routeTemplates(
      '/api/agents/store',
      '/api/agents/store/:name',
      '/api/agents/:agentId/upgrade',
      '/api/agents/:agentId/store',
    ),
    load: async () => {
      const { registerAgentStoreRoutes } = await import('./agent-store.js');
      return { register: registerAgentStoreRoutes };
    },
  },
  {
    id: 'agents',
    samplePaths: ['/api/agents', '/api/agents/external-runtimes'],
    match: prefixPaths('/api/agents'),
    load: async () => {
      const { registerAgentsRoutes } = await import('./agents.js');
      return { register: registerAgentsRoutes };
    },
  },
  {
    id: 'global-defaults',
    samplePaths: ['/api/global-defaults'],
    match: prefixPaths('/api/global-defaults'),
    load: async () => {
      const { registerGlobalDefaultsRoutes } = await import('./global-defaults.js');
      return { register: registerGlobalDefaultsRoutes };
    },
  },
  {
    id: 'auth-registry-extensions',
    samplePaths: ['/api/auth', '/api/registry', '/api/extensions', '/api/marketplace'],
    match: prefixPaths('/api/auth', '/api/registry', '/api/extensions', '/api/marketplace'),
    load: async () => {
      const { registerAuthRegistryExtensionsRoutes } = await import('./auth-registry-extensions.js');
      return { register: registerAuthRegistryExtensionsRoutes };
    },
  },
  {
    id: 'mobile-model-settings',
    samplePaths: ['/api/mobile/model-settings'],
    match: exactPaths('/api/mobile/model-settings'),
    load: async () => {
      const { registerMobileModelSettingsRoutes } = await import('./mobile-model-settings.js');
      return { register: registerMobileModelSettingsRoutes };
    },
  },
  {
    id: 'models',
    samplePaths: [
      '/api/models',
      '/api/models-json',
      '/api/providers/meta',
      '/api/capabilities/readiness',
    ],
    // Includes /api/models/setup/:providerId and its preview/apply actions.
    match: prefixPaths(
      '/api/models',
      '/api/models-json',
      '/api/providers',
      '/api/capabilities/readiness',
    ),
    load: async () => {
      const { registerModelsRoutes } = await import('./models.js');
      return { register: registerModelsRoutes };
    },
  },
  {
    id: 'ai-assist',
    samplePaths: ['/api/ai/text-assist'],
    match: prefixPaths('/api/ai'),
    load: async () => {
      const { registerAiAssistRoutes } = await import('./ai-assist.js');
      return { register: registerAiAssistRoutes };
    },
  },
  {
    id: 'commands-skills',
    samplePaths: [
      '/api/commands',
      '/api/review/context',
      '/api/skills',
      '/api/chat/skills',
      '/api/chat/workspace-trust',
      '/api/chat/capabilities',
    ],
    match: prefixPaths(
      '/api/commands',
      '/api/review',
      '/api/skills',
      '/api/chat/skills',
      '/api/chat/workspace-trust',
      '/api/chat/capabilities',
    ),
    load: async () => {
      const { registerCommandsSkillsRoutes } = await import('./commands-skills.js');
      return { register: registerCommandsSkillsRoutes };
    },
  },
  {
    id: 'automations',
    samplePaths: [
      '/api/automations',
      '/api/automation-runs',
      '/api/automation-events',
      '/api/automation-deliveries',
    ],
    match: prefixPaths(
      '/api/automations',
      '/api/automation-runs',
      '/api/automation-events',
      '/api/automation-deliveries',
    ),
    load: async () => {
      const { registerAutomationRoutes } = await import('../../../automations/api/routes.js');
      return { register: registerAutomationRoutes };
    },
  },
  {
    id: 'notes',
    samplePaths: ['/api/notes', '/api/notes/note-1', '/api/notes/tag-summaries', '/api/notes/note-1/recordings'],
    match: excludePaths(
      prefixPaths('/api/notes'),
      resourcePrefixSubpaths('/api/notes', ['hosted-publications']),
    ),
    load: async () => {
      const { registerNotesRoutes } = await import('./notes.js');
      return { register: registerNotesRoutes };
    },
  },
  {
    id: 'chat-starters',
    samplePaths: ['/api/chat/welcome-readiness', '/api/chat/starters', '/api/chat/starters/feedback'],
    match: exactPaths('/api/chat/welcome-readiness', '/api/chat/starters', '/api/chat/starters/feedback'),
    load: async () => {
      const { registerChatStarterRoutes } = await import('./chat-starters.js');
      return { register: registerChatStarterRoutes };
    },
  },
  {
    id: 'logs',
    blockedInCloudCell: 'Host gateway logs',
    samplePaths: ['/api/logs'],
    match: prefixPaths('/api/logs'),
    load: async () => {
      const { registerLogsRoutes } = await import('./logs.js');
      return { register: registerLogsRoutes };
    },
  },
  {
    id: 'observability',
    blockedInCloudCell: 'Host tracing and debug workbench',
    samplePaths: [
      '/api/observability/traces',
      '/api/observability/workbench/runs',
      '/api/observability/workbench/runs/0123456789abcdef0123456789abcdef',
      '/api/observability/workbench/by-run/run-1',
      '/api/observability/workbench/blobs',
      '/api/observability/workbench/conversations/conv-1/agents',
      '/api/observability/workbench/conversations/conv-1/subagents/child-1/stop',
      '/api/observability/workbench/feedback',
    ],
    match: prefixPaths('/api/observability'),
    load: async () => {
      const { registerObservabilityRoutes } = await import('./observability.js');
      return { register: registerObservabilityRoutes };
    },
  },
  {
    id: 'usage',
    samplePaths: ['/api/usage/summary'],
    match: prefixPaths('/api/usage'),
    load: async () => {
      const { registerUsageRoutes } = await import('./usage.js');
      return { register: registerUsageRoutes };
    },
  },
  {
    id: 'shares-hosted',
    samplePaths: [
      '/api/shares/auto',
      '/api/hosted-publications',
      '/api/hosted-publications/files',
      '/api/notes/note-1/hosted-publications',
      '/api/sessions/session-1/share-preview',
      '/api/sessions/session-1/hosted-shares',
    ],
    match: anyOfMatchers(
      exactPaths('/api/shares/auto'),
      prefixPaths('/api/hosted-publications'),
      resourcePrefixSubpaths('/api/notes', ['hosted-publications']),
      resourcePrefixSubpaths('/api/sessions', ['share-preview', 'hosted-shares']),
    ),
    load: async () => {
      const { registerHostedShareRoutes } = await import('./shares.js');
      return { register: registerHostedShareRoutes };
    },
  },
  {
    id: 'shares-local',
    blockedInCloudCell: 'Local direct sharing',
    samplePaths: ['/api/shares', '/api/shares/share-1'],
    match: prefixPaths('/api/shares'),
    load: async () => {
      const { registerLocalShareRoutes } = await import('./shares.js');
      return { register: registerLocalShareRoutes };
    },
  },
  {
    id: 'site-shares',
    blockedInCloudCell: 'Local direct sharing',
    samplePaths: ['/api/site-shares', '/api/site-shares/share-1'],
    match: prefixPaths('/api/site-shares'),
    load: async () => {
      const { registerSiteShareRoutes } = await import('./site-shares.js');
      return { register: registerSiteShareRoutes };
    },
  },
  {
    id: 'tunnel',
    blockedInCloudCell: 'Self-hosted tunnel',
    samplePaths: ['/api/tunnel', '/api/tunnel/browser-sessions'],
    match: prefixPaths('/api/tunnel'),
    load: async () => {
      const { registerTunnelRoutes } = await import('./tunnel.js');
      return { register: registerTunnelRoutes };
    },
  },
  {
    id: 'p2p-link',
    blockedInCloudCell: 'Self-hosted P2P link',
    samplePaths: [
      '/api/p2p-link/status',
      '/api/p2p-link/peers',
      '/api/p2p-link/start',
      '/api/p2p-link/stop',
      '/api/p2p-link/network-changed',
      '/api/p2p-link/peers/register',
    ],
    match: prefixPaths('/api/p2p-link'),
    load: async () => {
      const { registerP2pLinkRoutes } = await import('./p2p-link.js');
      return { register: registerP2pLinkRoutes };
    },
  },
  {
    id: 'exposure',
    blockedInCloudCell: 'Tailscale exposure',
    samplePaths: ['/api/exposure'],
    match: prefixPaths('/api/exposure'),
    load: async () => {
      const { registerExposureRoutes } = await import('./exposure.js');
      return { register: registerExposureRoutes };
    },
  },
  {
    id: 'extension-gateway',
    samplePaths: ['/api/gateway/some-method'],
    match: prefixPaths('/api/gateway'),
    load: async () => {
      const { registerExtensionGatewayRoutes } = await import('./extension-gateway.js');
      return { register: registerExtensionGatewayRoutes };
    },
  },
  {
    id: 'update',
    blockedInCloudCell: 'Software updates',
    samplePaths: ['/api/update'],
    match: prefixPaths('/api/update'),
    load: async () => {
      const { registerUpdateRoutes } = await import('./update.js');
      return { register: registerUpdateRoutes };
    },
  },
  {
    id: 'voice',
    samplePaths: ['/api/voice/catalog', '/api/voice/providers', '/api/voice/models'],
    match: prefixPaths('/api/voice'),
    load: async () => {
      const { registerVoiceRoutes } = await import('./voice.js');
      return { register: registerVoiceRoutes };
    },
  },
  {
    id: 'memory-v2',
    samplePaths: [
      '/api/memory/tree',
      '/api/memory/docs/profile',
      '/api/memory/revisions',
      '/api/memory/consolidate',
    ],
    match: prefixPaths('/api/memory'),
    load: async () => {
      const { registerMemoryV2Routes } = await import('./memory-v2.js');
      return { register: registerMemoryV2Routes };
    },
  },
  {
    id: 'user-model',
    samplePaths: [
      '/api/user-model/profile',
      '/api/user-model/goals',
      '/api/memory-learning/status',
    ],
    match: prefixPaths(
      '/api/user-model',
      '/api/memory-learning',
      '/api/turns',
    ),
    load: async () => {
      const { registerUserModelRoutes } = await import('./user-model.js');
      return { register: registerUserModelRoutes };
    },
  },
  {
    id: 'connectors',
    samplePaths: ['/api/connectors/feishu-workspace/accounts'],
    match: prefixPaths('/api/connectors'),
    load: async () => {
      const { registerConnectorRoutes } = await import('./connectors.js');
      return { register: registerConnectorRoutes };
    },
  },
  {
    id: 'capabilities',
    samplePaths: ['/api/capabilities/connectors', '/api/capabilities/connectors/recommended', '/api/capabilities/mobile-catalog'],
    match: prefixPaths('/api/capabilities'),
    load: async () => {
      const { registerCapabilityRoutes } = await import('./capabilities.js');
      return { register: registerCapabilityRoutes };
    },
  },
  {
    id: 'tui',
    samplePaths: [
      '/api/tui/manage',
      '/api/tui/capabilities/skills',
      '/api/tui/sessions/session-1/jobs/job-1/resize',
    ],
    match: anyOfMatchers(
      exactPaths(
        '/api/tui/startup-resources',
        '/api/tui/diff',
        '/api/tui/manage',
        '/api/tui/side',
        '/api/tui/capabilities/skills',
        '/api/tui/capabilities/mcp',
        '/api/tui/capabilities/plugins',
      ),
      routeTemplates(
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
    load: async () => {
      const { registerTuiRoutes } = await import('./tui.js');
      return { register: registerTuiRoutes };
    },
  },
  {
    id: 'mcp',
    samplePaths: [
      '/api/mcp/servers',
      '/api/mcp/drafts/draft-1/probe',
      '/api/mcp/setup/conversations/session-1',
    ],
    match: routeTemplates(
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
    load: async () => {
      const { registerMcpRoutes } = await import('./mcp.js');
      return { register: registerMcpRoutes };
    },
  },
  {
    id: 'calendar',
    samplePaths: [
      '/api/calendar/occurrences',
      '/api/calendar/agenda',
      '/api/calendar/sources',
      '/api/calendar/events',
      '/api/calendar/events/upsert',
      '/api/calendar/events/batch-upsert',
      '/api/calendar/events/cal_1',
      '/api/calendar/conflicts',
      '/api/calendar/free-slots',
    ],
    match: routeTemplates(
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
    load: async () => {
      const { registerCalendarRoutes } = await import('./calendar.js');
      return { register: registerCalendarRoutes };
    },
  },
  {
    id: 'screenshot-ai',
    samplePaths: ['/api/screenshot/analyze'],
    match: exactPaths('/api/screenshot/analyze'),
    load: async () => {
      const { registerScreenshotAiRoutes } = await import('./screenshot-ai.js');
      return { register: registerScreenshotAiRoutes };
    },
  },
  {
    id: 'backup',
    samplePaths: ['/api/backup/export'],
    match: exactPaths('/api/backup/export'),
    load: async () => {
      const { registerBackupRoutes } = await import('./backup.js');
      return { register: registerBackupRoutes };
    },
  },
];

export const APP_LAZY_ROUTE_BUNDLES: readonly AppLazyRouteBundle[] = [
  {
    id: 'mcp-remote',
    blockedInCloudCell: 'Inbound remote MCP server',
    prefixes: [
      REMOTE_MCP_PATH,
      MCP_RESOURCE_METADATA_PATH,
      MCP_ROOT_RESOURCE_METADATA_PATH,
      MCP_OAUTH_AS_METADATA_PATH,
      MCP_OAUTH_BASE_PATH,
    ],
    samplePaths: [
      REMOTE_MCP_PATH,
      MCP_RESOURCE_METADATA_PATH,
      MCP_ROOT_RESOURCE_METADATA_PATH,
      MCP_OAUTH_AS_METADATA_PATH,
      `${MCP_OAUTH_BASE_PATH}/token`,
    ],
    match: exactPaths(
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
    load: async () => {
      const { registerRemoteMcpRoutes } = await import('./mcp-remote.js');
      return { registerOnApp: registerRemoteMcpRoutes };
    },
  },
  {
    id: 'shares-public',
    blockedInCloudCell: 'Local direct sharing',
    prefixes: ['/s', '/site'],
    samplePaths: ['/s/sample-token', '/site/sample-token/thumbnail'],
    match: anyOfMatchers(prefixPaths('/s'), routeTemplates('/site/:token/thumbnail')),
    load: async () => {
      const { registerSharePublicRoutes } = await import('./shares.js');
      return { registerOnApp: registerSharePublicRoutes };
    },
  },
];

export function findAuthenticatedLazyRouteBundle(path: string): AuthenticatedLazyRouteBundle | undefined {
  return AUTHENTICATED_LAZY_ROUTE_BUNDLES.find((bundle) => bundle.match(path));
}

export function findAppLazyRouteBundle(path: string): AppLazyRouteBundle | undefined {
  return APP_LAZY_ROUTE_BUNDLES.find((bundle) => bundle.match(path));
}
