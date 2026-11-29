export type ResourceCacheKind = 'note' | 'task' | 'project';

export const queryKeys = {
  notes: {
    all: () => 'notes' as const,
    detail: (noteId: string, token?: string) =>
      token !== undefined ? (['note', noteId, token] as const) : (['note', noteId] as const),
    preview: (noteId: string, token?: string) => ['note-preview', noteId, token ?? ''] as const,
    list: (params: {
      projectId?: string;
      statusFilter?: string;
      kindFilter?: string;
      pinnedOnly?: boolean;
    }) =>
      [
        'notes-list',
        params.projectId,
        params.statusFilter,
        params.kindFilter,
        params.pinnedOnly,
      ] as const,
    search: (projectId: string | undefined, query: string) =>
      ['notes-search', projectId, query] as const,
    home: (token: string, query: unknown) => ['notes-home', token, query] as const,
    homeProjects: (token: string) => ['notes-home-projects', token] as const,
    homeTags: (token: string) => ['notes-home-tags', token] as const,
    homeRecoveries: (token: string) => ['notes-home-recoveries', token] as const,
    shares: (noteId: string) => ['note-shares', noteId] as const,
    discussion: (noteId: string) => ['note-discussion-document', noteId] as const,
  },
  tasks: {
    all: () => 'tasks' as const,
    detail: (taskId: string, token?: string) => ['task-detail', taskId, token ?? ''] as const,
    collaboration: (taskId: string, token?: string) =>
      ['task-collaboration', taskId, token ?? ''] as const,
    delivery: (taskId: string, token?: string) => ['task-delivery', taskId, token ?? ''] as const,
    detailAutomations: (token?: string) => ['task-detail-automations', token ?? ''] as const,
    automationList: () => 'automation-tasks' as const,
  },
  projects: {
    all: () => 'projects' as const,
    detail: (projectId: string) => ['project', projectId] as const,
    understanding: (gateway: string, conversationId: string, projectId?: string | null) =>
      ['project-understanding', gateway, conversationId, projectId ?? null] as const,
    environmentOptions: (baseUrl: string, token: string | undefined, projectId: string) =>
      ['project-environment-options', baseUrl, token ?? '', projectId] as const,
    composerList: (baseUrl: string, token: string | undefined, search: string) =>
      ['composer-projects', baseUrl, token ?? '', search] as const,
    automationList: () => 'automation-projects' as const,
    globalTasksList: () => 'global-tasks-projects' as const,
    actionConvertList: (token: string) => ['action-convert-projects', token] as const,
    sidebarNames: (gateway: string, token: string) =>
      ['sidebar-project-names', gateway, token] as const,
    chatScope: (
      baseUrl: string,
      token: string | undefined,
      conversationId?: string | null,
      draftProjectId?: string | null,
      persistence: 'draft' | 'persisted' | 'unknown' = 'unknown',
    ) =>
      [
        'chat-project-scope',
        baseUrl,
        token ?? '',
        conversationId ?? null,
        draftProjectId ?? null,
        persistence,
      ] as const,
    operatingView: (projectId: string, token?: string) =>
      ['chat-project-operating-view', projectId, token ?? ''] as const,
  },
  automations: {
    list: (projectId?: string | null) => ['automations', projectId ?? null] as const,
    globalList: () => 'automations-global-system-source' as const,
    runs: (projectId?: string | null) => ['automation-runs', projectId ?? null] as const,
    globalRuns: () => 'automation-runs-global-system-source' as const,
    history: (automationId: string, projectId?: string | null) =>
      ['automation-history', automationId, projectId ?? null] as const,
    runEvents: (runId: string) => `automation-run-events:${runId}` as const,
    exactRun: (runId: string) => ['automation-exact-run', runId] as const,
    card: (automationId: string) => ['automation-card', automationId] as const,
    configuration: (conversationId: string) =>
      ['automation-configuration', conversationId] as const,
    runPreview: (automationId: string, runId: string) =>
      ['automation-run-preview', automationId, runId] as const,
    resultDeliveries: (runId: string) => ['automation-result-deliveries', runId] as const,
  },
  agents: {
    gatewayChat: (token?: string) =>
      token !== undefined ? (['gateway-chat-agents', token] as const) : ('gateway-chat-agents' as const),
    settingsGateway: () => 'settings-gateway-agents' as const,
    automationChat: () => 'automation-chat-agents' as const,
    channelRouting: () => 'channel-routing-agents' as const,
    pickerList: () => 'picker-agents-list' as const,
    setupChecklist: () => 'setup-checklist-agents' as const,
    globalTasks: () => 'global-tasks-agents' as const,
    defaults: () => 'settings-agent-defaults' as const,
  },
  sessions: {
    detail: (conversationId: string) =>
      `/api/sessions/${encodeURIComponent(conversationId)}` as const,
    preparation: (scope: string, conversationId: string) =>
      ['session-preparation', scope, conversationId] as const,
    deviceGrants: () => 'device-grant-conversations' as const,
    automationExecution: (conversationId: string) =>
      ['automation-execution-session', conversationId] as const,
  },
  capabilities: {
    operations: () => '/api/capabilities/operations' as const,
    serviceRecommendations: (language: string) =>
      ['service-recommendations', language] as const,
    connectorInstances: () => 'recommended-connector-instances' as const,
    serviceConnections: (use: string, serviceIdsKey: string) =>
      ['capability-service-connections', use, serviceIdsKey] as const,
  },
} as const;

