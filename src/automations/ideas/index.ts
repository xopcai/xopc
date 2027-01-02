import type {
  AutomationIdeaCategory,
  AutomationIdeaFeedbackRequest,
  AutomationIdeasResponse,
} from '@xopcai/gateway-contract';

import { normalizeConfiguredMcpServers } from '../../config/mcp-config-normalize.js';
import type { Config } from '../../config/schema.js';
import { listConnectorInstances } from '../../connectors/instances.js';
import { inspectSelfConfig } from '../../self-config/inspect.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { listConnectorConnections } from '../../storage/sqlite/index.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { getUserProfileSnapshot } from '../../user-model/profile.js';
import { isUserAutomation } from '../domain/defaults.js';
import { listAutomations } from '../storage/index.js';
import {
  getPersistedPersonalizedAutomationIdeas,
  synthesizePersonalizedAutomationIdeas,
  type ProjectSummaryForIdeas,
} from './personalizer.js';
import { buildAutomationIdeas } from './ranker.js';
import { loadAutomationIdeaCatalog } from './store-catalog.js';
import type {
  AutomationIdeaFeedbackEntry,
  AutomationIdeaLocale,
  AutomationIdeasReadinessContext,
  ExistingAutomationSummary,
} from './types.js';

export * from './catalog.js';
export * from './personalizer.js';
export * from './ranker.js';
export * from './store-catalog.js';
export * from './types.js';

const DISMISS_TTL_MS = 90 * 24 * 60 * 60_000;
const SNOOZE_TTL_MS = 7 * 24 * 60 * 60_000;
const ACCEPT_TTL_MS = 365 * 24 * 60 * 60_000;

const ideaFeedbackStore = new DurableState<AutomationIdeaFeedbackEntry[]>('automations.idea-feedback');

export function recordAutomationIdeaFeedback(
  ownerId: string,
  input: AutomationIdeaFeedbackRequest,
  now = Date.now(),
): void {
  const ttlMs = input.action === 'dismiss'
    ? DISMISS_TTL_MS
    : input.action === 'snooze'
      ? SNOOZE_TTL_MS
      : ACCEPT_TTL_MS;
  const entry: AutomationIdeaFeedbackEntry = {
    ideaId: input.ideaId,
    ...(input.intentKey ? { intentKey: input.intentKey } : {}),
    action: input.action,
    until: now + ttlMs,
    updatedAt: now,
  };
  ideaFeedbackStore.update(ownerId, (previous) => {
    const active = (previous ?? []).filter(
      (item) => item.until > now && item.ideaId !== input.ideaId,
    );
    return {
      value: [...active.slice(-199), entry],
      result: undefined,
    };
  });
}

export function listActiveAutomationIdeaFeedback(
  ownerId: string,
  now = Date.now(),
): AutomationIdeaFeedbackEntry[] {
  try {
    return (ideaFeedbackStore.get(ownerId) ?? []).filter((entry) => entry.until > now);
  } catch {
    return [];
  }
}

function normalizeConnectedCapabilities(config: Config, ownerId: string): Set<string> {
  const connected = new Set<string>();
  const registerName = (raw: string | undefined) => {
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
    for (const key of Object.keys(normalizeConfiguredMcpServers(config.mcp?.servers))) {
      registerName(key);
    }
  } catch {
    // ignore malformed config
  }
  try {
    for (const instance of listConnectorInstances(config)) {
      if (instance.enabled === false) continue;
      registerName(instance.connectorId);
      registerName((instance as { instanceId?: string }).instanceId);
      registerName((instance as { displayName?: string }).displayName);
      registerName((instance as { name?: string }).name);
    }
  } catch {
    // ignore
  }
  try {
    for (const connection of listConnectorConnections({ principalId: ownerId })) {
      if (connection.status !== 'active') continue;
      registerName(connection.connectorId);
      registerName(connection.provider);
    }
  } catch {
    // ignore
  }
  return connected;
}

export interface AutomationIdeasRuntimeDeps {
  config: Config;
  ownerId: string;
  projects?: {
    list?: () => ProjectSummaryForIdeas[] | { items?: ProjectSummaryForIdeas[] };
    get?: (id: string) => ProjectSummaryForIdeas | null | undefined;
    getWithDetails?: (id: string) => ProjectSummaryForIdeas | null | undefined;
  };
  notes?: {
    listNotes?: (opts: { limit: number }) => Promise<
      { items?: Array<{ title?: string }>; notes?: Array<{ title?: string }> } | Array<{ title?: string }>
    >;
  };
}

