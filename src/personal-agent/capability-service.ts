import type { Config } from '../config/schema.js';
import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import { assessSpecialist, type SpecialistAssessment } from '../agent-matching/service.js';
import { canAccessConnectorAccount, currentAccountConnections } from '../connectors/account-access.js';
import { suppressedComposioConnectorIdsForChannels } from '../connectors/channel-overlap.js';
import { connectionCandidates, rankConnectionCandidatesByEcosystem, resolveConnectionCandidate } from '../connectors/connection-candidates.js';
import { connectorPrincipalForSession } from '../connectors/principal.js';
import { getConnectorInstallation, listConnectorConnections } from '../storage/sqlite/connector-repository.js';
import { isPersonalConversation } from './repository.js';

export interface PersonalCapability {
  connectorId: string;
  label: string;
  capabilities: string[];
  status: 'ready' | 'needs_connection' | 'needs_reauthorization' | 'needs_account_selection' | 'blocked' | 'unavailable';
  executorAgentIds: string[];
  executorProfiles?: Array<Pick<SpecialistAssessment, 'id' | 'name' | 'description' | 'specialistProfile' | 'profileSource'>>;
  accounts: { accountId: string; label: string; executorAgentIds: string[] }[];
  reason?: string;
}
export function personalCapabilities(
  conversationId: string,
  query: string,
  accountId?: string,
  config?: Config,
): PersonalCapability[] {
  if (!isPersonalConversation(conversationId)) throw new Error('Personal conversation is required');
  const principal = connectorPrincipalForSession(conversationId);
  if (!principal.isLocalOwner) throw new Error('Owner access is required');
  const repository = new AgentCatalogRepository();
  const catalog = repository.snapshot();
  const activeConnectorIds = new Set(
    listConnectorConnections({ principalId: principal.principalId })
      .filter(connection => connection.status === 'active'
        && (!connection.expiresAt || Date.parse(connection.expiresAt) > Date.now()))
      .map(connection => connection.connectorId),
  );
  const suppressedConnectorIds = suppressedComposioConnectorIdsForChannels({
    config,
    activeConnectorIds,
  });
  return rankConnectionCandidatesByEcosystem(
    connectionCandidates(query, suppressedConnectorIds.size > 0 ? { suppressedConnectorIds } : undefined),
    activeConnectorIds,
  ).map(candidate => {
    resolveConnectionCandidate(candidate.candidateRef);
    const installation = getConnectorInstallation(`${candidate.candidateRef}-${principal.principalId}`);
    const executorProfiles: NonNullable<PersonalCapability['executorProfiles']> = [];
    let toolCapableModelBlocked = false;
    const executors = catalog.agents.filter(agent => agent.purpose !== 'task_dispatcher' && agent.enabled !== false
      && agent.id !== principal.agentId && !agent.id.startsWith('personal-')
      && repository.get(agent.id)?.provisioningState === 'ready').filter(agent => {
      const assessment = assessSpecialist(agent.id, { version: 1, summary: 'Connected app discovery',
        requiredTools: ['tool_search', 'xopc_tool_describe', 'xopc_tool_execute'] }, {
        ownAgentId: principal.agentId ?? '',
        // These three gateways are host-owned registrations; account access is checked below.
        getAgentToolAvailability: (_id, tool) => ({ condition: `tool:${tool}`, state: 'verified', reasonCode: 'external_gateway_registered' }),
      });
      const allowedByPolicy = !installation?.allowedAgentIds.length || installation.allowedAgentIds.includes(agent.id);
      if (allowedByPolicy && !assessment.model.available
        && assessment.checks.filter(check => check.condition.startsWith('tool:')).every(check => check.state === 'verified')) {
        toolCapableModelBlocked = true;
      }
      const eligible = assessment.eligibility === 'eligible' && allowedByPolicy;
      if (eligible) executorProfiles.push({ id: assessment.id, name: assessment.name, description: assessment.description,
        specialistProfile: assessment.specialistProfile, profileSource: assessment.profileSource });
      return eligible;
    });
    const connections = listConnectorConnections({ principalId: principal.principalId, connectorId: candidate.candidateRef });
    const relevantConnections = accountId ? connections.filter(connection => connection.accountId === accountId) : connections;
    const isExpired = (connection: typeof connections[number]) => Boolean(connection.expiresAt && Date.parse(connection.expiresAt) <= Date.now());
    const accounts = installation ? currentAccountConnections(connections).filter(connection => !isExpired(connection)).flatMap(connection => {
      const ids = canAccessConnectorAccount(connection, installation, principal.agentId)
        ? executors.filter(agent => canAccessConnectorAccount(connection, installation, agent.id)).map(agent => agent.id) : [];
      return ids.length && connection.accountId ? [{ accountId: connection.accountId,
        label: String(connection.identity.email ?? connection.identity.name ?? connection.alias ?? connection.accountId), executorAgentIds: ids }] : [];
    }) : [];
    const selected = accountId ? accounts.filter(account => account.accountId === accountId) : accounts;
    const blocked = (accountId && !relevantConnections.length) || (installation && (!installation.enabled
      || (installation.allowedAgentIds.length && (!principal.agentId || !installation.allowedAgentIds.includes(principal.agentId)))));
    const status: PersonalCapability['status'] = blocked ? 'blocked' : !executors.length ? 'unavailable'
      : selected.length === 1 ? 'ready' : selected.length > 1 ? 'needs_account_selection'
        : relevantConnections.some(connection => connection.status === 'active' && !isExpired(connection)) ? 'blocked'
          : relevantConnections.some(connection => ['expired', 'revoked'].includes(connection.status) || isExpired(connection)) ? 'needs_reauthorization' : 'needs_connection';
    const unavailableReason = toolCapableModelBlocked
      ? 'No specialist Agent currently has an available configured model; check model provider sign-in or credentials'
      : 'No available specialist Agent has the external search, describe and execute tools';
    return { connectorId: candidate.candidateRef, label: candidate.label, capabilities: candidate.capabilities, status,
      executorAgentIds: executors.map(agent => agent.id), executorProfiles, accounts,
      ...(status === 'unavailable' ? { reason: unavailableReason }
        : status === 'blocked' ? { reason: 'Connector or account policy does not allow this request' } : {}) };
  });
}