const COMPOSITE_RESOURCE_KEYS: Record<ResourceCacheKind, ReadonlySet<string>> = {
  note: new Set([
    'automation-notes',
    'composer-notes',
    'global-notes',
    'chat-note-preview',
  ]),
  task: new Set([
    'automation-tasks',
    'composer-tasks',
    'global-tasks',
    'home-tasks',
  ]),
  project: new Set([
    'automation-projects',
    'composer-projects',
    'global-tasks-projects',
    'notes-home-projects',
    'action-convert-projects',
    'sidebar-project-names',
    'chat-project-scope',
    'chat-project-operating-view',
  ]),
};

const API_RESOURCE_PATTERNS: Record<ResourceCacheKind, RegExp> = {
  note: /(?:^|\/)api\/notes(?:[/?#]|$)/,
  task: /(?:^|\/)api\/tasks(?:[/?#]|$)/,
  project: /(?:^|\/)api\/projects(?:[/?#]|$)/,
};

const EXTENSION_RESOURCE_OPTION_PATTERNS: Record<ResourceCacheKind, RegExp> = {
  note: /(?:^|\/)api\/extensions\/[^/?#]+\/resource-options\?(?:.*&)?kind=notes(?:&|$)/,
  task: /(?:^|\/)api\/extensions\/[^/?#]+\/resource-options\?(?:.*&)?kind=tasks(?:&|$)/,
  project: /(?:^|\/)api\/extensions\/[^/?#]+\/resource-options\?(?:.*&)?kind=projects(?:&|$)/,
};

/**
 * Match SWR cache keys belonging to a resource domain across standard prefix keys,
 * composite cross-feature keys (e.g. `'automation-projects'`, `['composer-projects', ...]`),
 * and direct REST API path/URL keys (`/api/notes...`, `/api/tasks...`, `/api/projects...`).
 */
export function matchesResourceCacheKey(key: unknown, kind: ResourceCacheKind): boolean {
  const tag = Array.isArray(key) ? key[0] : key;
  if (typeof tag !== 'string' || !tag) return false;

  if (tag === kind || tag.startsWith(`${kind}-`) || tag.startsWith(`${kind}s`)) {
    return true;
  }

  if (COMPOSITE_RESOURCE_KEYS[kind].has(tag) || tag.endsWith(`-${kind}s`)) {
    return true;
  }

  if (API_RESOURCE_PATTERNS[kind].test(tag) || EXTENSION_RESOURCE_OPTION_PATTERNS[kind].test(tag)) {
    return true;
  }

  return false;
}
