import { CredentialResolver } from '../auth/credentials.js';
import { randomUUID } from 'node:crypto';
import { activateComposioBackend, addComposioBackend, ensureComposioBackend, getComposioBackend, listComposioBackends, markComposioBackendVerified, resolveBackendKey } from './composio-backends.js';
import type { Config } from '../config/schema.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import {
  getConnectorAccount,
  refreshConnectorAccountCurrent,
  updateConnectorAccount,
} from '../storage/sqlite/connector-account-repository.js';
import {
  getConnectorConnection,
  getConnectorInstallation,
  listConnectorConnections as listStoredConnectorConnections,
  upsertConnectorConnection,
  upsertConnectorInstallation,
} from '../storage/sqlite/connector-repository.js';
import { readComposioActions, scopeForComposioAction, toolkitFromComposioSlug } from './composio-actions.js';
import { connectorIdentityKey } from './connector-identity.js';
import { canAccessConnectorAccount, currentAccountConnections } from './account-access.js';
import { getConnectorLearningPlan } from './understanding/learning-recipes.js';
import {
  ComposioSessionsAdapter,
  createComposioActionSession,
  assertComposioAccessConfigured,
  type ComposioToolkitAuthState,
} from './composio-sessions.js';
import type {
  ConnectorConfirmationPolicy,
  ConnectorConnection,
  ConnectorInstallationPolicy,
} from './types.js';

export { scopeForComposioAction, toolkitFromComposioSlug } from './composio-actions.js';

export type ComposioConnection = {
  supportsLearning: boolean;
  backendLabel?: string;
  id: string;
  accountId?: string;
  accountEnabled: boolean;
  allowedAgentIds: string[] | null;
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

function toComposioConnection(connection: ConnectorConnection): ComposioConnection {
  const toolkit = toolkitFromConnectionMetadata(connection);
  const account = connection.accountId ? getConnectorAccount(connection.accountId) : undefined;
  return {
    supportsLearning: Boolean(getConnectorLearningPlan(toolkit)),
    id: connection.id,
    accountId: connection.accountId,
    backendLabel: account?.backendId ? getComposioBackend(account.backendId)?.label : undefined,
    accountEnabled: account?.enabled ?? false,
    allowedAgentIds: account?.allowedAgentIds ?? null,
    providerConnectionId: connection.providerConnectionId,
    toolkit,
    status: connection.status,
    alias: account?.label ?? connection.alias,
    isCurrentAuthorization: account?.currentConnectionId === connection.id,
    accountEmail: typeof connection.identity.email === 'string' ? connection.identity.email : undefined,
    workspace: typeof connection.identity.workspace === 'string' ? connection.identity.workspace : undefined,
    username: typeof connection.identity.username === 'string' ? connection.identity.username : undefined,
    identityKey: connectorIdentityKey(toolkit, connection.identity),
    workspaceId: typeof connection.identity.workspaceId === 'string' ? connection.identity.workspaceId : undefined,
    userId: typeof connection.identity.userId === 'string' ? connection.identity.userId : undefined,
    connectedAt: connection.connectedAt,
    lastError: connection.lastError,
  };
}

export type ComposioScope = 'read' | 'write' | 'admin';

export type ComposioTool = {
  slug: string;
  name?: string;
  description?: string;
  inputSchema?: unknown;
  scope: ComposioScope;
  curated: boolean;
};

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

const COMPOSIO_SCOPE_ORDER: Record<ComposioScope, number> = { read: 1, write: 2, admin: 3 };
const LOCAL_OWNER_PRINCIPAL = 'local-owner';

function toolkitFromConnectionMetadata(connection: { id: string; metadata: Record<string, unknown> }): string {
  const toolkit = connection.metadata.toolkit;
  if (typeof toolkit !== 'string' || !toolkit.trim()) {
    throw new Error(`Composio connection "${connection.id}" does not contain toolkit metadata.`);
  }
  return toolkit;
}

function normalizeToolkit(toolkit: string): string {
  return toolkit.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '');
}

