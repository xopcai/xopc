import { revalidateGatewayConfig } from '@/features/gateway/gateway-config-swr';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type ConnectorCategory = 'code' | 'docs' | 'browser' | 'data' | 'automation' | 'custom';
export type ConnectorCapability =
  'tools' | 'resources' | 'prompts' | 'context' | 'channel' | 'events' | 'ui' | 'memory_source' | 'auth.apiKey' | 'auth.oauth' | 'runtime.mcp.stdio' | 'runtime.mcp.streamableHttp';

export type ConnectorSecretField = {
  key: string;
  label: string;
  description?: string;
  required: boolean;
};

export type ConnectorSetupLink = {
  label: string;
  href: string;
  external?: boolean;
};

export type ConnectorConfigField = {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'json' | 'path';
  required?: boolean;
  placeholder?: string;
  description?: string;
  defaultValue?: unknown;
};

export type ConnectorSourceProvider = 'official_mcp' | 'community_mcp' | 'composio' | 'cli';

export type ConnectorSourceMeta = {
  provider: ConnectorSourceProvider;
  label?: string;
  official?: boolean;
  upstreamUrl?: string;
};

export type ConnectorDefinition = {
  id: string;
  version: string;
  displayName: string;
  description: string;
  category: ConnectorCategory;
  kind: string;
  source: string;
  capabilities: ConnectorCapability[];
  benefits?: Array<'understand' | 'act' | 'reach'>;
  understanding?: {
    mode: 'activity' | 'inventory';
    bootstrapWindowDays: number;
    readOnly: true;
  };
  tags?: string[];
  branding?: {
    logoUrl?: string;
    source?: 'builtin' | 'registry' | 'extension' | 'custom';
    fetchedAt?: string;
  };
  verificationLevel?: 'verified' | 'beta' | 'experimental';
  auth:
    | { mode: 'cli' }
    | { mode: 'none' }
    | { mode: 'apiKey' }
    | { mode: 'oauth'; provider?: string; clientId?: string };
  setup: {
    secrets?: ConnectorSecretField[];
    config?: ConnectorConfigField[];
    links?: ConnectorSetupLink[];
    instructions?: Partial<Record<'en' | 'zh-CN', string>>;
  };
  runtime:
    | { type: 'cli'; adapterId: string; adapterVersion: string; binaryVersion: string }
    | {
        type: 'mcp';
        serverId: string;
      }
    | {
        type: 'composio';
        id?: string;
        toolkit: string;
        role: 'credential' | 'toolkit';
      }
    | {
        type: 'memorySource';
        sourceKind: string;
      };
  sourceMeta?: ConnectorSourceMeta;
  provenance?: {
    packageName: string;
    sha256: string;
  };
};

export type StoreConnectorCatalogItem = {
  id: string;
  name: string;
  type: 'connector';
  category: string | null;
  description: string;
  downloads: number;
  author: { username: string; avatarUrl: string | null };
  latestVersion?: string;
  updatedAt: number;
  branding?: { iconUrl: string; iconSha256: string };
  connectorManifest?: unknown;
  sourceMeta?: ConnectorSourceMeta;
  benefits?: Array<'understand' | 'act' | 'reach'>;
  regions?: string[];
  tags?: string[];
  localizations?: Partial<Record<'en' | 'zh-CN', { displayName: string; description?: string }>>;
};

export type StoreConnectorPermissions = {
  data?: string[];
  networkDomains?: string[];
  localExec?: boolean;
  filesystem?: string[];
};

export type StoreConnectorInstallPlan = {
  packageName: string;
  version: string;
  definition: ConnectorDefinition;
  permissions: StoreConnectorPermissions;
  requiresRestart: false;
  reviewHash: string;
};

export type ConnectorHealthStatus =
  | 'ok'
  | 'server_not_found'
  | 'missing_secret'
  | 'startup_failed'
  | 'tools_list_failed'
  | 'timeout'
  | 'network_failed'
  | 'unauthorized'
  | 'disabled'
  | 'unknown_error';

