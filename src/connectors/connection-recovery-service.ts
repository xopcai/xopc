import { advanceManaged, managedView } from './managed-slack.js';
import { describeCliAction, verifyCliConnection } from './cli/runtime.js';
import { getCliAdapter } from './cli/adapterRegistry.js';
import { randomUUID } from 'node:crypto';
import type { Config } from '../config/schema.js';
import { persistConfigMutation } from '../config/config-mutation.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-repository.js';
import type { SessionInput } from '../storage/sqlite/session-input-repository.js';
import { getSessionInputState } from '../storage/sqlite/session-input-repository.js';
import { cancelConnectionObjective, getActiveConnectionWait, getConnectionWait, hasPendingConnectionMessages, interruptedConnectionMessage, publishConnectionWait, queueConnectionResolution, updateConnectionWait, listConnectionWaitsToCheck, reconcileConnectionWaits } from '../storage/sqlite/connection-wait-repository.js';
import { getConnectorConnection, getConnectorInstallation, listConnectorActionMetadata, listConnectorConnections, upsertConnectorActionMetadata, upsertConnectorInstallation } from '../storage/sqlite/connector-repository.js';
import { capabilityActions, missingConnectionCapabilities } from './connection-capabilities.js';
import { connectionCandidateAlternatives, resolveConnectionCandidate } from './connection-candidates.js';
import { resolveRequestedConnection } from './connection-discovery.js';
import { calendarOAuthConnector, getConnectorDefinition } from './catalog.js';
import { installConnector } from './install.js';
import { getInstalledConnectorDefinition, listConnectorInstances } from './instances.js';
import { getConnectorAccount } from '../storage/sqlite/connector-account-repository.js';
import { canAccessConnectorAccount, currentAccountConnections } from './account-access.js';
import { createLogger } from '../utils/logger.js';
import { getConfiguredComposioAuthConfigs } from './composio.js';
import { currentComposioAction, readComposioActions, scopeForComposioAction } from './composio-actions.js';
import { ComposioSessionsAdapter, createComposioActionSession } from './composio-sessions.js';
import { connectorPrincipalForSession } from './principal.js';
import type { ConnectionNeed, ConnectionNeedView, ConnectionWait, ConnectionWaitSnapshot, ConnectionWaitView } from '@xopcai/gateway-contract';

const log = createLogger('Connectors:Recovery');
const SCOPE_ORDER = { read: 1, write: 2, admin: 3 };
function isTransientConnectionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { status, code } = error as { status?: number; code?: string };
  return code !== 'connector_quota_exceeded' && (status === 429 || status === 503);
}

const INTENT_TTL = 30 * 60_000;
const ATTEMPT_TTL = 10 * 60_000;
export type ConnectionAction = {
  waitId: string; expectedTranscriptId: string; expectedVersion: number; idempotencyKey: string;
  expectedObjectiveRevision?: number;
  confirmUnchangedScope?: boolean;
  action: 'install_complete' | 'connect' | 'reopen' | 'check' | 'skip' | 'cancel' | 'select_account' | 'confirm_scope' | 'replace_source';
  needKey?: string; accountId?: string; candidateRef?: string; instanceId?: string;
};

function isConnectorNeed(need: ConnectionNeed): need is ConnectionNeed & { target: { type: 'connector'; connectorId: string } } {
  return need.target.type === 'connector';
}