function installedComposioInstances(config: Config | undefined): Array<{ instanceId: string; toolkit: string; record: Record<string, unknown> }> {
  const result: Array<{ instanceId: string; toolkit: string; record: Record<string, unknown> }> = [];
  for (const [instanceId, raw] of Object.entries(config?.connectors?.instances ?? {})) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const runtime = record.runtime;
    if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) continue;
    const rt = runtime as Record<string, unknown>;
    if (rt.type !== 'composio' || rt.role !== 'toolkit' || typeof rt.toolkit !== 'string') continue;
    result.push({ instanceId, toolkit: normalizeToolkit(rt.toolkit), record });
  }
  return result;
}

export function resolveComposioConnectorId(config: Config | undefined, toolkit: string): string {
  const normalizedToolkit = normalizeToolkit(toolkit);
  const installed = installedComposioInstances(config).find(item => item.toolkit === normalizedToolkit);
  if (installed) return installed.instanceId;
  if (isXopcDatabaseOpen()) {
    const existing = listStoredConnectorConnections({ principalId: LOCAL_OWNER_PRINCIPAL })
      .find(connection => connection.provider === 'composio' && normalizeToolkit(String(connection.metadata.toolkit ?? '')) === normalizedToolkit);
    if (existing) return existing.connectorId;
  }
  return normalizedToolkit;
}

export function getConfiguredComposioAuthConfigs(
  config: Config | undefined,
  toolkits: string[],
): Record<string, string> {
  const requested = new Set(toolkits.map(normalizeToolkit));
  return Object.values(config?.connectors?.instances ?? {}).reduce<Record<string, string>>((result, record) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return result;
    const row = record as Record<string, unknown>;
    const runtime = row.runtime;
    const marker = row.xopcConnector;
    if (
      !runtime || typeof runtime !== 'object' || Array.isArray(runtime)
      || (runtime as Record<string, unknown>).type !== 'composio'
      || (runtime as Record<string, unknown>).role !== 'toolkit'
      || typeof (runtime as Record<string, unknown>).toolkit !== 'string'
      || !marker || typeof marker !== 'object' || Array.isArray(marker)
    ) return result;
    const toolkit = normalizeToolkit((runtime as Record<string, string>).toolkit);
    if (!requested.has(toolkit)) return result;
    const configValue = (marker as Record<string, unknown>).config;
    const authConfigId = configValue && typeof configValue === 'object' && !Array.isArray(configValue)
      ? (configValue as Record<string, unknown>).authConfigId
      : undefined;
    if (typeof authConfigId === 'string' && authConfigId.trim()) result[toolkit] = authConfigId.trim();
    return result;
  }, {});
}

export function getComposioToolkitScope(config: Config | undefined, toolkit: string): ComposioScope {
  const normalizedToolkit = normalizeToolkit(toolkit);
  const instanceId = resolveComposioConnectorId(config, normalizedToolkit);
  if (isXopcDatabaseOpen()) {
    const installation = getConnectorInstallation(`${instanceId}-${LOCAL_OWNER_PRINCIPAL}`);
    if (installation?.maxScope === 'admin' || installation?.maxScope === 'write' || installation?.maxScope === 'read') {
      return installation.maxScope;
    }
  }
  const record = config?.connectors?.instances?.[instanceId];
  const raw = record && typeof record === 'object' && !Array.isArray(record)
    ? (record as Record<string, unknown>).scope
    : undefined;
  return raw === 'admin' || raw === 'write' || raw === 'read' ? raw : 'read';
}

export function setComposioToolkitScope(config: Config, toolkit: string, scope: ComposioScope): void {
  const normalizedToolkit = normalizeToolkit(toolkit);
  const instanceId = resolveComposioConnectorId(config, normalizedToolkit);
  const record = config.connectors?.instances?.[instanceId];
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error(`Composio connector is not installed: ${toolkit}`);
  }
  (record as Record<string, unknown>).scope = scope;
  if (isXopcDatabaseOpen()) {
    const id = `${instanceId}-${LOCAL_OWNER_PRINCIPAL}`;
    const existing = getConnectorInstallation(id);
    upsertConnectorInstallation({
      id,
      connectorId: instanceId,
      principalId: LOCAL_OWNER_PRINCIPAL,
      enabled: existing?.enabled ?? true,
      allowedAgentIds: existing?.allowedAgentIds ?? [],
      maxScope: scope,
      confirmationPolicy: existing?.confirmationPolicy ?? 'writes',
      selectedAccountIds: existing?.selectedAccountIds ?? null,
      createdAt: existing?.createdAt,
    });
  }
}