export type ConnectorAuditRecord = {
  at: string;
  action: 'installed' | 'removed' | 'health_check';
  status?: ConnectorHealthStatus;
  ok?: boolean;
  toolCount?: number;
  resourceCount?: number;
  promptCount?: number;
};

export type ConnectorInstance = {
  instanceId: string;
  connectorId: string;
  displayName: string;
  enabled: boolean;
  status: 'installed' | 'not_configured' | 'failed' | 'disabled' | 'connecting' | 'connected' | 'unauthorized' | 'degraded';
  connectionStatus?: 'unknown' | 'disconnected' | 'connecting' | 'connected' | 'unauthorized' | 'error' | 'disabled';
  authStatus?: 'unknown' | 'none' | 'connected' | 'missing' | 'expired' | 'unauthorized';
  lastConnectedAt?: string;
  lastError?: string;
  secretStatus: Record<string, boolean>;
  config?: Record<string, unknown>;
  materialized:
    | { type: 'cli'; id: string; adapterId: string }
    | {
        type: 'mcp';
        serverId: string;
      }
    | {
        type: 'composio';
        id: string;
        toolkit: string;
        role: 'credential' | 'toolkit';
      }
    | {
        type: 'memorySource';
        id: string;
      };
  usage: {
    lastHealthCheckAt?: string;
    lastHealthStatus?: ConnectorHealthStatus;
    lastToolCount?: number;
    lastResourceCount?: number;
    lastPromptCount?: number;
  };
  audit: ConnectorAuditRecord[];
};

export type ConnectorToolInfo = {
  name: string;
  shortName?: string;
  description?: string;
};

export type ConnectorResourceInfo = {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
};

export type ConnectorPromptInfo = {
  name: string;
  title?: string;
  description?: string;
  argumentCount: number;
};

export type ConnectorHealthResult = {
  serverId: string;
  ok: boolean;
  status: ConnectorHealthStatus;
  toolCount: number;
  resourceCount: number;
  promptCount: number;
  tools: ConnectorToolInfo[];
  resources: ConnectorResourceInfo[];
  prompts: ConnectorPromptInfo[];
  error?: string;
  action?: string;
};

export type ConnectorInstallInput = {
  secrets?: Record<string, string>;
  config?: Record<string, unknown>;
  definition?: ConnectorDefinition;
};

export type ConnectorAuthorizationStartResult = {
  attemptId?: string;
  connectorId: string;
  provider: string;
  authorizationUrl?: string;
  status: string;
  connectionId?: string;
};

export type ComposioConnection = {
  supportsLearning?: boolean;
  backendLabel?: string;
  id: string;
  accountId?: string;
  accountEnabled?: boolean;
  allowedAgentIds?: string[] | null;
  providerConnectionId: string;
  toolkit: string;
  status: string;
  alias?: string;
  isCurrentAuthorization: boolean;
  accountEmail?: string;
  workspace?: string;
  username?: string;
  identityKey?: string;
  workspaceId?: string;
  userId?: string;
  connectedAt?: string;
  lastError?: string;
};

export type ConnectorLearningJob = {
  id: string;
  accountId: string;
  connectionId: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'paused';
  phase: 'queued' | 'fetching' | 'indexing' | 'deriving' | 'completed';
  itemsDiscovered: number;
  itemsIndexed: number;
  candidatesCreated: number;
  error?: string;
  updatedAt: string;
};

export type ConnectorSyncPolicy = {
  accountId: string;
  scanEnabled: boolean;
  intervalMinutes?: number;
  revision: number;
  updatedAt: string;
};

export type ComposioScope = 'read' | 'write' | 'admin';

export type ComposioInstallationPolicy = {
  id: string;
  connectorId: string;
  principalId: string;
  enabled: boolean;
  allowedAgentIds: string[];
  maxScope: ComposioScope;
  confirmationPolicy: 'never' | 'writes' | 'always';
  selectedAccountIds: string[] | null;
  createdAt: string;
  updatedAt: string;
};

export type ConnectorAgentOption = { id: string; name: string };