/** Authorization lives at click time. Chat history contains only immutable explanations. */
export class ConnectionRecoveryService {
  private readonly busy = new Set<string>();
  private readonly checks = new Map<string, AbortController>();
  private readonly pendingAuthUrls = new Map<string, { url: string; expiresAt: number }>();
  private defaultAdapter?: ComposioSessionsAdapter;
  private timer?: ReturnType<typeof setInterval>;
  private polling = false;
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.poll(); }, 5_000);
    this.timer.unref();
    void this.poll();
  }
  stop(): void {
    clearInterval(this.timer); this.timer = undefined;
    for (const controller of this.checks.values()) controller.abort(new Error('Connection check stopped'));
    this.pendingAuthUrls.clear();
  }
  private sweepPendingAuthUrls(waitId?: string): void {
    const now = Date.now();
    for (const [key, entry] of this.pendingAuthUrls) {
      if (entry.expiresAt <= now || (waitId && key.startsWith(`${waitId}:`))) {
        this.pendingAuthUrls.delete(key);
      }
    }
  }
  async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      this.sweepPendingAuthUrls();
      for (const conversationId of reconcileConnectionWaits()) this.deps.drain(conversationId);
      for (const wait of listConnectionWaitsToCheck()) {
        if (this.busy.has(wait.conversationId) || interruptedConnectionMessage(wait)) continue;
        if (wait.recoveryError === 'check_failed' && Date.now() - (wait.lastCheckedAt ?? 0) < 30_000) continue;
        await this.act(wait.conversationId, { waitId: wait.id, expectedTranscriptId: wait.transcriptId,
          expectedVersion: wait.version, idempotencyKey: randomUUID(), action: 'check',
        }).catch(() => { /* Preserve the wait; network failures never imply authorization loss. */ });
      }
    } finally { this.polling = false; }
  }
  constructor(private readonly deps: {
    getConfig: () => Config;
    saveConfig: (config: Config) => Promise<{ saved: boolean; error?: string }>;
    drain: (conversationId: string) => void;
    adapter?: ComposioSessionsAdapter;
    checkTimeoutMs?: number;
    workspaceForSession?: (conversationId: string) => string;
  }) {}
  private get adapter() {
    if (this.deps.adapter) return this.deps.adapter;
    this.defaultAdapter ??= new ComposioSessionsAdapter();
    return this.defaultAdapter;
  }

  cancelObjective(target: ConnectionWait): void {
    const wait = getConnectionWait(target.id);
    if (!wait || wait.objectiveRevision !== target.objectiveRevision || wait.resolution !== 'cancelled') return;
    this.checks.get(wait.id)?.abort(new Error('Connection objective cancelled'));
  }

  async continueObjective(target: ConnectionWait, idempotencyKey: string): Promise<void> {
    const wait = getConnectionWait(target.id);
    if (!wait || wait.status === 'closed' || wait.objectiveRevision !== target.objectiveRevision
      || wait.transcriptId !== target.transcriptId) return;
    if (wait.status === 'queued') {
      if (!wait.intent || wait.intent.validUntil <= Date.now() || wait.reviewRequired) {
        updateConnectionWait({ ...wait, reviewRequired: false, scopeConfirmedAt: Date.now(),
          intent: { objectiveRevision: wait.objectiveRevision, validUntil: Date.now() + INTENT_TTL } }, wait.version);
        publishConnectionWait(wait.conversationId);
      }
      return;
    }
    if (wait.checking) {
      // Fence the old probe; polling will check the newly confirmed intent without overlapping runs.
      updateConnectionWait({ ...wait, checking: undefined, reviewRequired: false, scopeConfirmedAt: Date.now(),
        intent: { objectiveRevision: wait.objectiveRevision, validUntil: Date.now() + INTENT_TTL } }, wait.version);
      publishConnectionWait(wait.conversationId);
      return;
    }
    await this.act(wait.conversationId, { waitId: wait.id, expectedTranscriptId: wait.transcriptId,
      expectedVersion: wait.version, idempotencyKey, action: 'confirm_scope' });
  }

  private markChecking(wait: ConnectionWait, phase: 'connection' | 'tools'): ConnectionWait {
    const next = updateConnectionWait({ ...wait, checking: { phase, startedAt: Date.now() }, recoveryError: undefined }, wait.version);
    publishConnectionWait(wait.conversationId);
    return next;
  }

  /** Readiness checks never execute the objective; late results cannot advance a newer wait. */
  private async boundedCheck<T>(waitId: string, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    this.checks.set(waitId, controller);
    const timeout = setTimeout(() => controller.abort(new Error('Connection check timed out. The objective is preserved.')), this.deps.checkTimeoutMs ?? 30_000);
    timeout.unref();
    let onAbort: () => void = () => {};
    try {
      return await Promise.race([operation(controller.signal), new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(controller.signal.reason);
        controller.signal.addEventListener('abort', onAbort, { once: true });
        if (controller.signal.aborted) onAbort();
      })]);
    } finally {
      clearTimeout(timeout);
      controller.signal.removeEventListener('abort', onAbort);
      if (this.checks.get(waitId) === controller) this.checks.delete(waitId);
    }
  }

  snapshot(conversationId: string): ConnectionWaitSnapshot {
    if (!connectorPrincipalForSession(conversationId).isLocalOwner) throw new Error('This connection belongs to another principal.');
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId);
    if (!transcriptId) throw new Error('SESSION_CHANGED');
    const wait = getActiveConnectionWait(conversationId);
    return { transcriptId, revision: getSessionInputState(conversationId).revision, wait: wait ? this.view(wait) : null };
  }

  // Installation proves package identity only. OAuth and tool readiness still need verification.
  private installedNeed(need: ConnectionNeed): ConnectionNeed {
    const target = need.target;
    if (target.type !== 'store-connector' || need.sourceChoices?.length) return need;
    const config = this.deps.getConfig();
    const instance = listConnectorInstances(config).find(item => item.connectorId === target.connectorId);
    const definition = instance && getInstalledConnectorDefinition(config, instance.instanceId);
    if (definition?.runtime.type !== 'composio' || definition.runtime.role !== 'toolkit'
      || definition.provenance?.packageName !== target.packageName || definition.provenance.sha256 !== target.sha256
      || definition.version !== target.version) return need;
    return { ...resolveConnectionCandidate(target.connectorId, config), key: need.key,
      accountSelector: need.accountSelector, accountId: need.accountId };
  }

  private view(wait: ConnectionWait, verifiedIds?: Set<string>): ConnectionWaitView {
    const needs: ConnectionNeedView[] = wait.needs.map(input => {
      const need = this.installedNeed(input);
      if (need.managed) return managedView(need);
      if (need.sourceChoices?.length) return { ...need, phase: 'blocked', accounts: [], authorizationMode: 'desktop' };
      if (need.target.type === 'store-connector') {
        const target = need.target;
        const instance = listConnectorInstances(this.deps.getConfig()).find(item => item.connectorId === target.connectorId);
        const definition = instance ? getInstalledConnectorDefinition(this.deps.getConfig(), instance.instanceId) : undefined;
        const digestMatches = definition?.provenance?.packageName === target.packageName
          && definition.provenance.sha256 === target.sha256
          && definition.version === target.version;
        const unhealthy = instance && (
          !instance.enabled
          || ['failed', 'disabled', 'not_configured', 'unauthorized', 'degraded'].includes(instance.status)
          || ['missing', 'expired', 'unauthorized'].includes(instance.authStatus ?? '')
        );
        const phase = !instance ? 'install' : !digestMatches || unhealthy ? 'blocked' : 'ready';
        return {
          ...need,
          authorizationMode: 'desktop',
          ...(instance ? { connectionId: instance.instanceId } : {}),
          phase,
          accounts: [],
          alternatives: phase === 'install' && target.packageName === 'google-calendar'
            && target.connectorId === 'google-calendar' && need.capabilities.includes('auth.apiKey')
            && getConnectorDefinition(calendarOAuthConnector.id, this.deps.getConfig()) === calendarOAuthConnector
            ? [{ candidateRef: calendarOAuthConnector.id, label: calendarOAuthConnector.displayName }] : [],
          ...(phase === 'blocked' ? { reason: !digestMatches
            ? 'The installed Connector does not match the reviewed Store package.'
            : 'Connector setup is incomplete. Review its settings and try again.' } : {}),
        };
      }
      const id = need.target.connectorId;
      const instance = listConnectorInstances(this.deps.getConfig()).find(instance => instance.connectorId === id);
      const definition = (instance ? getInstalledConnectorDefinition(this.deps.getConfig(), instance.instanceId) : undefined) ?? getConnectorDefinition(id, this.deps.getConfig());
      const authorizationMode = definition?.runtime.type === 'composio' && definition.runtime.role === 'toolkit' ? 'browser' : 'desktop';
      const installation = getConnectorInstallation(`${id}-${wait.principalId}`);
      const cli = instance?.materialized.type === 'cli' ? getCliAdapter(instance.materialized.adapterId) : undefined;
      const explicitActions = need.capabilities.filter(capability => /^[A-Z0-9]+_/.test(capability));
      const cached = !cli && explicitActions.length ? listConnectorActionMetadata(id) : [];
      const requiredScope = Math.max(1, ...(cli ? need.capabilities : explicitActions).map(capability => {
        if (cli) return SCOPE_ORDER[cli.curatedActions[capability] ?? 'read'];
        const stored = cached.find(action => action.actionId === capability);
        if (stored) return SCOPE_ORDER[currentComposioAction(stored).scope];
        const runtime = definition?.runtime;
        const toolkit = runtime?.type === 'composio' && runtime.role === 'toolkit' ? runtime.toolkit : undefined;
        const risk = scopeForComposioAction(capability, [], toolkit);
        return SCOPE_ORDER[risk.curated ? risk.scope : 'read'];
      }));
      const scopeBlocked = requiredScope > SCOPE_ORDER[installation?.maxScope ?? 'read'];
      const all = listConnectorConnections({ principalId: wait.principalId, connectorId: id });
      const requested = need.accountId ? all.find(connection => connection.accountId === need.accountId) : undefined;
      const blocked = scopeBlocked || instance?.enabled === false || installation?.enabled === false
        || installation?.selectedAccountIds?.length === 0
        || Boolean(installation && requested && !canAccessConnectorAccount(requested, installation, wait.agentId))
        || Boolean(installation?.allowedAgentIds.length && !installation.allowedAgentIds.includes(wait.agentId));
      const eligible = all.filter(connection => connection.status === 'active'
        && (!installation || canAccessConnectorAccount(connection, installation, wait.agentId))
        && (!verifiedIds || verifiedIds.has(connection.id))
        && (!need.accountId || connection.accountId === need.accountId)
        && (installation?.selectedAccountIds == null || Boolean(connection.accountId && installation.selectedAccountIds.includes(connection.accountId))));
      const byAccount = new Map<string, (typeof eligible)[number]>();
      for (const connection of eligible) {
        const key = connection.accountId ?? connection.id;
        const previous = byAccount.get(key);
        const preferredId = need.connectionId
          ?? eligible.find(item => item.providerConnectionId === need.attempt?.connectionId)?.id
          ?? (connection.accountId ? getConnectorAccount(connection.accountId)?.currentConnectionId : undefined);
        if (!previous || connection.id === preferredId
          || (previous.id !== preferredId && connection.updatedAt > previous.updatedAt)) byAccount.set(key, connection);
      }
      const active = [...byAccount.values()];
      const selected = !verifiedIds && need.unavailable ? undefined : need.attempt ? active.find(connection => connection.providerConnectionId === need.attempt?.connectionId)
        : need.accountId ? active.find(connection => connection.accountId === need.accountId)
          : need.connectionId ? active.find(connection => connection.id === need.connectionId)
          : active.length === 1 && !need.accountSelector ? active[0] : undefined;
      const phase = blocked || (selected && need.capabilityError) ? 'blocked' : selected ? 'ready'
        : need.attempt && need.attempt.expiresAt > Date.now() ? 'authorizing'
          : active.length > 1 || (need.accountSelector && active.length > 0 && !need.connectionId) ? 'choose_account'
            : need.unavailable || all.some(connection => ['expired', 'revoked', 'failed'].includes(connection.status)) ? 'reconnect' : 'connect';
      const alternatives = connectionCandidateAlternatives(id, need.capabilities, this.deps.getConfig());
      return { ...need, authorizationMode, alternatives, accountId: selected?.accountId ?? need.accountId, connectionId: selected?.id ?? need.connectionId, phase,
        accounts: active.map(connection => ({ id: connection.accountId!,
          label: [...new Set([getConnectorAccount(connection.accountId!)?.label, connection.identity.workspace,
            connection.identity.email ?? connection.identity.username ?? connection.identity.displayName ?? connection.identity.name ?? connection.accountId]
            .filter(Boolean))].join(' · ') })),
        ...(need.capabilityError && selected ? { reason: need.capabilityError } : {}),
        ...(blocked ? { reason: scopeBlocked ? 'This action needs broader permissions. Review connector permissions in settings.' : 'This app is disabled or unavailable to the current agent. Review connector settings.' } : {}),
      };
    });
    const ready = needs.every(need => need.phase === 'ready');
    // A delayed objective is reviewed in its original context, including relative time expressions.
    const review = wait.reviewRequired || (Date.now() - wait.createdAt > INTENT_TTL && !wait.scopeConfirmedAt);
    const { intent: _intent, checkpoint: _checkpoint, ...visible } = wait;
    const runtime = getSessionInputState(wait.conversationId);
    const blockedInput = interruptedConnectionMessage(wait);
    const deferred = wait.status === 'open' && ready && !review && !wait.checking && !wait.recoveryError
      && Boolean(wait.intent && wait.intent.validUntil > Date.now()) && hasPendingConnectionMessages(wait);
    return { ...visible, needs, timeRange: wait.checkpoint.timeRange,
      phase: wait.status === 'queued' || deferred ? 'queued' : wait.checking || wait.recoveryError ? 'needs_connection'
        : ready ? review ? 'review_scope' : 'ready' : 'needs_connection',
      recoveryStage: wait.checking ? wait.checking.phase === 'connection' ? 'checking_connection' : 'checking_tools'
        : wait.status === 'queued' || deferred ? 'queued' : undefined,
      queueBlocked: deferred || (wait.status === 'queued' && Boolean(runtime.activeInputId && runtime.activeInputId !== wait.queuedInputId)),
      ...(blockedInput ? { blockedInputId: blockedInput.id, queueBlocked: true } : {}),
    };
  }

  private async ensureInstallation(wait: ConnectionWait, connectorId: string): Promise<void> {
    const config = this.deps.getConfig();
    const instance = listConnectorInstances(config).find(item => item.connectorId === connectorId);
    const installationId = `${connectorId}-${wait.principalId}`;
    const installation = getConnectorInstallation(installationId);
    if (instance?.enabled === false || installation?.enabled === false
      || (installation?.allowedAgentIds.length && !installation.allowedAgentIds.includes(wait.agentId))) {
      throw new Error('Connector policy blocks this connection.');
    }
    if (!instance) await persistConfigMutation({ config, mutate: () => installConnector(config, connectorId, {}), save: () => this.deps.saveConfig(config) });
    if (!installation) upsertConnectorInstallation({
      id: installationId, connectorId, principalId: wait.principalId, enabled: true,
      allowedAgentIds: [], maxScope: 'read', confirmationPolicy: 'writes', selectedAccountIds: null,
    });
  }

  private async checkCapabilities(wait: ConnectionWait, verified: Set<string>, signal: AbortSignal, action?: ConnectionAction): Promise<ConnectionWait['needs']> {
    const views = this.view({ ...wait, needs: wait.needs.map(need => ({ ...need, capabilityError: undefined })) }, verified).needs;
    return Promise.all(wait.needs.map(async need => {
      if (need.managed) {
        const input = action?.action === 'select_account' && need.key === action.needKey
          ? action : { action: 'check', idempotencyKey: wait.id };
        return (await advanceManaged(this.deps.getConfig(), need, input, signal)).need;
      }
      if (need.target.type !== 'connector') return need;
      if (views.find(view => view.key === need.key)?.phase !== 'ready') return { ...need, capabilityError: undefined };
      try {
        const id = need.target.connectorId;
        const instance = listConnectorInstances(this.deps.getConfig()).find(instance => instance.connectorId === id && instance.enabled);
        if (!instance) throw new Error('Connector setup is unavailable');
        const definition = getInstalledConnectorDefinition(this.deps.getConfig(), instance.instanceId) ?? getConnectorDefinition(id, this.deps.getConfig());
        if (definition?.runtime.type === 'cli') {
          const selected = views.find(view => view.key === need.key);
          const connection = selected?.connectionId ? getConnectorConnection(selected.connectionId) : undefined;
          if (!connection || typeof connection.metadata.runtimeInstanceId !== 'string') throw new Error('CLI account is unavailable.');
          for (const capability of need.capabilities) await describeCliAction(this.deps.getConfig(), connection.metadata.runtimeInstanceId, connection, capability);
          return { ...need, capabilityError: undefined };
        }
        if (definition?.runtime.type !== 'composio' || definition.runtime.role !== 'toolkit') throw new Error('Unsupported connector');
        const toolkit = definition.runtime.toolkit;
        const selected = views.find(view => view.key === need.key);
        const connection = selected?.connectionId ? getConnectorConnection(selected.connectionId) : undefined;
        if (!connection) throw new Error('Composio account is unavailable.');
        const session = await createComposioActionSession(this.adapter, { principalId: wait.principalId, toolkit, connection });
        const result = await session.search({ query: `${toolkit} ${need.capabilities.join(' ')} ${capabilityActions(need).flat().join(' ')}`, toolkits: [toolkit] });
        const contracts = readComposioActions(result, id, toolkit);
        const maxScope = getConnectorInstallation(`${id}-${wait.principalId}`)?.maxScope ?? 'read';
        const actions = new Set(contracts.filter(({ metadata }) => SCOPE_ORDER[metadata.scope] <= SCOPE_ORDER[maxScope])
          .map(({ metadata }) => metadata.actionId));
        for (const { metadata } of contracts) upsertConnectorActionMetadata(metadata);
        const missing = missingConnectionCapabilities(need, actions);
        if (missing.length) log.warn({ conversationId: wait.conversationId, connectorId: id, missingCapabilities: missing }, 'Connected app lacks required tool contracts');
        return { ...need, capabilityError: missing.length
          ? `${need.label} is connected, but the required tools are unavailable. Retry the tool check; reconnecting will not fix this.` : undefined };
      } catch (err) {
        if (isTransientConnectionError(err)) throw err;
        log.warn({ err, conversationId: wait.conversationId, connectorId: need.target.connectorId }, 'Connected app capability check failed');
        return { ...need, capabilityError: `${need.label} is connected, but its tools could not be checked. Retry the tool check.` };
      }
    }));
  }

  private async syncConnections(wait: ConnectionWait, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const config = this.deps.getConfig();
    const instances = listConnectorInstances(config);
    const cliIds = new Set(instances.filter(item => item.materialized.type === 'cli').map(item => item.connectorId));
    const connectorNeeds = wait.needs.filter(isConnectorNeed).filter(need => !need.managed);
    const fresh = connectorNeeds.some(need => !cliIds.has(need.target.connectorId))
      ? await this.adapter.syncConnections({ principalId: wait.principalId,
        ...(connectorNeeds.every(need => need.attempt?.connectionId || need.connectionId)
          ? { onlyConnectionIds: connectorNeeds.map(need => need.attempt?.connectionId
            ? listConnectorConnections({ principalId: wait.principalId, connectorId: need.target.connectorId })
              .find(item => item.providerConnectionId === need.attempt?.connectionId)?.id ?? ''
            : need.connectionId!) } : {}),
      }) : [];
    for (const connection of currentAccountConnections(listConnectorConnections({ principalId: wait.principalId }))) {
      signal?.throwIfAborted();
      if (connection.provider !== 'cli' || !connectorNeeds.some(need => need.target.connectorId === connection.connectorId)) continue;
      const policy = getConnectorInstallation(`${connection.connectorId}-${wait.principalId}`);
      if (!policy || !canAccessConnectorAccount(connection, policy, wait.agentId)) continue;
      const instanceId = connection.metadata.runtimeInstanceId;
      if (typeof instanceId !== 'string' || !instances.some(item => item.instanceId === instanceId && item.enabled)) continue;
      await verifyCliConnection(config, instanceId, connection, signal);
      fresh.push(connection);
    }
    return fresh;
  }

  async preflight(input: SessionInput): Promise<boolean> {
    if (input.kind !== 'connection_resume') return true;
    let wait = input.payload ? getConnectionWait(input.payload.waitId) : undefined;
    if (!wait || wait.status !== 'queued' || wait.queuedInputId !== input.id
      || wait.objectiveRevision !== input.payload?.objectiveRevision
      || wait.transcriptId !== readCurrentTranscriptId(getSqliteDatabase(), input.conversationId)) return false;
    if (wait.resolution === 'skipped') return true;
    let checkFailed = false;
    let reviewRequired = false;
    try {
      wait = this.markChecking(wait, 'connection');
      const fresh = await this.boundedCheck(wait.id, (signal) => this.syncConnections(wait!, signal));
      if (getConnectionWait(wait.id)?.version !== wait.version) return false;
      wait = this.markChecking(wait, 'tools');
      const verified = new Set(fresh.filter(item => item.status === 'active').map(item => item.id));
      wait.needs = wait.needs.map(need => isConnectorNeed(need) && !need.managed ? { ...need, unavailable: !fresh.some(item => item.id === need.connectionId && item.status === 'active') } : need);
      wait.needs = await this.boundedCheck(wait.id, signal => this.checkCapabilities(wait!, verified, signal));
      const checkedNeeds = this.view(wait, verified).needs;
      const ready = checkedNeeds.every(need => need.phase === 'ready');
      const latest = getConnectionWait(wait.id);
      if (latest?.version !== wait.version) return false;
      if (hasPendingConnectionMessages(wait, true)) {
        updateConnectionWait({ ...wait, checking: undefined, lastCheckedAt: Date.now() }, wait.version);
        return true;
      }
      if (ready && wait.intent && wait.intent.validUntil > Date.now() && wait.intent.objectiveRevision === wait.objectiveRevision) {
        updateConnectionWait({ ...wait, checking: undefined, lastCheckedAt: Date.now() }, wait.version);
        return true;
      }
      reviewRequired = ready;
    } catch (err) {
      checkFailed = true;
      if (getConnectionWait(wait.id)?.version === wait.version) {
        log.warn({ err, conversationId: input.conversationId, waitId: wait.id, phase: 'resume_preflight' }, 'Connection recovery check failed; objective preserved');
      }
      // A failed readiness check preserves the objective for an explicit retry.
    }
    const latest = getConnectionWait(wait.id);
    if (latest?.version === wait.version) {
      updateConnectionWait({ ...wait, status: 'open', intent: undefined, queuedInputId: undefined,
        checking: undefined, lastCheckedAt: Date.now(), recoveryError: checkFailed ? 'check_failed' : undefined,
        reviewRequired: reviewRequired || wait.reviewRequired, objectiveRevision: wait.objectiveRevision + 1 }, wait.version);
      publishConnectionWait(input.conversationId);
    }
    return false;
  }

  async act(conversationId: string, action: ConnectionAction): Promise<{ snapshot: ConnectionWaitSnapshot; authorizationUrl?: string }> {
    const ownsLock = !this.busy.has(conversationId);
    if (!ownsLock && !['cancel', 'skip', 'replace_source'].includes(action.action)) throw new Error('WAIT_CHANGED');
    if (ownsLock) this.busy.add(conversationId);
    try {
      const snapshot = this.snapshot(conversationId);
      let wait = getConnectionWait(action.waitId);
      if (!wait || wait.conversationId !== conversationId || wait.principalId !== 'local-owner'
        || wait.transcriptId !== action.expectedTranscriptId || snapshot.transcriptId !== action.expectedTranscriptId) throw new Error('SESSION_CHANGED');
      if ((wait.status !== 'open' || !wait.checking) && wait.lastAction?.key === action.idempotencyKey && wait.lastAction.action === action.action) return { snapshot };
      const matchesTarget = action.action === 'cancel' && action.expectedObjectiveRevision !== undefined
        ? wait.objectiveRevision === action.expectedObjectiveRevision : wait.version === action.expectedVersion;
      if ((wait.status !== 'open' && !(action.action === 'cancel' && wait.status === 'queued')) || !matchesTarget) throw new Error('WAIT_CHANGED');
      const choice = wait.needs.find(need => need.sourceChoices?.length);
      if (choice && !['cancel', 'skip', 'replace_source'].includes(action.action)) throw new Error('Choose an app first.');
      if (action.action !== 'install_complete') wait = { ...wait, needs: wait.needs.map(need => this.installedNeed(need)) };
      wait = { ...wait, lastAction: { key: action.idempotencyKey, action: action.action } };
      const managed = wait.needs.find(item => item.key === action.needKey && item.managed);
      if (managed && (action.action === 'connect' || action.action === 'reopen')) {
        const result = await this.boundedCheck(wait.id, signal => advanceManaged(this.deps.getConfig(), managed, action, signal));
        if (getConnectionWait(wait.id)?.version !== wait.version) throw new Error('WAIT_CHANGED');
        updateConnectionWait({ ...wait, recoveryError: undefined, checking: undefined,
          intent: { objectiveRevision: wait.objectiveRevision, validUntil: Date.now() + INTENT_TTL },
          needs: wait.needs.map(item => item.key === managed.key ? result.need : item) }, wait.version);
        publishConnectionWait(conversationId);
        return { snapshot: this.snapshot(conversationId), authorizationUrl: result.authorizationUrl };
      }
      if (action.action === 'cancel' || action.action === 'skip') {
        for (const item of wait.needs) {
          if (item.managed && item.attempt) void advanceManaged(this.deps.getConfig(), item, action).catch(() => {});
        }
      }
      if (action.action === 'cancel') {
        const cancelled = wait;
        runSqliteWriteTransaction(() => {
          updateConnectionWait(cancelled, cancelled.version);
          cancelConnectionObjective(conversationId);
        });
        this.checks.get(wait.id)?.abort(new Error('Connection objective cancelled'));
        this.sweepPendingAuthUrls(wait.id);
      } else if (action.action === 'replace_source') {
        const need = wait.needs.find(need => need.key === action.needKey);
        if (need?.sourceChoices?.length) {
          const selected = need.sourceChoices.find(item => item.candidateRef === action.candidateRef);
          if (!selected) throw new Error('Unsupported replacement.');
          const replacement = await resolveRequestedConnection(selected.candidateRef, this.deps.getConfig());
          updateConnectionWait({ ...wait, summary: `${wait.summary}\nSelected app: ${replacement.label}.`,
            needs: wait.needs.map(item => item.key === need.key ? replacement : item),
            objectiveRevision: wait.objectiveRevision + 1, intent: undefined }, wait.version);
          publishConnectionWait(conversationId);
          return { snapshot: this.snapshot(conversationId) };
        }
        if (!need || !this.view(wait).needs.find(item => item.key === need.key)?.alternatives?.some(item => item.candidateRef === action.candidateRef)) throw new Error('Unsupported replacement.');
        const baseReplacement = resolveConnectionCandidate(action.candidateRef!, this.deps.getConfig());
        const hasDomainOverlap = need.capabilities.some(cap => baseReplacement.capabilities.includes(cap));
        const replacement = hasDomainOverlap || need.capabilities.length === 0 || need.target.type === 'store-connector'
          ? baseReplacement
          : { ...baseReplacement, capabilities: ['tools'] };
        this.checks.get(wait.id)?.abort(new Error('Connection source replaced'));
        this.sweepPendingAuthUrls(wait.id);
        updateConnectionWait({ ...wait, summary: `${wait.summary}\nUse ${replacement.label} instead of ${need.label}, as confirmed by the user.`,
          needs: wait.needs.map(item => item.key === need.key ? replacement : item),
          objectiveRevision: wait.objectiveRevision + 1, intent: undefined,
        }, wait.version);
      } else if (action.action === 'skip') {
        this.sweepPendingAuthUrls(wait.id);
        queueConnectionResolution({ ...wait, intent: undefined }, 'skipped');
        this.deps.drain(conversationId);
      } else if (action.action === 'install_complete') {
        const need = wait.needs.find(need => need.key === action.needKey);
        if (!need || need.target.type !== 'store-connector' || !action.instanceId) {
          throw new Error('Unknown Store Connector installation.');
        }
        const instance = listConnectorInstances(this.deps.getConfig()).find(item => item.instanceId === action.instanceId);
        const definition = instance ? getInstalledConnectorDefinition(this.deps.getConfig(), instance.instanceId) : undefined;
        if (!instance || instance.connectorId !== need.target.connectorId || !instance.enabled
          || definition?.provenance?.packageName !== need.target.packageName
          || definition.provenance.sha256 !== need.target.sha256
          || definition.version !== need.target.version) {
          throw new Error('The installed Connector does not match the reviewed package.');
        }
        const installed = this.installedNeed(need);
        if (installed.target.type === 'connector') {
          const bound = action.accountId && listConnectorConnections({ principalId: wait.principalId, connectorId: installed.target.connectorId })
            .find(connection => connection.accountId === action.accountId && connection.status === 'active');
          if (action.accountId && !bound) throw new Error('Account is unavailable.');
          wait = updateConnectionWait({ ...wait, checking: undefined, recoveryError: undefined,
            needs: wait.needs.map(item => item.key === need.key ? { ...installed,
              ...(bound ? { accountId: bound.accountId, connectionId: bound.id } : {}) } : item),
            intent: bound ? { objectiveRevision: wait.objectiveRevision, validUntil: Date.now() + INTENT_TTL } : undefined,
          }, wait.version);
          publishConnectionWait(conversationId);
          return { snapshot: this.snapshot(conversationId) };
        }
        if (['failed', 'disabled', 'not_configured', 'unauthorized', 'degraded'].includes(instance.status)
          || ['missing', 'expired', 'unauthorized'].includes(instance.authStatus ?? '')) {
          throw new Error('Connector setup is incomplete. Finish setup before continuing.');
        }
        wait = updateConnectionWait({ ...wait, needs: wait.needs.map(item => item.key === need.key
          ? { ...item, connectionId: instance.instanceId, unavailable: false, capabilityError: undefined }
          : item), checking: undefined, recoveryError: undefined,
          intent: { objectiveRevision: wait.objectiveRevision, validUntil: Date.now() + INTENT_TTL } }, wait.version);
        const view = this.view(wait);
        if (view.phase === 'ready' && view.needs.every(item => item.target.type === 'store-connector')) {
          queueConnectionResolution({ ...wait, needs: view.needs.map(({ phase: _phase, accounts: _accounts, reason: _reason, alternatives: _alternatives, ...item }) => item) }, 'continued');
          log.info({ conversationId, waitId: wait.id, objectiveRevision: wait.objectiveRevision, phase: 'resume_queued' }, 'Connector installation continuation queued');
          this.deps.drain(conversationId);
        }
      } else if (action.action === 'connect' || action.action === 'reopen') {
        const need = wait.needs.find(need => need.key === action.needKey);
        if (!need) throw new Error('Unknown connection requirement.');
        if (action.action === 'reopen' && need.target.type === 'connector' && need.attempt && need.attempt.expiresAt > Date.now()) {
          const cached = this.pendingAuthUrls.get(`${wait.id}:${need.key}:${need.attempt.id}`);
          if (cached && cached.expiresAt > Date.now()) {
            return { snapshot: this.snapshot(conversationId), authorizationUrl: cached.url };
          }
        }
        if (this.view(wait).needs.find(item => item.key === need.key)?.phase === 'blocked') throw new Error('Connector policy blocks this connection.');
        if (need.target.type !== 'connector') throw new Error('Unsupported connector.');
        const id = need.target.connectorId;
        const instance = listConnectorInstances(this.deps.getConfig()).find(item => item.connectorId === id);
        const definition = (instance ? getInstalledConnectorDefinition(this.deps.getConfig(), instance.instanceId) : undefined) ?? getConnectorDefinition(id, this.deps.getConfig());
        if (definition?.runtime.type === 'cli') {
          updateConnectionWait({ ...wait, intent: { objectiveRevision: wait.objectiveRevision, validUntil: Date.now() + INTENT_TTL } }, wait.version);
          publishConnectionWait(conversationId);
          return { snapshot: this.snapshot(conversationId), authorizationUrl: `/#/connectors?connector=${encodeURIComponent(id)}` };
        }
        if (definition?.runtime.type !== 'composio' || definition.runtime.role !== 'toolkit') throw new Error('Unsupported connector.');
        // Commit the attempt before leaving the process; late results cannot change a newer wait.
        const attemptId = randomUUID();
        wait = updateConnectionWait({ ...wait,
          intent: { objectiveRevision: wait.objectiveRevision, validUntil: Date.now() + INTENT_TTL },
          needs: wait.needs.map(item => item.key === need.key ? { ...item, attempt: { id: attemptId, expiresAt: Date.now() + ATTEMPT_TTL } } : item),
        }, wait.version);
        publishConnectionWait(conversationId);
        const config = this.deps.getConfig();
        await this.ensureInstallation(wait, id);
        const installationId = `${id}-${wait.principalId}`;
        const auth = await this.adapter.authorize({ principalId: wait.principalId, toolkit: definition.runtime.toolkit,
          expectedAccountId: need.accountId,
          backendId: need.accountId ? getConnectorAccount(need.accountId)?.backendId : undefined,
          installationId, authConfigId: getConfiguredComposioAuthConfigs(config, [definition.runtime.toolkit])?.[definition.runtime.toolkit] });
        const latest = getConnectionWait(wait.id);
        if (!latest || latest.version !== wait.version || latest.status !== 'open') throw new Error('WAIT_CHANGED');
        const attemptExpiresAt = Date.now() + ATTEMPT_TTL;
        updateConnectionWait({ ...wait, needs: wait.needs.map(item => item.key === need.key ? {
          ...item, attempt: { id: attemptId, connectionId: auth.connectionId, expiresAt: attemptExpiresAt },
        } : item) }, wait.version);
        if (auth.connectUrl) {
          this.pendingAuthUrls.set(`${wait.id}:${need.key}:${attemptId}`, { url: auth.connectUrl, expiresAt: attemptExpiresAt });
        }
        publishConnectionWait(conversationId);
        log.info({ conversationId, waitId: wait.id, objectiveRevision: wait.objectiveRevision, phase: 'authorization_started' }, 'Connection authorization started');
        return { snapshot: this.snapshot(conversationId), authorizationUrl: auth.connectUrl };
      } else {
        if (action.action === 'select_account' && !managed) {
          const need = this.view(wait).needs.find(item => item.key === action.needKey);
          const connection = need?.target.type === 'connector'
            ? currentAccountConnections(listConnectorConnections({ principalId: wait.principalId, connectorId: need.target.connectorId }))
              .find(item => item.accountId === action.accountId) : undefined;
          if (!connection || !need?.accounts.some(item => item.id === connection.accountId)) throw new Error('Account is unavailable.');
          wait = { ...wait, needs: wait.needs.map(item => item.key === need.key
            ? { ...item, accountId: connection.accountId, connectionId: connection.id, attempt: undefined } : item),
            intent: { objectiveRevision: wait.objectiveRevision, validUntil: Date.now() + INTENT_TTL } };
        }
        // Remote errors remain errors. A failed network check is not a revoked authorization.
        wait = this.markChecking(wait, 'connection');
        const fresh = await this.boundedCheck(wait.id, (signal) => this.syncConnections(wait!, signal));
        const verified = new Set(fresh.filter(item => item.status === 'active').map(item => item.id));
        const currentAccounts = currentAccountConnections(fresh);
        const latest = getConnectionWait(wait.id);
        if (!latest || latest.version !== wait.version || latest.status !== 'open') throw new Error('WAIT_CHANGED');
        const currentNeeds = this.view(wait).needs;
        let needs: ConnectionWait['needs'] = wait.needs.map(need => {
          if (need.managed) return need;
          if (need.target.type === 'store-connector') {
            const selected = currentNeeds.find(item => item.key === need.key);
            return selected?.phase === 'ready'
              ? { ...need, connectionId: selected.connectionId, unavailable: false, capabilityError: undefined }
              : need;
          }
          const id = need.target.connectorId;
          const authorized = fresh.find(item => item.providerConnectionId === need.attempt?.connectionId && item.status === 'active'
            && item.connectorId === id && (!need.accountId || item.accountId === need.accountId))
            ?? (action.confirmUnchangedScope && need.accountId
              ? currentAccounts.find(item => item.connectorId === id && item.accountId === need.accountId) : undefined);
          return authorized ? { ...need, unavailable: false, ...(need.accountSelector && !need.accountId ? {} : { connectionId: authorized.id, accountId: authorized.accountId }), attempt: undefined }
            : { ...need, unavailable: !fresh.some(item => item.connectorId === id && item.status === 'active'
              && (!need.connectionId || item.id === need.connectionId) && (!need.accountId || item.accountId === need.accountId)) };
        });
        if (action.action === 'select_account' && !managed) {
          const need = needs.find(item => item.key === action.needKey);
          if (!need || need.target.type !== 'connector') throw new Error('Account selection is unavailable.');
          const id = need.target.connectorId;
          const connection = currentAccountConnections(fresh).find(item => item.accountId === action.accountId && item.connectorId === id);
          if (!connection || !this.view(wait, verified).needs.find(item => item.key === need.key)?.accounts.some(item => item.id === connection.accountId)) throw new Error('Account is unavailable.');
          needs = needs.map(item => item.key === need.key ? { ...item, connectionId: connection.id, accountId: connection.accountId, unavailable: false, attempt: undefined } : item);
        }
        for (const selected of this.view({ ...wait, needs }, verified).needs) {
          if (!selected.managed && selected.target.type === 'connector' && (selected.phase === 'ready' || (selected.capabilityError && selected.connectionId))) {
            await this.ensureInstallation(wait, selected.target.connectorId);
          }
        }
        wait = this.markChecking({ ...wait, needs }, 'tools');
        needs = await this.boundedCheck(wait.id, signal => this.checkCapabilities({ ...wait!, needs }, verified, signal, action));
        if (getConnectionWait(wait.id)?.version !== wait.version) throw new Error('WAIT_CHANGED');
        const scope = action.action === 'confirm_scope' || (action.confirmUnchangedScope && !wait.reviewRequired)
          ? { scopeConfirmedAt: Date.now(), reviewRequired: false } : {};
        const readinessPhase = this.view({ ...wait, ...scope, needs, checking: undefined, recoveryError: undefined }, verified).phase;
        const readyWithoutReview = readinessPhase === 'ready';
        const waitingForClick = needs.some(need => need.managed && need.managed.stage !== 'ready')
          && !needs.some(need => need.attempt && need.managed?.stage !== 'confirm');
        wait = updateConnectionWait({ ...wait, needs,
          checking: undefined, lastCheckedAt: Date.now(), recoveryError: undefined,
          ...scope,
          ...(waitingForClick || needs.some(need => need.capabilityError) || (readinessPhase === 'review_scope' && action.action !== 'confirm_scope') ? { intent: undefined }
            : readyWithoutReview || action.action === 'confirm_scope'
              ? { intent: { objectiveRevision: wait.objectiveRevision, validUntil: Date.now() + INTENT_TTL } }
              : {}),
        }, wait.version);
        const view = this.view(wait, verified);
        const canResume = view.phase === 'ready' && wait.intent?.objectiveRevision === wait.objectiveRevision && wait.intent.validUntil > Date.now();
        if (canResume) {
          wait = queueConnectionResolution({ ...wait, needs: view.needs.map(({ phase: _phase, accounts: _accounts, reason: _reason, alternatives: _alternatives, ...need }) => need) }, 'continued');
          log.info({ conversationId, waitId: wait.id, objectiveRevision: wait.objectiveRevision, phase: 'resume_queued' }, 'Connection continuation queued');
          this.deps.drain(conversationId);
        }
      }
      publishConnectionWait(conversationId);
      return { snapshot: this.snapshot(conversationId) };
    } catch (error) {
      const wait = getActiveConnectionWait(conversationId);
      if (ownsLock && wait?.status === 'open' && wait.lastAction?.key === action.idempotencyKey) {
        if (wait.checking) log.warn({ err: error, conversationId, waitId: wait.id, phase: wait.checking.phase }, 'Connection check failed; objective preserved');
        updateConnectionWait({ ...wait, lastAction: undefined,
          ...(wait.checking ? { checking: undefined, lastCheckedAt: Date.now(), recoveryError: 'check_failed' as const, intent: isTransientConnectionError(error) ? wait.intent : undefined } : {}),
          ...((action.action === 'connect' || action.action === 'reopen') ? { intent: undefined,
            needs: wait.needs.map(need => need.key === action.needKey ? { ...need, attempt: undefined } : need) } : {}),
        }, wait.version);
        publishConnectionWait(conversationId);
      }
      throw error;
    } finally { if (ownsLock) this.busy.delete(conversationId); }
  }
}