function configuredToolkitForAction(config: Config | undefined, slug: string): string | undefined {
  const toolkits = installedComposioInstances(config).map(item => item.toolkit);
  return toolkitFromComposioSlug(slug, toolkits.length ? toolkits : undefined);
}

export function canUseComposioAction(config: Config | undefined, slug: string, tags?: readonly string[]): { ok: true; toolkit?: string; scope: ComposioScope } | { ok: false; reason: string; toolkit?: string; scope: ComposioScope } {
  const action = scopeForComposioAction(slug, tags, configuredToolkitForAction(config, slug));
  if (!action.toolkit) return { ok: false, reason: `Unknown Composio toolkit for action: ${slug}`, scope: action.scope };
  const installed = installedComposioInstances(config).find(item => item.toolkit === action.toolkit);
  if (!installed) return { ok: false, reason: `Composio connector is not installed: ${action.toolkit}`, toolkit: action.toolkit, scope: action.scope };
  const allowedScope = getComposioToolkitScope(config, action.toolkit);
  if (COMPOSIO_SCOPE_ORDER[allowedScope] < COMPOSIO_SCOPE_ORDER[action.scope]) {
    return { ok: false, reason: `Composio action ${slug} requires ${action.scope} scope; connector allows ${allowedScope}.`, toolkit: action.toolkit, scope: action.scope };
  }
  if (!action.curated && allowedScope !== 'admin') {
    return { ok: false, reason: `Composio action ${slug} is not in the curated allowlist. Set connector scope to admin to allow uncurated actions.`, toolkit: action.toolkit, scope: action.scope };
  }
  return { ok: true, toolkit: action.toolkit, scope: action.scope };
}

export async function configureComposioApiKey(apiKey: string, resolver = new CredentialResolver(), replaceBackendId?: string): Promise<void> {
  const normalized = apiKey.trim();
  if (!normalized) throw new Error('Composio API key is required.');
  if (normalized.length > 4096) throw new Error('Composio API key is too long.');
  const adapter = new ComposioSessionsAdapter({ apiKey: normalized });
  const replacement = replaceBackendId ? getComposioBackend(replaceBackendId) : undefined;
  if (replaceBackendId) {
    if (!replacement || replacement.mode !== 'byok' || !replacement.credential_ref) throw new Error('Unknown Composio project.');
    if (replacement.credential_source === 'environment') throw new Error('Update this key in the gateway environment, or add a locally stored project.');
  }
  const existingConnections = replacement
    ? listStoredConnectorConnections({ principalId: LOCAL_OWNER_PRINCIPAL })
      .filter(connection => getConnectorAccount(connection.accountId!)?.backendId === replacement.id && connection.status !== 'revoked')
    : [];
  await adapter.verifyProjectAccess({ principalId: LOCAL_OWNER_PRINCIPAL }, existingConnections);
  await ensureComposioBackend(resolver);
  if (replacement) {
    await resolver.saveApiKey(replacement.credential_ref!, normalized, { profileName: 'default' });
    markComposioBackendVerified(replacement.id);
    return;
  }
  for (const backend of listComposioBackends()) {
    if (backend.mode === 'byok' && await resolveBackendKey(backend, resolver) === normalized) {
      activateComposioBackend(backend.id); return;
    }
  }
  const id = randomUUID();
  const credentialRef = `connector-composio-${id}`;
  await resolver.saveApiKey(credentialRef, normalized, { profileName: 'default' });
  addComposioBackend({ id, mode: 'byok', label: `Composio · ${id.slice(0, 6)}`, credentialRef });
  markComposioBackendVerified(id);
  activateComposioBackend(id);
}

