import type { Config } from '../../config/schema.js';
import { searchStoreConnectorInstallCandidates } from '../../capabilities/store-connector.js';
import { suppressedComposioConnectorIdsForChannels } from '../../connectors/channel-overlap.js';
import { connectionCandidates } from '../../connectors/connection-candidates.js';
import { rankConnectionCandidatesByEcosystem } from '../../connectors/connection-ecosystem.js';
import { connectorPrincipalForSession } from '../../connectors/principal.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { listConnectorConnections } from '../../storage/sqlite/connector-repository.js';
import { connectionBindings, getActiveConnectionWait } from '../../storage/sqlite/connection-wait-repository.js';
import type { ExternalToolService } from './service.js';
import { EXTERNAL_TOOL_SOURCES, type ExternalConnectionCandidate, type ExternalToolSource, type ExternalToolTurnContext } from './types.js';
import type { PersonalRequest } from '../../personal-agent/request-repository.js';

function activeConnectorIdsForConversation(conversationId?: string): ReadonlySet<string> {
  if (!conversationId || !isXopcDatabaseOpen()) return new Set();
  try {
    const principal = connectorPrincipalForSession(conversationId);
    const active = listConnectorConnections({ principalId: principal.principalId })
      .filter(connection => connection.status === 'active'
        && (!connection.expiresAt || Date.parse(connection.expiresAt) > Date.now()))
      .map(connection => connection.connectorId);
    return new Set(active);
  } catch {
    return new Set();
  }
}

export type ExternalDiscoveryParams = { query: string; limit?: number; sources?: ExternalToolSource[]; signal?: AbortSignal; timeoutMs?: number };

export type ExternalDiscoveryResult = Omit<Awaited<ReturnType<ExternalToolService['search']>>, 'connectionCandidates'> & {
  connectionCandidates: Array<ExternalConnectionCandidate | ReturnType<typeof connectionCandidates>[number]>;
  installCandidates: Awaited<ReturnType<typeof searchStoreConnectorInstallCandidates>>;
  instruction?: string;
  installCatalogError?: string;
  searchScope?: { excludedSources: ExternalToolSource[]; instruction: string };
  selectedConnections?: ReturnType<typeof connectionBindings>;
  waitingObjective?: string;
  selectedAccountId?: string;
};

/** Discover capabilities without activating tools or granting execution permissions. */
export async function discoverExternalTools(deps: {
  service: ExternalToolService;
  nativeSources: readonly ExternalToolSource[];
  getContext?: () => ExternalToolTurnContext | null;
  getConfig?: () => Config | undefined;
  getRequest: () => PersonalRequest | undefined;
}, params: ExternalDiscoveryParams): Promise<ExternalDiscoveryResult> {
  const { service, nativeSources, getContext, getConfig } = deps;
  const gatewaySources = EXTERNAL_TOOL_SOURCES.filter(source => !nativeSources.includes(source));
  const request = deps.getRequest();
  const selectedSources = new Set<string>(params.sources ?? []);
  const excludedSources = selectedSources.size ? EXTERNAL_TOOL_SOURCES.filter(source => !selectedSources.has(source)) : [];
  if (params.sources?.length && params.sources.every(source => nativeSources.includes(source))) {
    return { tools: [], connectionCandidates: [], installCandidates: [], unavailableSources: [], instruction: 'Use tool_search for native tools.' };
  }
  const result = await service.search({ ...params, sources: (params.sources?.length ? params.sources : gatewaySources)
    .filter(source => !nativeSources.includes(source)) });
  const currentRequest = deps.getRequest();
  if (request && (currentRequest?.requestId !== request.requestId || currentRequest.accountId !== request.accountId
    || currentRequest.connectorId !== request.connectorId)) throw new Error('Personal request execution identity changed');
  const config = getConfig?.();
  const activeConnectors = !request ? activeConnectorIdsForConversation(getContext?.()?.conversationId) : new Set<string>();
  const availableExtensionNamespaces = new Set(
    result.tools
      .filter((tool) => tool.source === 'extension')
      .map((tool) => tool.namespace.trim().toLowerCase())
      .filter(Boolean),
  );
  const explicitlyRequestedComposio = /\bcomposio\b/i.test(params.query);
  const suppressedConnectorIds = !request && !explicitlyRequestedComposio
    ? suppressedComposioConnectorIdsForChannels({
        config,
        activeConnectorIds: activeConnectors,
        availableExtensionNamespaces,
      })
    : new Set<string>();
  const rawCandidates = [
    ...(request ? [] : result.connectionCandidates),
    ...(request ? [] : connectionCandidates(params.query, suppressedConnectorIds.size > 0 ? { suppressedConnectorIds } : undefined)),
  ]
    .filter((candidate) => !suppressedConnectorIds.has(candidate.candidateRef))
    .filter((candidate, index, all) => all.findIndex(item => item.candidateRef === candidate.candidateRef) === index);
  const rankedCandidates = typeof rankConnectionCandidatesByEcosystem === 'function'
    ? rankConnectionCandidatesByEcosystem(rawCandidates, activeConnectors)
    : rawCandidates;
  const candidates = rankedCandidates.slice(0, params.limit ?? 8);
  let installCandidates: Awaited<ReturnType<typeof searchStoreConnectorInstallCandidates>> = [];
  let installCatalogError: string | undefined;
  if (!request && !params.sources?.length && result.tools.length === 0 && candidates.length === 0 && config) {
    try {
      installCandidates = await searchStoreConnectorInstallCandidates(config, params.query, params.limit ?? 5);
    } catch (error) {
      installCatalogError = error instanceof Error ? error.message : String(error);
    }
  }
  return { ...result, connectionCandidates: candidates, installCandidates,
    ...(result.tools.length === 0 && (candidates.length > 0 || installCandidates.length > 0) ? {
      instruction: 'No executable tool matched this search. This alone does not prove the account is disconnected. Retry without restrictive sources and inspect the returned account state. If authorization or account selection is actually required, call xopc_require_connection with an exact candidateRef from this result; the host owns selection, authorization and automatic continuation. Do not ask the user whether to perform an already requested read, or to reply continue after authorization. Prefer a relevant connection candidate. Browser fallback is appropriate when the user requests it or no suitable connection route remains, subject to the original account and access scope.',
    } : {}),
    ...(result.tools.length > 0 ? {
      instruction: 'Describe the relevant tool contracts and execute the requested read using the available authorized account. The user request already authorizes these reads; do not ask for another confirmation. Respect the exact contracts and host permission checks. Hand off to the user only when a required authorization, ambiguous account choice or essential missing decision cannot be resolved from existing context.',
    } : {}),
    ...(installCatalogError ? { installCatalogError } : {}),
    ...(excludedSources.length ? { searchScope: {
      excludedSources,
      instruction: 'This search excluded these sources. Results from other apps do not establish that the requested app is unavailable. Retry without sources before declaring a capability unavailable or requesting authorization. Feishu/Lark, WeCom and WPS 365 connectors use cli.',
    } } : {}),
    selectedConnections: !request && getContext?.()?.conversationId ? connectionBindings(getContext()!.conversationId) : [], waitingObjective: !request && getContext?.()?.conversationId ? getActiveConnectionWait(getContext()!.conversationId)?.summary : undefined,
    ...(request ? { selectedAccountId: request.accountId, instruction: 'Use only this request connector and selected account. Describe matching contracts before execution. If the selected account needs authorization, use personal_request_connection; the main chat owns reconnection and automatic continuation.' } : {}) };
}