export type ComposioConnectorHealth = {
  toolkit: string;
  status: 'connected' | 'disconnected' | 'reauthorization_required' | 'degraded';
  activeAccounts: number;
  affectedAccounts: number;
  checkedAt: string;
  message: string;
  recovery: 'none' | 'connect' | 'reconnect' | 'retry';
  errorCode?: 'missing_credential' | 'unauthorized' | 'forbidden' | 'network' | 'timeout' | 'provider_error';
};

export type ComposioAuthConfigOption = {
  id: string;
  name: string;
  status: 'ENABLED' | 'DISABLED';
  authScheme?: string;
  isComposioManaged: boolean;
  isEnabledForToolRouter: boolean;
};

export type ComposioToolkitAuthState = {
  mode?: 'managed' | 'byok';
  toolkit: string;
  managedAuthAvailable: boolean;
  requiresCustomAuthConfig: boolean;
  authConfigs: ComposioAuthConfigOption[];
};

export type ComposioTool = {
  slug: string;
  name?: string;
  description?: string;
  inputSchema?: unknown;
  scope: ComposioScope;
  curated: boolean;
};

export type ComposioTriggerEvent = {
  at: string;
  id: string;
  toolkit?: string;
  trigger?: string;
  payload: unknown;
};

export type ConnectorApproval = {
  id: string;
  principalId: string;
  connectorId: string;
  connectionId?: string;
  agentId?: string;
  conversationId?: string;
  actionId: string;
  scope: ComposioScope;
  argumentsPreview: Record<string, unknown>;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'consumed';
  expiresAt: string;
  createdAt: string;
  decidedAt?: string;
  consumedAt?: string;
};

type ApiEnvelope<T> = {
  ok?: boolean;
  payload?: T;
  error?: string;
};

function requirePayload<T>(response: ApiEnvelope<T>, fallbackMessage: string): T {
  if (!response.payload) {
    throw new Error(response.error ?? fallbackMessage);
  }
  return response.payload;
}

export async function fetchConnectorCatalog(): Promise<ConnectorDefinition[]> {
  const response = await fetchJson<ApiEnvelope<{ connectors: ConnectorDefinition[] }>>(apiUrl('/api/connectors/catalog'));
  return requirePayload(response, 'Could not load connector catalog.').connectors;
}

export async function fetchStoreConnectorCatalog(params?: {
  q?: string;
  page?: number;
  pageSize?: number;
  category?: string;
  benefit?: 'understand' | 'act' | 'reach';
  sort?: 'downloads' | 'newest';
  signal?: AbortSignal;
}): Promise<{ items: StoreConnectorCatalogItem[]; meta: { page: number; pageSize: number; total: number; totalPages: number } }> {
  const search = new URLSearchParams();
  if (params?.q?.trim()) search.set('q', params.q.trim());
  if (params?.page) search.set('page', String(params.page));
  if (params?.pageSize) search.set('pageSize', String(params.pageSize));
  if (params?.category?.trim()) search.set('category', params.category.trim());
  if (params?.benefit) search.set('benefit', params.benefit);
  if (params?.sort) search.set('sort', params.sort);
  const suffix = search.size ? `?${search.toString()}` : '';
  const response = await fetchJson<ApiEnvelope<{ items: StoreConnectorCatalogItem[]; meta: { page: number; pageSize: number; total: number; totalPages: number } }>>(
    apiUrl(`/api/capabilities/connectors${suffix}`),
    { signal: params?.signal },
  );
  return requirePayload(response, 'Could not load Store connector capabilities.');
}

export type RecommendedStoreConnection = {
  name: string;
  type: 'connector';
  displayName: string;
  description: string;
  iconUrl?: string;
  catalogItem?: StoreConnectorCatalogItem;
};

export async function fetchRecommendedStoreConnections(locale: string): Promise<RecommendedStoreConnection[]> {
  const query = new URLSearchParams({ locale, enrich: '1' });
  const response = await fetchJson<ApiEnvelope<{ items: RecommendedStoreConnection[] }>>(
    apiUrl(`/api/capabilities/connectors/recommended?${query}`),
  );
  return requirePayload(response, 'Could not load recommended Store connections.').items;
}