export async function listComposioConnections(resolver = new CredentialResolver()): Promise<ComposioConnection[]> {
  const adapter = new ComposioSessionsAdapter({ resolver });
  const verified = new Set((await adapter.syncConnections({ principalId: LOCAL_OWNER_PRINCIPAL })).map(connection => connection.id));
  const connections = listStoredConnectorConnections({ principalId: LOCAL_OWNER_PRINCIPAL })
    .filter((connection) => connection.provider === 'composio');
  for (const accountId of new Set(connections.flatMap((connection) => connection.accountId ? [connection.accountId] : []))) {
    refreshConnectorAccountCurrent(accountId);
  }
  return connections
    .map(connection => toComposioConnection(verified.has(connection.id) || connection.status !== 'active'
      ? connection : { ...connection, status: 'unknown' }));
}

export async function inspectComposioConnectorHealth(toolkit: string, resolver = new CredentialResolver()): Promise<ComposioConnectorHealth> {
  const normalizedToolkit = normalizeToolkit(toolkit);
  try {
    if (!listStoredConnectorConnections({ principalId: LOCAL_OWNER_PRINCIPAL }).length) await assertComposioAccessConfigured(resolver);
    const all = await listComposioConnections(resolver);
    const connections = all.filter((connection) => connection.toolkit.toLowerCase() === normalizedToolkit);
    const byAccount = new Map<string, ComposioConnection[]>();
    for (const connection of connections) {
      const accountId = connection.accountId ?? connection.id;
      byAccount.set(accountId, [...(byAccount.get(accountId) ?? []), connection]);
    }
    const accountStatuses = [...byAccount.values()];
    const activeAccounts = accountStatuses.filter(
      (authorizations) => authorizations.some((connection) => connection.status === 'active'),
    ).length;
    const affectedAccounts = accountStatuses.filter((authorizations) => (
      !authorizations.some((connection) => connection.status === 'active')
      && authorizations.some((connection) => connection.status === 'expired' || connection.status === 'failed')
    )).length;
    if (activeAccounts > 0) {
      return {
        toolkit: normalizedToolkit,
        status: 'connected',
        activeAccounts,
        affectedAccounts,
        checkedAt: new Date().toISOString(),
        message: `${activeAccounts} connected account${activeAccounts === 1 ? '' : 's'}.`,
        recovery: 'none',
      };
    }
    if (affectedAccounts > 0) {
      return {
        toolkit: normalizedToolkit,
        status: 'reauthorization_required',
        activeAccounts: 0,
        affectedAccounts,
        checkedAt: new Date().toISOString(),
        message: 'The account connection expired or failed and must be authorized again.',
        recovery: 'reconnect',
      };
    }
    return {
      toolkit: normalizedToolkit,
      status: 'disconnected',
      activeAccounts: 0,
      affectedAccounts: 0,
      checkedAt: new Date().toISOString(),
      message: 'No active account is connected.',
      recovery: 'connect',
    };
  } catch (error) {
    const failure = classifyComposioHealthError(error);
    return {
      toolkit: normalizedToolkit,
      status: 'degraded',
      activeAccounts: 0,
      affectedAccounts: 0,
      checkedAt: new Date().toISOString(),
      message: failure.message,
      recovery: 'retry',
      errorCode: failure.code,
    };
  }
}

export async function getComposioToolkitAuthState(
  toolkit: string,
  resolver = new CredentialResolver(),
): Promise<ComposioToolkitAuthState & { mode: 'managed' | 'byok' }> {
  const backend = await ensureComposioBackend(resolver);
  const state = await new ComposioSessionsAdapter({ resolver }).getToolkitAuthState(normalizeToolkit(toolkit));
  return { ...state, mode: backend.mode };
}

function classifyComposioHealthError(error: unknown): {
  code: NonNullable<ComposioConnectorHealth['errorCode']>;
  message: string;
} {
  const message = error instanceof Error ? error.message : String(error);
  if (/api key is not configured|missing.*api key/i.test(message)) {
    return { code: 'missing_credential', message };
  }
  if (/\b401\b|unauthori[sz]ed|invalid api key|authentication failed/i.test(message)) {
    return { code: 'unauthorized', message: 'Composio rejected the configured project API key.' };
  }
  if (/\b403\b|forbidden|insufficient permission|permission denied/i.test(message)) {
    return { code: 'forbidden', message: 'The Composio project API key does not have the required permissions.' };
  }
  if (/timed?\s*out|timeout|aborterror/i.test(message)) {
    return { code: 'timeout', message: 'The Composio health request timed out.' };
  }
  if (/fetch failed|network|econn|enotfound|eai_again|socket|tls/i.test(message)) {
    return { code: 'network', message: 'The gateway could not reach the Composio API.' };
  }
  return { code: 'provider_error', message };
}

