import { createHash } from 'node:crypto';

import { getConnectorAccount } from '../storage/sqlite/connector-account-repository.js';
import { getConnectorInstallation } from '../storage/sqlite/connector-repository.js';
import { getSqliteDatabase as db } from '../storage/sqlite/transaction.js';
import { getComposioBackend } from './composio-backends.js';
import { resolveConnectorAccount } from './account-selection.js';
import { connectorIdentityKey } from './connector-identity.js';
import { evaluateConnectorExecutionPolicy } from './policy.js';
import { connectorPrincipalForSession } from './principal.js';

export const fingerprint = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export type EventContext = {
  conversationId: string;
  agent: string;
  transcript: string;
  projectId?: string | null;
};

type Preflight = (agentId: string, principalId: string, connectorId: string, accountId: string) => boolean;
let preflight: Preflight | undefined;
export function installEventPreflight(check: Preflight) {
  preflight = check;
  return () => {
    if (preflight === check) preflight = undefined;
  };
}

export function eventAccounts(ctx: EventContext, toolkit: string) {
  const { principalId, agentId, isLocalOwner } = connectorPrincipalForSession(ctx.conversationId);
  if (!isLocalOwner || agentId !== ctx.agent) return [];
  const connectorId = 'composio-' + toolkit;
  const installation = getConnectorInstallation(connectorId + '-' + principalId);
  if (!installation?.enabled || installation.principalId !== principalId || installation.connectorId !== connectorId)
    return [];
  const { candidates, bindings } = resolveConnectorAccount({
    installation,
    agentId,
    conversationId: ctx.conversationId,
  });
  return candidates.flatMap((connection) => {
    const { accountId, metadata } = connection;
    if (
      !accountId ||
      connection.provider !== 'composio' ||
      (preflight && !preflight(ctx.agent, principalId, connectorId, accountId)) ||
      (bindings.length && !bindings.some((x) => x.accountId === accountId)) ||
      (connection.installationId && connection.installationId !== installation.id) ||
      !connection.providerConnectionId ||
      typeof metadata.providerPrincipalId !== 'string' ||
      !metadata.providerPrincipalId.trim() ||
      (connection.expiresAt && !(Date.parse(connection.expiresAt) > Date.now()))
    )
      return [];
    const account = getConnectorAccount(accountId);
    if (
      !account?.backendId ||
      !getComposioBackend(account.backendId) ||
      account.currentConnectionId !== connection.id ||
      account.principalId !== principalId ||
      account.connectorId !== connectorId ||
      (metadata.backendId && metadata.backendId !== account.backendId)
    )
      return [];
    const identity = connectorIdentityKey(toolkit, connection.identity);
    if (!identity || account.identityKey !== identity) return [];
    const decision = evaluateConnectorExecutionPolicy({
      installation,
      agentId,
      accountId,
      action: { scope: 'read', curated: true },
    });
    if (decision.decision !== 'allowed') return [];
    const epoch = db().prepare('SELECT epoch FROM event_connection_epochs WHERE connection_id=?').get(connection.id);
    const grant = fingerprint(
      principalId,
      connectorId,
      installation.id,
      accountId,
      account.backendId,
      identity,
      connection.id,
      connection.providerConnectionId,
      metadata.providerPrincipalId,
      metadata.authConfigId,
      installation.maxScope,
      installation.confirmationPolicy,
      agentId,
      ...(epoch ? [epoch.epoch] : []),
    );
    const label = [account.label || connection.alias, connection.identity.workspace, identity]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 180);
    return [{ grant, installation, accountId, label, connection, toolkit, backendId: account.backendId }];
  });
}

export type EventAccount = ReturnType<typeof eventAccounts>[number];
export function accountRef(ctx: EventContext, grant: string, expires = Date.now() + 900000) {
  return (
    expires + '.' + fingerprint(ctx.conversationId, ctx.agent, ctx.transcript, ctx.projectId ?? null, grant, expires)
  );
}
export function resolveEventAccount(ctx: EventContext, toolkit: string, ref?: string) {
  const accounts = eventAccounts(ctx, toolkit);
  if (!ref && accounts.length === 1) return accounts[0];
  const expires = Number(ref?.split('.')[0]);
  const account = accounts.find(
    (a) => expires > Date.now() && expires <= Date.now() + 900000 && ref === accountRef(ctx, a.grant, expires),
  );
  if (!account)
    throw new Error('Choose an authorized account using event_sources or reconnect using xopc_require_connection.');
  return account;
}