export async function fetchStoreConnectorInstallPlan(
  packageName: string,
  version?: string,
): Promise<StoreConnectorInstallPlan> {
  const response = await fetchJson<ApiEnvelope<{ plan: StoreConnectorInstallPlan }>>(
    apiUrl(`/api/capabilities/connectors/${encodeURIComponent(packageName)}/install-plan`),
    { method: 'POST', body: JSON.stringify({ version }) },
  );
  return requirePayload(response, 'Could not prepare connector installation.').plan;
}

export async function installStoreConnector(
  packageName: string,
  input: Omit<ConnectorInstallInput, 'definition'>,
  version?: string,
  reviewHash?: string,
): Promise<ConnectorInstance> {
  const response = await fetchJson<ApiEnvelope<{ instance: ConnectorInstance }>>(
    apiUrl(`/api/capabilities/connectors/${encodeURIComponent(packageName)}/install`),
    { method: 'POST', body: JSON.stringify({ ...input, version, reviewHash }) },
  );
  void revalidateGatewayConfig();
  return requirePayload(response, 'Could not install Store connector.').instance;
}

export async function fetchConnectorInstances(): Promise<ConnectorInstance[]> {
  const response = await fetchJson<ApiEnvelope<{ instances: ConnectorInstance[] }>>(
    apiUrl('/api/connectors/installed'),
  );
  return requirePayload(response, 'Could not load installed connectors.').instances;
}

export async function startConnectorAuthorization(connectorId: string, accountId?: string): Promise<ConnectorAuthorizationStartResult> {
  const response = await fetchJson<ApiEnvelope<{ authorization: ConnectorAuthorizationStartResult }>>(
    apiUrl(`/api/connectors/${encodeURIComponent(connectorId)}/auth/start`),
    { method: 'POST', body: JSON.stringify({ accountId }) },
  );
  return requirePayload(response, 'Could not start connector authorization.').authorization;
}

export type ComposioSetupStatus = {
  configured: boolean;
  mode: 'managed' | 'byok';
  backendId?: string;
  backends?: Array<{ id: string; label: string; mode: 'managed' | 'byok'; credentialSource: 'stored' | 'environment'; verifiedAt?: string }>;
  reason?: 'signin_required' | 'reauthorization_required' | 'service_unavailable';
};

export async function getComposioSetupStatus(): Promise<ComposioSetupStatus> {
  const response = await fetchJson<ApiEnvelope<ComposioSetupStatus>>(
    apiUrl('/api/connectors/composio/setup-status'),
  );
  return requirePayload(response, 'Could not check the connection service.');
}

export async function configureComposio(apiKey: string, replaceBackendId?: string): Promise<void> {
  const response = await fetchJson<ApiEnvelope<{ configured: boolean }>>(
    apiUrl('/api/connectors/composio/setup'),
    { method: 'POST', body: JSON.stringify({ apiKey, replaceBackendId }) },
  );
  requirePayload(response, 'Could not enable the connection service.');
}

export async function selectComposioBackend(input: { mode: 'managed' } | { backendId: string }): Promise<void> {
  await fetchJson(apiUrl('/api/connectors/composio/setup'), { method: 'POST', body: JSON.stringify(input) });
}

export async function removeComposioBackend(id: string): Promise<void> {
  await fetchJson(apiUrl(`/api/connectors/composio/backends/${encodeURIComponent(id)}`), { method: 'DELETE' });
}

export async function disconnectComposioAccount(id: string): Promise<void> {
  await fetchJson(apiUrl(`/api/connectors/composio/accounts/${encodeURIComponent(id)}`), { method: 'DELETE' });
}