export function getComposioInstallationPolicy(config: Config | undefined, toolkit: string): ConnectorInstallationPolicy {
  const normalizedToolkit = normalizeToolkit(toolkit);
  const connectorId = resolveComposioConnectorId(config, normalizedToolkit);
  const id = `${connectorId}-${LOCAL_OWNER_PRINCIPAL}`;
  const existing = isXopcDatabaseOpen() ? getConnectorInstallation(id) : undefined;
  if (existing) return existing;
  const now = new Date().toISOString();
  return {
    id,
    connectorId,
    principalId: LOCAL_OWNER_PRINCIPAL,
    enabled: true,
    allowedAgentIds: [],
    maxScope: getComposioToolkitScope(config, normalizedToolkit),
    confirmationPolicy: 'writes',
    selectedAccountIds: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function updateComposioInstallationPolicy(
  config: Config | undefined,
  toolkit: string,
  patch: { allowedAgentIds?: string[]; confirmationPolicy?: ConnectorConfirmationPolicy; selectedAccountIds?: string[] | null },
): ConnectorInstallationPolicy {
  const current = getComposioInstallationPolicy(config, toolkit);
  return upsertConnectorInstallation({
    ...current,
    allowedAgentIds: patch.allowedAgentIds ?? current.allowedAgentIds,
    confirmationPolicy: patch.confirmationPolicy ?? current.confirmationPolicy,
    selectedAccountIds: patch.selectedAccountIds === undefined ? current.selectedAccountIds : patch.selectedAccountIds,
  });
}

export function updateComposioConnection(
  id: string,
  patch: { alias?: string },
): ComposioConnection {
  const connection = getConnectorConnection(id);
  if (!connection || connection.provider !== 'composio' || connection.principalId !== LOCAL_OWNER_PRINCIPAL) {
    throw new Error('Composio connection not found.');
  }
  if (connection.accountId && patch.alias !== undefined) updateConnectorAccount(connection.accountId, { label: patch.alias });
  upsertConnectorConnection({
    ...connection,
    alias: patch.alias === undefined ? connection.alias : patch.alias.trim() || undefined,
  });
  const updated = getConnectorConnection(id)!;
  return toComposioConnection(updated);
}

export async function refreshComposioConnection(id: string, resolver = new CredentialResolver()): Promise<void> {
  const connection = getConnectorConnection(id);
  if (!connection || connection.provider !== 'composio' || connection.principalId !== LOCAL_OWNER_PRINCIPAL) {
    throw new Error('Composio connection not found.');
  }
  await new ComposioSessionsAdapter({ resolver }).refreshConnection(connection);
}

export async function revokeComposioConnection(id: string, resolver = new CredentialResolver()): Promise<void> {
  const connection = getConnectorConnection(id);
  if (!connection || connection.provider !== 'composio' || connection.principalId !== LOCAL_OWNER_PRINCIPAL) {
    throw new Error('Composio connection not found.');
  }
  await new ComposioSessionsAdapter({ resolver }).revokeConnection(connection);
  if (connection.accountId) refreshConnectorAccountCurrent(connection.accountId);
}

export async function startComposioAuthorize(
  connectorId: string,
  toolkit: string,
  resolver = new CredentialResolver(),
  authConfigId?: string,
): Promise<{ toolkit: string; connectUrl: string; connectionId?: string; attemptId: string }> {
  const normalizedToolkit = normalizeToolkit(toolkit);
  const authorization = await new ComposioSessionsAdapter({ resolver }).authorize({
    principalId: LOCAL_OWNER_PRINCIPAL,
    connectorId,
    toolkit: normalizedToolkit,
    authConfigId,
    installationId: getConnectorInstallation(`${connectorId}-${LOCAL_OWNER_PRINCIPAL}`)?.id,
  });
  if (!authorization.connectUrl) {
    throw new Error('Composio authorize did not return a connect URL.');
  }
  return {
    toolkit: authorization.toolkit,
    attemptId: authorization.attemptId,
    connectUrl: authorization.connectUrl,
    connectionId: authorization.connectionId,
  };
}

export async function listComposioTools(toolkit: string, config?: Config, resolver = new CredentialResolver()): Promise<ComposioTool[]> {
  const normalizedToolkit = normalizeToolkit(toolkit);
  const connectorId = resolveComposioConnectorId(config, normalizedToolkit);
  const adapter = new ComposioSessionsAdapter({ resolver });
  const installation = config ? getComposioInstallationPolicy(config, normalizedToolkit) : undefined;
  const active = currentAccountConnections(listStoredConnectorConnections({ principalId: LOCAL_OWNER_PRINCIPAL, connectorId }));
  const accounts = installation ? active.filter(connection => canAccessConnectorAccount(connection, installation)) : active;
  const searches = accounts.length ? accounts : active.length || installation?.selectedAccountIds != null ? [] : [undefined];
  const results = await Promise.all(searches.map(async connection => {
    const session = await createComposioActionSession(adapter, { principalId: LOCAL_OWNER_PRINCIPAL, toolkit: normalizedToolkit,
      authConfigs: getConfiguredComposioAuthConfigs(config, [normalizedToolkit]), connection });
    const payload = await session.search({
      query: `List the available ${normalizedToolkit} actions and their exact input contracts.`,
      toolkits: [normalizedToolkit],
    });
    return readComposioActions(payload, connectorId, normalizedToolkit);
  }));
  const tools = new Map<string, ComposioTool>();
  for (const { metadata, description } of results.flat()) {
    const { actionId, scope, curated, inputSchema } = metadata;
    const existing = tools.get(actionId);
    if (existing && COMPOSIO_SCOPE_ORDER[existing.scope] > COMPOSIO_SCOPE_ORDER[scope]) continue;
    tools.set(actionId, { slug: actionId, name: actionId, description, scope, curated, inputSchema });
  }
  return [...tools.values()].filter(tool => !config || (installation?.enabled
    && COMPOSIO_SCOPE_ORDER[tool.scope] <= COMPOSIO_SCOPE_ORDER[installation.maxScope]));
}

export async function executeComposioTool(params: { slug: string; accountId?: string; arguments?: unknown; config?: Config }, resolver = new CredentialResolver()): Promise<unknown> {
  const toolkit = configuredToolkitForAction(params.config, params.slug);
  if (!toolkit) throw new Error(`Unknown Composio toolkit for action: ${params.slug}`);
  const installed = installedComposioInstances(params.config).find(item => item.toolkit === toolkit);
  if (!installed) {
    throw new Error(`Composio connector is not installed: ${toolkit}`);
  }
  const connectorId = installed.instanceId;
  const installation = getComposioInstallationPolicy(params.config, toolkit);
  const adapter = new ComposioSessionsAdapter({ resolver });
  const fresh = await adapter.syncConnections({ principalId: LOCAL_OWNER_PRINCIPAL });
  const connections = currentAccountConnections(fresh.filter(candidate => canAccessConnectorAccount(candidate, installation)));
  const connection = params.accountId ? connections.find(candidate => candidate.accountId === params.accountId)
    : connections.length === 1 ? connections[0] : undefined;
  if (!connection) throw new Error('Select an available account explicitly.');
  const session = await createComposioActionSession(adapter, { principalId: LOCAL_OWNER_PRINCIPAL, toolkit, connection });
  const resultPayload = await session.search({ query: params.slug, toolkits: [toolkit] });
  const action = readComposioActions(resultPayload, connectorId, toolkit).find(item => item.metadata.actionId === params.slug);
  if (!action) throw new Error('The exact action contract is unavailable. Search for the action again.');
  const result = await adapter.executeWithPolicy({
    context: {
      principalId: LOCAL_OWNER_PRINCIPAL,
      toolkits: [toolkit],
    },
    installation,
    connection,
    action: action.metadata,
    args: params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
      ? params.arguments as Record<string, unknown>
      : {},
    confirmed: false,
  });
  if (result.decision !== 'allowed') throw new Error(result.reason);
  return result.result;
}
