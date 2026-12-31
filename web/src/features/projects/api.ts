import {
  ProjectOperatingViewSchema,
  type ProjectOperatingView,
  FileResourceResponseSchema,
  FileResourcesResponseSchema,
  FileSpaceSchema,
} from '@xopcai/gateway-contract';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type ProjectStatus = 'planned' | 'active' | 'paused' | 'completed' | 'cancelled' | 'archived';
export type ProjectHealth = 'unknown' | 'on_track' | 'at_risk' | 'off_track';
export type ProjectExecutionMode = 'local_checkout' | 'managed_worktree';

export type ProjectMilestone = {
  id: string;
  projectId: string;
  title: string;
  description?: string;
  status: 'planned' | 'active' | 'completed' | 'cancelled';
  targetAt?: number;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
};

export type ProjectUpdate = {
  id: string;
  projectId: string;
  health: ProjectHealth;
  summary: string;
  progress: string[];
  risks: string[];
  nextSteps: string[];
  actor: Record<string, unknown>;
  createdAt: number;
};
export type ProjectKind = 'coding' | 'general' | 'unknown';
export type ProjectKindSelection = 'auto' | 'coding' | 'general';

export type ProjectDefaultInference = {
  inference: {
    kind: ProjectKind;
    confidence: number;
    reasons: string[];
  };
  defaultAgentId?: string;
  executionMode: ProjectExecutionMode;
};

export type Project = {
  id: string;
  name: string;
  slug: string;
  description?: string;
  status: ProjectStatus;
  defaultAgentId?: string;
  workspaceRoot?: string;
  workspaceMode?: 'followAgent' | 'fixed';
  effectiveWorkspaceRoot?: string;
  executionMode: ProjectExecutionMode;
  brief?: string;
  instructions?: string;
  outcome?: string;
  successCriteria: string[];
  scope: Record<string, unknown>;
  nonGoals: string[];
  health: ProjectHealth;
  ownerId?: string;
  targetAt?: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  lastActiveAt?: string;
  pinnedAt?: number;
};

export type ProjectWithDetails = Project & {
  sessionCount: number;
  recentSessions: ProjectSession[];
  milestones: ProjectMilestone[];
  recentUpdates: ProjectUpdate[];
};

export type ProjectSession = {
  key: string;
  name?: string;
  updatedAt?: string;
  agentId?: string;
  sourceChannel?: string;
  routing?: {
    agentId?: string;
  };
  messageCount?: number;
  projectId?: string;
};

export type ProjectBlocker = {
  id: string;
  title: string;
  description?: string;
  status: string;
  priority?: string;
  agentId?: string;
  updatedAt?: number;
  nextAction?: string;
  blockedReason?: string;
  projectId?: string;
};

export type ProjectFileEntry = {
  fileId: string;
  name: string;
  path: string;
  type: 'directory' | 'file';
  size?: number;
  updatedAt?: string;
};

export type ProjectFilesResponse = {
  ok: true;
  root: string;
  path: string;
  parentPath: string | null;
  entries: ProjectFileEntry[];
};

export type ProjectRootFileResource = {
  fileId: string;
  name: string;
};

export type ProjectFileSearchEntry = {
  name: string;
  path: string;
  isDirectory: boolean;
};

export type ProjectActivityObjectKind =
  'project' | 'note' | 'session' | 'task' | 'automation';

export type ProjectActivityEvent = {
  id: string;
  type: string;
  primaryObject: {
    kind: ProjectActivityObjectKind;
    id: string;
    title?: string;
  };
  actor: {
    kind: string;
    id?: string;
    name?: string;
    conversationId?: string;
    agentId?: string;
  };
  initiator?: {
    kind: string;
    id?: string;
    name?: string;
    conversationId?: string;
    agentId?: string;
  };
  source: {
    kind: string;
    requestId?: string;
    toolCallId?: string;
    runId?: string;
  };
  payload: Record<string, unknown>;
  visibility: 'timeline' | 'audit' | 'debug';
  importance: 'low' | 'normal' | 'high';
  createdAt: number;
  scopes: Array<{
    activityId: string;
    scopeKind: string;
    scopeId: string;
    reason: string;
  }>;
  relatedProjects: Array<{
    activityId: string;
    projectId: string;
    reason: string;
    confidence: number;
    computedAt: number;
  }>;
};