export async function installConnector(
  connectorId: string,
  input: ConnectorInstallInput,
): Promise<ConnectorInstance> {
  const response = await fetchJson<ApiEnvelope<{ instance: ConnectorInstance }>>(
    apiUrl(`/api/connectors/${encodeURIComponent(connectorId)}/install`),
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  void revalidateGatewayConfig();
  return requirePayload(response, 'Could not install connector.').instance;
}

export async function updateConnectorConfig(
  instanceId: string,
  input: Omit<ConnectorInstallInput, 'definition'>,
): Promise<ConnectorInstance> {
  const response = await fetchJson<ApiEnvelope<{ instance: ConnectorInstance }>>(
    apiUrl(`/api/connectors/${encodeURIComponent(instanceId)}/config`),
    { method: 'POST', body: JSON.stringify(input) },
  );
  return requirePayload(response, 'Could not update connector config.').instance;
}

export async function removeConnector(instanceId: string): Promise<void> {
  await fetchJson(apiUrl(`/api/connectors/${encodeURIComponent(instanceId)}`), {
    method: 'DELETE',
  });
  void revalidateGatewayConfig();
}

export async function testConnector(instanceId: string): Promise<ConnectorHealthResult> {
  const response = await fetchJson<ApiEnvelope<ConnectorHealthResult>>(
    apiUrl(`/api/connectors/${encodeURIComponent(instanceId)}/test`),
    { method: 'POST' },
  );
  return requirePayload(response, 'Connector test failed.');
}

export async function listComposioConnections(): Promise<ComposioConnection[]> {
  const response = await fetchJson<ApiEnvelope<{ connections: ComposioConnection[] }>>(
    apiUrl('/api/connectors/composio/connections'),
  );
  return requirePayload(response, 'Could not load Composio connections.').connections;
}

export async function getComposioToolkitAuthState(toolkit: string): Promise<ComposioToolkitAuthState> {
  const response = await fetchJson<ApiEnvelope<{ auth: ComposioToolkitAuthState }>>(
    apiUrl(`/api/connectors/composio/${encodeURIComponent(toolkit)}/auth-configs`),
  );
  return requirePayload(response, 'Could not load Composio auth configs.').auth;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function waitForActiveComposioConnection(
  toolkit: string,
  providerConnectionId?: string,
  timeoutMs?: number,
  attemptId?: string,
  signal?: AbortSignal,
): Promise<ComposioConnection> {
  // The Gateway owns the lifetime of a tracked authorization. Legacy flows have no attempt.
  const started = Date.now();
  let deadline = started + (timeoutMs ?? (attemptId ? 600_000 : 120_000));
  let confirmed = false;
  let delay = 1_500;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    if (attemptId && !confirmed) {
      let attempt: ComposioAuthorizationAttempt;
      try {
        attempt = await getComposioAuthorization(attemptId);
      } catch (error) {
        const status = (error as { status?: number } | null)?.status;
        if (status !== 429 && status !== 503 && !(error instanceof TypeError)) throw error;
        await sleepWithAbort(delay, signal);
        delay = Math.min(10_000, delay * 2);
        continue;
      }
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      if (attempt.status === 'failed') throw new Error('Authorization failed or a different account was authorized. The original account was not changed.');
      if (attempt.status === 'expired') throw new Error('Authorization expired. Start a new connection.');
      if (attempt.status !== 'succeeded') {
        if (timeoutMs === undefined && attempt.expiresAt && attempt.expiresAt > started) {
          // Allow one final status request after the last polling interval.
          deadline = attempt.expiresAt + 5_000;
        }
        await sleepWithAbort(delay, signal);
        delay = Math.min(5_000, delay * 1.5);
        continue;
      }
      const active = attempt.activeConnection;
      if (active?.status === 'active' && active.id === attemptId && active.accountId === attempt.accountId
        && active.providerConnectionId === providerConnectionId && active.toolkit?.toLowerCase() === toolkit.toLowerCase()) {
        return active;
      }
      confirmed = true;
      if (timeoutMs === undefined) deadline = Date.now() + 30_000;
    }
    const connections = await listComposioConnections().catch(() => []);
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    const connection = connections
      .find((item) => (
        item.toolkit.toLowerCase() === toolkit.toLowerCase()
        && item.status === 'active'
        && (!providerConnectionId || item.providerConnectionId === providerConnectionId)
      ));
    if (connection) return connection;
    await sleepWithAbort(2_000, signal);
  }
  throw new Error('Connection authorization timed out.');
}

type ComposioAuthorizationAttempt = {
  activeConnection?: ComposioConnection;
  id: string;
  status: 'awaiting_user' | 'succeeded' | 'failed' | 'expired';
  authorizationUrl?: string;
  accountId?: string;
  expiresAt?: number;
};

export async function getComposioAuthorization(id: string): Promise<ComposioAuthorizationAttempt> {
  const response = await fetchJson<ApiEnvelope<{ attempt: ComposioAuthorizationAttempt }>>(
    apiUrl(`/api/connectors/composio/authorizations/${encodeURIComponent(id)}`),
  );
  return requirePayload(response, 'Could not check authorization.').attempt;
}

export async function updateComposioConnection(
  id: string,
  patch: { alias?: string },
): Promise<ComposioConnection> {
  const response = await fetchJson<ApiEnvelope<{ connection: ComposioConnection }>>(
    apiUrl(`/api/connectors/composio/connections/${encodeURIComponent(id)}`),
    { method: 'PATCH', body: JSON.stringify(patch) },
  );
  return requirePayload(response, 'Could not update Composio connection.').connection;
}

export async function updateComposioAccount(id: string, patch: {
  label?: string; enabled?: boolean; allowedAgentIds?: string[] | null;
}): Promise<void> {
  await fetchJson(apiUrl(`/api/connectors/composio/accounts/${encodeURIComponent(id)}`), {
    method: 'PATCH', body: JSON.stringify(patch),
  });
}

export async function getComposioHealth(toolkit: string): Promise<ComposioConnectorHealth> {
  const response = await fetchJson<ApiEnvelope<{ health: ComposioConnectorHealth }>>(
    apiUrl(`/api/connectors/composio/${encodeURIComponent(toolkit)}/health`),
  );
  return requirePayload(response, 'Could not check Composio connector health.').health;
}

export async function refreshComposioConnection(id: string): Promise<void> {
  await fetchJson(apiUrl(`/api/connectors/composio/connections/${encodeURIComponent(id)}/refresh`), { method: 'POST' });
}

export async function revokeComposioConnection(id: string): Promise<void> {
  await fetchJson(apiUrl(`/api/connectors/composio/connections/${encodeURIComponent(id)}`), { method: 'DELETE' });
}

export async function getComposioScope(toolkit: string): Promise<ComposioScope> {
  const response = await fetchJson<ApiEnvelope<{ scope: ComposioScope }>>(
    apiUrl(`/api/connectors/composio/${encodeURIComponent(toolkit)}/scope`),
  );
  return requirePayload(response, 'Could not load Composio scope.').scope;
}

export async function setComposioScope(toolkit: string, scope: ComposioScope): Promise<ComposioScope> {
  const response = await fetchJson<ApiEnvelope<{ scope: ComposioScope }>>(
    apiUrl(`/api/connectors/composio/${encodeURIComponent(toolkit)}/scope`),
    { method: 'POST', body: JSON.stringify({ scope }) },
  );
  void revalidateGatewayConfig();
  return requirePayload(response, 'Could not update Composio scope.').scope;
}

export async function getComposioPolicy(toolkit: string): Promise<{ policy: ComposioInstallationPolicy; agents: ConnectorAgentOption[] }> {
  const response = await fetchJson<ApiEnvelope<{ policy: ComposioInstallationPolicy; agents: ConnectorAgentOption[] }>>(
    apiUrl(`/api/connectors/composio/${encodeURIComponent(toolkit)}/policy`),
  );
  return requirePayload(response, 'Could not load Composio policy.');
}

export async function updateComposioPolicy(
  toolkit: string,
  patch: Partial<Pick<ComposioInstallationPolicy, 'allowedAgentIds' | 'confirmationPolicy' | 'selectedAccountIds'>>,
): Promise<ComposioInstallationPolicy> {
  const response = await fetchJson<ApiEnvelope<{ policy: ComposioInstallationPolicy }>>(
    apiUrl(`/api/connectors/composio/${encodeURIComponent(toolkit)}/policy`),
    { method: 'PATCH', body: JSON.stringify(patch) },
  );
  return requirePayload(response, 'Could not update Composio policy.').policy;
}

export async function listComposioTools(toolkit: string): Promise<ComposioTool[]> {
  const response = await fetchJson<ApiEnvelope<{ tools: ComposioTool[] }>>(
    apiUrl(`/api/connectors/composio/${encodeURIComponent(toolkit)}/tools`),
  );
  return requirePayload(response, 'Could not load Composio tools.').tools;
}

export async function listComposioTriggerEvents(limit = 50): Promise<ComposioTriggerEvent[]> {
  const response = await fetchJson<ApiEnvelope<{ events: ComposioTriggerEvent[] }>>(
    apiUrl(`/api/connectors/composio/triggers?limit=${encodeURIComponent(String(limit))}`),
  );
  return requirePayload(response, 'Could not load Composio trigger events.').events;
}

export async function startAccountLearning(accountId: string): Promise<ConnectorLearningJob> {
  const response = await fetchJson<ApiEnvelope<{ job: ConnectorLearningJob }>>(
    apiUrl(`/api/connectors/composio/accounts/${encodeURIComponent(accountId)}/learning`),
    { method: 'POST' },
  );
  return requirePayload(response, 'Could not start learning from this connection.').job;
}

export async function listConnectorLearningJobs(): Promise<ConnectorLearningJob[]> {
  const response = await fetchJson<ApiEnvelope<{ jobs: ConnectorLearningJob[] }>>(
    apiUrl('/api/connectors/learning'),
  );
  return requirePayload(response, 'Could not load connector learning jobs.').jobs;
}

export async function getConnectorSyncPolicy(accountId: string): Promise<ConnectorSyncPolicy> {
  const response = await fetchJson<ApiEnvelope<{ policy: ConnectorSyncPolicy }>>(
    apiUrl(`/api/connectors/composio/accounts/${encodeURIComponent(accountId)}/sync-policy`),
  );
  return requirePayload(response, 'Could not load connector sync policy.').policy;
}

export async function updateConnectorSyncPolicy(
  accountId: string,
  patch: Partial<Pick<ConnectorSyncPolicy, 'scanEnabled' | 'intervalMinutes'>>,
): Promise<ConnectorSyncPolicy> {
  const response = await fetchJson<ApiEnvelope<{ policy: ConnectorSyncPolicy }>>(
    apiUrl(`/api/connectors/composio/accounts/${encodeURIComponent(accountId)}/sync-policy`),
    { method: 'PATCH', body: JSON.stringify(patch) },
  );
  return requirePayload(response, 'Could not update connector sync policy.').policy;
}

export async function syncConnectorSource(connectorId: string): Promise<{ recordIds: string[] }> {
  const response = await fetchJson<ApiEnvelope<{ recordIds: string[] }>>(
    apiUrl(`/api/connectors/${encodeURIComponent(connectorId)}/source-sync`),
    { method: 'POST' },
  );
  return requirePayload(response, 'Could not sync connector source.');
}

export async function listConnectorApprovals(status: ConnectorApproval['status'] = 'pending'): Promise<ConnectorApproval[]> {
  const response = await fetchJson<ApiEnvelope<{ approvals: ConnectorApproval[] }>>(
    apiUrl(`/api/connectors/approvals?status=${encodeURIComponent(status)}`),
  );
  return requirePayload(response, 'Could not load connector approvals.').approvals;
}

export async function respondConnectorApproval(
  id: string,
  decision: 'approved' | 'denied',
): Promise<ConnectorApproval> {
  const response = await fetchJson<ApiEnvelope<{ approval: ConnectorApproval }>>(
    apiUrl('/api/connectors/approvals/respond'),
    { method: 'POST', body: JSON.stringify({ id, decision }) },
  );
  return requirePayload(response, 'Could not update connector approval.').approval;
}

export async function setConnectorEnabled(instanceId: string, enabled: boolean): Promise<ConnectorInstance> {
  const response = await fetchJson<ApiEnvelope<{ instance: ConnectorInstance }>>(
    apiUrl(`/api/connectors/${encodeURIComponent(instanceId)}/${enabled ? 'enable' : 'disable'}`),
    { method: 'POST' },
  );
  void revalidateGatewayConfig();
  return requirePayload(response, 'Could not update connector state.').instance;
}