async function collectAutomationIdeasReadiness(
  deps: AutomationIdeasRuntimeDeps,
  now: number,
): Promise<{
  readiness: AutomationIdeasReadinessContext;
  projectsList: ProjectSummaryForIdeas[];
  recentNoteTitles: string[];
}> {
  const [inspection, notesRaw] = await Promise.all([
    inspectSelfConfig(deps.config, { domain: 'all', ownerId: deps.ownerId }).catch(() => null),
    deps.notes?.listNotes?.({ limit: 8 }).catch(() => null) ?? Promise.resolve(null),
  ]);

  const byDomain = new Map((inspection?.domains ?? []).map((entry) => [entry.domain, entry]));
  const webSearch = byDomain.get('web_search');
  const channels = byDomain.get('channels');
  const browser = byDomain.get('browser');
  const hasWebSearch = webSearch?.configured === true || webSearch?.ready === true;
  const hasChannels = channels?.ready === true || channels?.configured === true;
  const hasBrowser = browser?.ready === true || browser?.configured === true;

  const projectsList: ProjectSummaryForIdeas[] = (() => {
    try {
      const raw = deps.projects?.list?.();
      const items = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
      return items.filter((item) => {
        const status = (item as { status?: string }).status;
        return status !== 'archived' && status !== 'completed';
      });
    } catch {
      return [];
    }
  })();

  const recentProject = [...projectsList]
    .filter((p) => p.id && p.name)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];

  const noteList = Array.isArray(notesRaw)
    ? notesRaw
    : Array.isArray(notesRaw?.items)
      ? notesRaw.items
      : Array.isArray(notesRaw?.notes)
        ? notesRaw.notes
        : [];
  const recentNoteTitles = noteList
    .map((note) => note.title?.trim() ?? '')
    .filter(Boolean);

  const overdueTaskCount = (() => {
    try {
      const tasks = new TaskRepository().list({ limit: 100 });
      return tasks.filter((task) => {
        if (task.status === 'completed' || task.status === 'cancelled') return false;
        const dueAt = (task as { dueAt?: number; deadlineAt?: number }).dueAt
          ?? (task as { deadlineAt?: number }).deadlineAt;
        return typeof dueAt === 'number' && dueAt > 0 && dueAt < now;
      }).length;
    } catch {
      return 0;
    }
  })();

  const connectedCapabilities = normalizeConnectedCapabilities(deps.config, deps.ownerId);
  if (hasWebSearch) connectedCapabilities.add('web_search');
  if (hasBrowser) connectedCapabilities.add('browser');
  if (hasChannels) connectedCapabilities.add('communication');
  if (noteList.length > 0) connectedCapabilities.add('notes');
  if (projectsList.length > 0) connectedCapabilities.add('projects');

  return {
    readiness: {
      hasWebSearch,
      hasConnectedTools: connectedCapabilities.size > 0,
      hasChannels,
      hasBrowser,
      hasNotes: noteList.length > 0,
      hasProjects: projectsList.length > 0,
      connectedCapabilities,
      ...(recentProject ? { recentProject: { id: recentProject.id, name: recentProject.name } } : {}),
      overdueTaskCount,
      recentNotesCount: noteList.length,
    },
    projectsList,
    recentNoteTitles,
  };
}

function collectExistingAutomations(): ExistingAutomationSummary[] {
  try {
    return listAutomations()
      .filter((item) => isUserAutomation(item))
      .map((item) => ({
        id: item.id,
        name: item.name,
        ...(item.description ? { description: item.description } : {}),
        ...(item.projectId ? { projectId: item.projectId } : {}),
        enabled: item.enabled,
        ...(item.action.kind === 'agent' ? { instruction: item.action.instruction } : {}),
        ...(item.trigger.kind === 'schedule' && item.trigger.schedule.kind === 'cron'
          ? { cron: item.trigger.schedule.expr }
          : {}),
      }));
  } catch {
    return [];
  }
}

export async function listAutomationIdeasForOwner(
  deps: AutomationIdeasRuntimeDeps,
  options: {
    locale: AutomationIdeaLocale;
    projectId?: string;
    limit?: number;
    category?: AutomationIdeaCategory;
    query?: string;
    includeGraduated?: boolean;
    forceRefresh?: boolean;
    now?: number;
  },
): Promise<AutomationIdeasResponse> {
  const now = options.now ?? Date.now();
  const [loadedCatalog, readinessBundle] = await Promise.all([
    loadAutomationIdeaCatalog({
      config: deps.config,
      locale: options.locale,
      forceRefresh: options.forceRefresh,
      now,
    }),
    collectAutomationIdeasReadiness(deps, now),
  ]);

  const userProfile = (() => {
    try {
      const snapshot = getUserProfileSnapshot();
      return {
        ...(snapshot.callName ? { callName: snapshot.callName } : {}),
        ...(snapshot.role ? { role: snapshot.role } : {}),
        ...(snapshot.timezone ? { timezone: snapshot.timezone } : {}),
      };
    } catch {
      return {};
    }
  })();

  let personalizedRecord = options.forceRefresh
    ? undefined
    : getPersistedPersonalizedAutomationIdeas(deps.ownerId, now);

  if (!personalizedRecord) {
    personalizedRecord = synthesizePersonalizedAutomationIdeas({
      ownerId: deps.ownerId,
      mode: 'heuristic',
      now,
      projects: readinessBundle.projectsList,
      overdueTaskCount: readinessBundle.readiness.overdueTaskCount,
      recentNoteTitles: readinessBundle.recentNoteTitles,
      role: userProfile.role,
    });
  }

  const projectName = options.projectId
    ? deps.projects?.getWithDetails?.(options.projectId)?.name
      ?? deps.projects?.get?.(options.projectId)?.name
    : undefined;

  return buildAutomationIdeas({
    locale: options.locale,
    now,
    limit: options.limit,
    projectId: options.projectId,
    projectName,
    category: options.category,
    query: options.query,
    includeGraduated: options.includeGraduated,
    catalogSource: loadedCatalog.catalogSource,
    catalogEntries: loadedCatalog.entries,
    personalizedEntries: personalizedRecord.items,
    existingAutomations: collectExistingAutomations(),
    feedback: listActiveAutomationIdeaFeedback(deps.ownerId, now),
    readiness: readinessBundle.readiness,
    userProfile,
  });
}