export type ProjectActivityResponse = {
  ok: true;
  items: ProjectActivityEvent[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
};

export type ProjectExecutionEnvironment = {
  id: string;
  projectId?: string;
  kind: ProjectExecutionMode;
  status: 'requested' | 'provisioning' | 'creating' | 'ready' | 'degraded' | 'error' | 'deleting' | 'deleted';
  rootPath: string;
  repositoryRoot?: string;
  branchName?: string;
  branchRef?: string;
  baseRef?: string;
  lastError?: string;
  hasActiveBinding?: boolean;
  rootFileResourceId?: string;
  createdAt: number;
  updatedAt: number;
};

export type WorktreeDeliveryFileEntry = {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  added: number;
  removed: number;
};

export type WorktreeDeliverySnapshot = {
  environmentId: string;
  worktreePath: string;
  repositoryRoot: string;
  baseSha: string;
  branchRef?: string;
  baseRef?: string;
  hasActiveBinding?: boolean;
  rootFileResourceId?: string;
  changedFiles: string[];
  files: WorktreeDeliveryFileEntry[];
  added: number;
  removed: number;
  diff: string;
  truncated: boolean;
  applyCheck?: {
    clean: boolean;
    alreadyApplied?: boolean;
    conflictDetail?: string;
  };
};

export type WorktreeDeliveryApplyResponse = {
  environmentId: string;
  applied: boolean;
  alreadyApplied?: boolean;
  changedFiles: string[];
  cleanedUp: boolean;
  retainedBecauseBound?: boolean;
  conflictDetail?: string;
};

export type WorktreeGcSummary = {
  dryRun: boolean;
  swept: Array<{ environmentId: string; rootPath: string; reason: string }>;
  prunedOrphanDirs: string[];
  skipped: Array<{ environmentId: string; rootPath: string; reason: string }>;
  prunedCheckpointRefs: number;
  errors: string[];
};

export type ProjectListResponse = {
  ok: true;
  items: Project[];
  total: number;
};

export async function fetchProjects(query?: {
  status?: ProjectStatus;
  search?: string;
  sortBy?: 'updatedAt' | 'createdAt' | 'name';
  sortOrder?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}): Promise<ProjectListResponse> {
  const params = new URLSearchParams();
  if (query?.status) params.set('status', query.status);
  if (query?.search?.trim()) params.set('search', query.search.trim());
  if (query?.sortBy) params.set('sortBy', query.sortBy);
  if (query?.sortOrder) params.set('sortOrder', query.sortOrder);
  if (query?.limit) params.set('limit', String(query.limit));
  if (query?.offset) params.set('offset', String(query.offset));
  const suffix = params.toString();
  return fetchJson<ProjectListResponse>(apiUrl(`/api/projects${suffix ? `?${suffix}` : ''}`));
}

export async function fetchProject(id: string): Promise<ProjectWithDetails> {
  const res = await fetchJson<{ ok: true; project: ProjectWithDetails }>(
    apiUrl(`/api/projects/${encodeURIComponent(id)}`),
  );
  return res.project;
}

export async function fetchProjectOperatingView(id: string): Promise<ProjectOperatingView> {
  const response = await fetchJson<unknown>(
    apiUrl(`/api/projects/${encodeURIComponent(id)}/operating-view`),
  );
  return ProjectOperatingViewSchema.parse(response && typeof response === 'object'
    ? (response as { view?: unknown }).view
    : undefined);
}

export async function fetchProjectActivity(
  projectId: string,
  options: { includeRelated?: boolean; limit?: number; offset?: number } = {},
): Promise<ProjectActivityResponse> {
  const params = new URLSearchParams();
  params.set('visibility', 'timeline');
  if (options.includeRelated) params.set('includeRelated', 'true');
  if (options.limit) params.set('limit', String(options.limit));
  if (options.offset) params.set('offset', String(options.offset));
  const suffix = params.toString();
  return fetchJson<ProjectActivityResponse>(
    apiUrl(`/api/projects/${encodeURIComponent(projectId)}/activity${suffix ? `?${suffix}` : ''}`),
  );
}

export async function inferProjectDefaults(input: {
  name?: string;
  description?: string;
  workspaceRoot?: string;
  projectKind?: ProjectKindSelection;
}): Promise<ProjectDefaultInference> {
  return fetchJson<ProjectDefaultInference>(apiUrl('/api/projects/infer-defaults'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function createProject(input: {
  name?: string;
  description?: string;
  defaultAgentId?: string;
  workspaceRoot?: string;
  createWorkspaceRoot?: boolean;
  projectKind?: ProjectKindSelection;
  brief?: string;
}): Promise<Project> {
  const res = await fetchJson<{ ok: true; project: Project }>(apiUrl('/api/projects'), {
    method: 'POST',
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify(input),
  });
  return res.project;
}

export async function updateProject(
  id: string,
  input: {
    name?: string;
    description?: string | null;
    status?: ProjectStatus;
    defaultAgentId?: string | null;
    workspaceRoot?: string | null;
    brief?: string | null;
    createWorkspaceRoot?: boolean;
  },
  expectedVersion: number,
): Promise<Project> {
  const res = await fetchJson<{ ok: true; project: Project }>(apiUrl(`/api/projects/${encodeURIComponent(id)}`), {
    method: 'PATCH',
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify({ ...input, expectedVersion }),
  });
  return res.project;
}

export async function fetchProjectEnvironments(projectId: string): Promise<ProjectExecutionEnvironment[]> {
  const res = await fetchJson<{ ok: true; environments: ProjectExecutionEnvironment[] }>(
    apiUrl(`/api/projects/${encodeURIComponent(projectId)}/environments`),
  );
  return res.environments;
}

export async function removeExecutionEnvironment(environmentId: string): Promise<void> {
  await fetchJson(apiUrl(`/api/execution-environments/${encodeURIComponent(environmentId)}`), {
    method: 'DELETE',
  });
}

export async function fetchWorktreeDelivery(
  environmentId: string,
  options?: { check?: boolean },
): Promise<WorktreeDeliverySnapshot> {
  const query = options?.check === false ? '?check=false' : '';
  const res = await fetchJson<{ ok: true; delivery: WorktreeDeliverySnapshot }>(
    apiUrl(`/api/execution-environments/${encodeURIComponent(environmentId)}/delivery${query}`),
  );
  return res.delivery;
}

export async function applyWorktreeDeliveryApi(
  environmentId: string,
  options?: { cleanup?: boolean; releaseConversationId?: string },
): Promise<WorktreeDeliveryApplyResponse> {
  const res = await fetchJson<{ ok: true; result: WorktreeDeliveryApplyResponse }>(
    apiUrl(`/api/execution-environments/${encodeURIComponent(environmentId)}/delivery/apply`),
    {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    },
  );
  return res.result;
}

export async function discardWorktreeDeliveryApi(
  environmentId: string,
  options?: { releaseConversationId?: string },
): Promise<{ environmentId: string; discarded: boolean }> {
  const res = await fetchJson<{ ok: true; result: { environmentId: string; discarded: boolean } }>(
    apiUrl(`/api/execution-environments/${encodeURIComponent(environmentId)}/delivery/discard`),
    {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    },
  );
  return res.result;
}

export async function runWorktreeGcApi(options?: {
  dryRun?: boolean;
  projectId?: string;
}): Promise<WorktreeGcSummary> {
  const res = await fetchJson<{ ok: true; result: WorktreeGcSummary }>(
    apiUrl('/api/execution-environments/gc'),
    {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    },
  );
  return res.result;
}

export async function relocateProjectWorkspace(
  id: string,
  input: { workspaceRoot: string | null; createWorkspaceRoot?: boolean },
  expectedVersion?: number,
): Promise<{
  project: Project;
  reboundConversationIds: string[];
  releasedConversationIds: string[];
}> {
  const res = await fetchJson<{
    ok: true;
    project: Project;
    reboundConversationIds?: string[];
    releasedConversationIds?: string[];
  }>(apiUrl(`/api/projects/${encodeURIComponent(id)}/workspace/relocate`), {
    method: 'POST',
    body: JSON.stringify({
      workspaceRoot: input.workspaceRoot,
      ...(input.createWorkspaceRoot ? { createWorkspaceRoot: true } : {}),
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    }),
  });
  return {
    project: res.project,
    reboundConversationIds: res.reboundConversationIds ?? [],
    releasedConversationIds: res.releasedConversationIds ?? [],
  };
}

export async function recoverSessionEnvironment(
  conversationId: string,
  input:
    | { action: 'relocate'; workspaceRoot: string; createWorkspaceRoot?: boolean }
    | { action: 'release' }
    | { action: 'reconcile' },
): Promise<{
  ok: true;
  action: 'relocate' | 'release' | 'reconcile';
  project?: Project;
  reboundConversationIds?: string[];
  releasedConversationIds?: string[];
}> {
  return fetchJson(apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/environment/recover`), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function renameProject(id: string, name: string, expectedVersion: number): Promise<Project> {
  return updateProject(id, { name }, expectedVersion);
}

export async function archiveProject(id: string, expectedVersion: number): Promise<Project> {
  return updateProject(id, { status: 'archived' }, expectedVersion);
}

export async function restoreProject(id: string, expectedVersion: number): Promise<Project> {
  return updateProject(id, { status: 'active' }, expectedVersion);
}

export async function pinProject(id: string, expectedVersion: number): Promise<Project> {
  const res = await fetchJson<{ ok: true; project: Project }>(
    apiUrl(`/api/projects/${encodeURIComponent(id)}/pin`),
    { method: 'POST', headers: { 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify({ expectedVersion }) },
  );
  return res.project;
}

export async function unpinProject(id: string, expectedVersion: number): Promise<Project> {
  const res = await fetchJson<{ ok: true; project: Project }>(
    apiUrl(`/api/projects/${encodeURIComponent(id)}/unpin`),
    { method: 'POST', headers: { 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify({ expectedVersion }) },
  );
  return res.project;
}

export async function deleteProject(id: string, expectedVersion: number): Promise<void> {
  await fetchJson(apiUrl(`/api/projects/${encodeURIComponent(id)}`), {
    method: 'DELETE', headers: { 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify({ expectedVersion }),
  });
}

export async function fetchProjectSessions(projectId: string): Promise<ProjectSession[]> {
  const res = await fetchJson<{ ok: true; sessions: ProjectSession[] }>(
    apiUrl(`/api/projects/${encodeURIComponent(projectId)}/sessions?limit=100`),
  );
  return res.sessions;
}

export async function saveProjectDigest(projectId: string): Promise<void> {
  await fetchJson(apiUrl(`/api/projects/${encodeURIComponent(projectId)}/digest-knowledge`), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function createProjectBlocker(projectId: string, input: { title: string; reason?: string }): Promise<ProjectBlocker> {
  const res = await fetchJson<{ ok: true; blocker: ProjectBlocker }>(apiUrl(`/api/projects/${encodeURIComponent(projectId)}/blockers`), {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return res.blocker;
}

export async function fetchProjectFiles(projectId: string, path?: string): Promise<ProjectFilesResponse> {
  const context = await fetchJson<{ space: unknown }>(
    apiUrl(`/api/files/contexts/project/${encodeURIComponent(projectId)}`),
  );
  const space = FileSpaceSchema.parse(context.space);
  const params = new URLSearchParams();
  if (path) params.set('path', path);
  const suffix = params.toString();
  const result = FileResourcesResponseSchema.parse(await fetchJson(
    apiUrl(`/api/files/spaces/${encodeURIComponent(space.id)}/children${suffix ? `?${suffix}` : ''}`),
  ));
  return {
    ok: true,
    root: '',
    path: path ?? '',
    parentPath: path?.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null,
    entries: result.items.map((item) => ({
      fileId: item.id,
      name: item.name,
      path: item.relativePath,
      type: item.kind,
      size: item.size,
      updatedAt: new Date(item.modifiedAt).toISOString(),
    })),
  };
}

export async function fetchProjectRootFileResource(projectId: string): Promise<ProjectRootFileResource> {
  const context = await fetchJson<{ space: unknown }>(
    apiUrl(`/api/files/contexts/project/${encodeURIComponent(projectId)}`),
  );
  const space = FileSpaceSchema.parse(context.space);
  const result = FileResourceResponseSchema.parse(await fetchJson(
    apiUrl(`/api/files/spaces/${encodeURIComponent(space.id)}/root`),
  ));
  return { fileId: result.resource.id, name: result.resource.name };
}

export async function searchProjectFiles(projectId: string, query: string, limit = 50): Promise<ProjectFileSearchEntry[]> {
  const context = await fetchJson<{ space: unknown }>(apiUrl(`/api/files/contexts/project/${encodeURIComponent(projectId)}`));
  const space = FileSpaceSchema.parse(context.space);
  const params = new URLSearchParams({ q: query.trim(), limit: String(limit), spaceId: space.id });
  const result = FileResourcesResponseSchema.parse(await fetchJson(apiUrl(`/api/files/search?${params}`)));
  return result.items.map((item) => ({ name: item.name, path: item.relativePath, isDirectory: item.kind === 'directory' }));
}
