import { ConnectedKnowledgePipeline } from '../../knowledge/connected-knowledge-pipeline.js';
import type { Config } from '../../config/schema.js';
import {
  getSqliteDatabase,
  claimNextConnectorLearningJob,
  enqueueConnectorLearningJob,
  listConnectorConnections,
  listConnectorLearningJobs,
  getConnectorAccount,
  getConnectorInstallation,
  getConnectorSyncPolicyForConnection,
  recoverStaleConnectorLearningJobs,
  reconcileConnectorAccount,
  setConnectorLearningPaused,
  updateConnectorLearningJob,
  upsertConnectorConnection,
  type ConnectorLearningJob,
} from '../../storage/sqlite/index.js';
import { createLogger } from '../../utils/logger.js';
import {
  getActiveUnderstandingConsent,
  grantUnderstandingConsent,
} from '../../user-context/sources/consent-repository.js';
import {
  getConnectorUnderstandingSourceRun,
  getOrCreateConnectorUnderstandingSourceRun,
  getUnderstandingSourceGrant,
  listUnderstandingSourceGrants,
  upsertUnderstandingSourceGrant,
  updateUnderstandingSourceGrantCheckpoint,
  updateUnderstandingSourceRun,
} from '../../user-context/sources/repository.js';
import type { UnderstandingSourceCategory, UnderstandingSourceRun } from '../../user-context/sources/types.js';
import { canAccessConnectorAccount } from '../account-access.js';
import { getConnectorDefinition } from '../catalog.js';
import { ComposioSessionsAdapter } from '../composio-sessions.js';
import { connectorIdentityKey, normalizeConnectorIdentity } from '../connector-identity.js';
import { deriveConnectedSourceUnderstanding } from './connected-source-understanding.js';
import { synthesizeConnectedSources } from './cross-source-synthesis.js';
import { ingestComposioConnectedSource } from './connected-source-ingestion.js';
import { listConnectedContentCandidates, readConnectedContent } from './content-enrichment.js';
import { buildConnectorLearningArguments, getConnectorLearningPlan, type ConnectorLearningStream } from './learning-recipes.js';

const log = createLogger('ConnectorLearning');
const CONNECTED_ACCOUNT_UNAVAILABLE = 'connected_account_unavailable';
const CONNECTED_SOURCE_SYNC_FAILED = 'connected_source_sync_failed';
const CONNECTED_SOURCE_ANALYSIS_FAILED = 'connected_source_analysis_failed';

function learningFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('ToolRouterV2_InvalidConnectedAccountIds')
    || message.includes('Could not find connected account(s)')
    || message.includes('missing its provider identity')
    ? CONNECTED_ACCOUNT_UNAVAILABLE
    : CONNECTED_SOURCE_SYNC_FAILED;
}

function connectorSourceCategory(toolkit: string): UnderstandingSourceCategory {
  if (toolkit === 'gmail') return 'mail';
  if (toolkit === 'googlecalendar') return 'calendar';
  if (toolkit === 'github' || toolkit === 'linear') return 'code_activity';
  return 'files';
}

function consentWasRevoked(grantId: string): boolean {
  return !getActiveUnderstandingConsent(grantId) && Boolean(getSqliteDatabase().prepare(
    'SELECT 1 FROM understanding_consent_receipts WHERE grant_id = ? LIMIT 1',
  ).get(grantId));
}

function ensureUnderstandingSourceRun(
  job: ConnectorLearningJob,
  toolkit: string,
  displayName: string,
  config: Config,
): UnderstandingSourceRun {
  let existing = listUnderstandingSourceGrants({ includeRevoked: true })
    .find((grant) => grant.sourceKey === `connector-account:${job.accountId}`);
  if (existing && (existing.status === 'revoked' || consentWasRevoked(existing.id))) throw new Error('Source authorization was revoked.');
  if (existing && existing.config.sourceInstanceId !== job.sourceInstanceId) {
    existing = upsertUnderstandingSourceGrant({ ...existing, config: { ...existing.config, sourceInstanceId: job.sourceInstanceId } });
  }
  const grant = existing ?? upsertUnderstandingSourceGrant({
    sourceKey: `connector-account:${job.accountId}`,
    adapterId: `connector:${job.connectorId}`,
    category: connectorSourceCategory(toolkit),
    platform: 'all',
    displayName,
    accessMode: 'continuous',
    retentionPolicy: config.userContext.userModel.processingPolicy === 'remote_allowed'
      ? 'derived_only'
      : 'bounded_raw',
    processingPolicy: config.userContext.userModel.processingPolicy,
    config: { connectorId: job.connectorId, accountId: job.accountId, sourceInstanceId: job.sourceInstanceId, readOnly: true },
  });
  if (!getActiveUnderstandingConsent(grant.id)) {
    grantUnderstandingConsent({
      grantId: grant.id,
      purposes: ['personalization', 'work_assistance'],
      allowedDomains: ['identity', 'goals', 'capabilities', 'behavior', 'preferences', 'relationships', 'environment', 'digital_life'],
      deniedDomains: ['health', 'emotion', 'life_history', 'resources_constraints'],
      allowedFields: ['title', 'content', 'timestamps', 'participants', 'owner_activity', 'status'],
      accessMode: grant.accessMode,
      lookbackDays: getConnectorLearningPlan(toolkit)?.bootstrapWindowDays ?? 30,
      rawRetentionDays: grant.retentionPolicy === 'bounded_raw' ? 7 : 0,
      processingPolicy: grant.processingPolicy,
      allowedAgentIds: [job.agentId],
      disclosureVersion: 'connector-understanding-v1',
    });
  }
  return getOrCreateConnectorUnderstandingSourceRun({
    grantId: grant.id,
    connectorLearningJobId: job.id,
    kind: job.mode,
    status: 'queued',
    metadata: { connectorId: job.connectorId },
  });
}

export type ConnectorLearningCoordinator = {
  enqueueConnection(connectionId: string, request?: {
    mode?: 'bootstrap' | 'incremental';
    reason?: 'manual' | 'event' | 'schedule';
    idempotencyKey?: string;
    nextRunAt?: number;
  }): ConnectorLearningJob | null;
  enqueueToolkit(toolkit: string): ConnectorLearningJob[];
  setPaused(connectionId: string, paused: boolean): number;
  runNow(): Promise<void>;
  scheduleCrossSourceSynthesis(trigger?: 'bootstrap' | 'refresh' | 'manual'): void;
  stop(): void;
};

function learningEnabled(config: Config): boolean {
  return config.userContext.enabled
    && (config.userContext.userModel.enabled || config.userContext.knowledgeMemory.enabled);
}

export type ConnectorStreamSyncedBatch = {
  job: ConnectorLearningJob;
  toolkit: string;
  stream: ConnectorLearningStream;
  changedSourceItemIds: string[];
};

export function startConnectorLearningCoordinator(options: {
  getConfig: () => Config;
  resolveAgentId: () => string;
  emit?: (type: string, payload: unknown) => void;
  /** Optional Pull DeltaFeed hook invoked after each stream sync with changed source item IDs. */
  onStreamSynced?: (batch: ConnectorStreamSyncedBatch) => void;
  /** Optional predicate allowing delta polling even when user-model learning is turned off. */
  isDeltaFeedEnabled?: () => boolean;
  intervalMs?: number;
  initialDelayMs?: number;
  crossSourceDebounceMs?: number;
  composioAdapter?: ComposioSessionsAdapter;
}): ConnectorLearningCoordinator {
  const intervalMs = Math.max(2_000, Math.min(options.intervalMs ?? 10_000, 60_000));
  const crossSourceDebounceMs = Math.max(0, options.crossSourceDebounceMs ?? 45_000);
  let timer: NodeJS.Timeout | null = null;
  let crossSourceTimer: NodeJS.Timeout | null = null;
  let crossSourceRunning = false;
  let running = false;
  let stopped = false;
  const composioAdapter = options.composioAdapter ?? new ComposioSessionsAdapter();

  const publish = (job: ConnectorLearningJob) => options.emit?.('connector.learning.updated', job);

  function scheduleCrossSourceSynthesis(trigger: 'bootstrap' | 'refresh' | 'manual' = 'bootstrap'): void {
    if (stopped || !learningEnabled(options.getConfig())) return;
    if (crossSourceTimer) clearTimeout(crossSourceTimer);
    crossSourceTimer = setTimeout(() => {
      crossSourceTimer = null;
      if (stopped || crossSourceRunning) return;
      crossSourceRunning = true;
      void synthesizeConnectedSources({
        config: options.getConfig(),
        agentId: options.resolveAgentId(),
        trigger,
      }).then((result) => {
        if (!result.skipped) {
          options.emit?.('understanding.cross_source.completed', result);
        }
      }).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        log.warn({ err, trigger }, `Cross-source synthesis failed: ${message}`);
      }).finally(() => {
        crossSourceRunning = false;
      });
    }, crossSourceDebounceMs);
    crossSourceTimer.unref?.();
  }

  const syncEnabled = (config: Config): boolean => (
    learningEnabled(config) || Boolean(options.isDeltaFeedEnabled?.())
  );

  const activeAccountConnections = () => listConnectorConnections()
    .filter((connection) => connection.status === 'active' && connection.accountId)
    .filter((connection) => getConnectorAccount(connection.accountId!)?.currentConnectionId === connection.id);

  function enqueueConnection(
    connectionId: string,
    request: {
      mode?: 'bootstrap' | 'incremental';
      reason?: 'manual' | 'event' | 'schedule';
      idempotencyKey?: string;
      nextRunAt?: number;
    } = {},
  ): ConnectorLearningJob | null {
    const config = options.getConfig();
    if (!syncEnabled(config)) return null;
    const connection = listConnectorConnections().find((item) => item.id === connectionId && item.status === 'active');
    if (!connection) return null;
    if (!connection.accountId) throw new Error(`Connector account is missing for connection ${connection.id}.`);
    const installation = connection.installationId ? getConnectorInstallation(connection.installationId) : null;
    if (!installation || !canAccessConnectorAccount(connection, installation, options.resolveAgentId())) return null;
    if (listUnderstandingSourceGrants({ includeRevoked: true })
      .some((grant) => grant.sourceKey === `connector-account:${connection.accountId}` && (grant.status === 'revoked' || consentWasRevoked(grant.id)))) return null;
    if (request.reason === 'manual') {
      const active = listConnectorLearningJobs({ accountId: connection.accountId, limit: 100 })
        .find((job) => job.status === 'running' || (job.status === 'queued' && (!job.nextRunAt || Date.parse(job.nextRunAt) <= Date.now())));
      if (active) return active;
    }
    const syncPolicy = getConnectorSyncPolicyForConnection(connection.id);
    if (request.reason !== 'manual' && syncPolicy?.scanEnabled !== true) return null;
    const definition = getConnectorDefinition(connection.connectorId, options.getConfig());
    if (definition?.runtime.type !== 'composio' || definition.runtime.role !== 'toolkit') return null;
    if (!getConnectorLearningPlan(definition.runtime.toolkit)) return null;
    const sourceInstanceId = `composio:${connection.connectorId}:${connection.accountId}`;
    const existing = listConnectorLearningJobs({ accountId: connection.accountId, limit: 1 });
    const mode = request.mode ?? (existing.length === 0 ? 'bootstrap' : 'incremental');
    const bucket = Math.floor(Date.now() / 60_000);
    const job = enqueueConnectorLearningJob({
      connectorId: connection.connectorId,
      accountId: connection.accountId,
      connectionId: connection.id,
      sourceInstanceId,
      agentId: options.resolveAgentId(),
      mode,
      idempotencyKey: request.idempotencyKey
        ?? (mode === 'bootstrap'
          ? `bootstrap:${connection.accountId}:v1`
          : `incremental:${connection.accountId}:${request.reason ?? 'manual'}:${bucket}`),
      nextRunAt: request.nextRunAt,
    });
    ensureUnderstandingSourceRun(job, definition.runtime.toolkit, definition.displayName, options.getConfig());
    publish(job);
    queueMicrotask(() => void runNow());
    return job;
  }

  function enqueueToolkit(toolkit: string): ConnectorLearningJob[] {
    const normalized = toolkit.trim().toLowerCase();
    return activeAccountConnections()
      .filter((connection) => {
        const definition = getConnectorDefinition(connection.connectorId, options.getConfig());
        return definition?.runtime.type === 'composio'
          && definition.runtime.role === 'toolkit'
          && definition.runtime.toolkit === normalized;
      })
      .map((connection) => enqueueConnection(connection.id, { reason: 'event' }))
      .filter((job): job is ConnectorLearningJob => Boolean(job));
  }

  async function execute(job: ConnectorLearningJob): Promise<void> {
    publish(job);
    const definition = getConnectorDefinition(job.connectorId, options.getConfig());
    if (definition?.runtime.type !== 'composio' || definition.runtime.role !== 'toolkit') {
      throw new Error(`Connector learning is unavailable for ${job.connectorId}.`);
    }
    const plan = getConnectorLearningPlan(definition.runtime.toolkit);
    if (!plan) throw new Error(`Connector learning has no plan for ${definition.runtime.toolkit}.`);
    const sourceRun = ensureUnderstandingSourceRun(job, plan.toolkit, definition.displayName, options.getConfig());
    updateUnderstandingSourceRun(sourceRun.id, { status: 'running' });
    const foundConnection = listConnectorConnections().find((candidate) => candidate.id === job.connectionId);
    if (!foundConnection) throw new Error('Connector account no longer exists.');
    let connection = foundConnection;
    const installation = getConnectorInstallation(`${job.connectorId}-local-owner`);
    if (!installation?.enabled) throw new Error('Connector installation is not enabled.');
    const hasIdentity = Object.values(connection.identity).some((value) => typeof value === 'string' && value.trim());
    if (plan.identityProbe && (job.mode === 'bootstrap' || !hasIdentity)) {
      const execution = await composioAdapter.executeWithPolicy({
        context: { principalId: connection.principalId, toolkits: [plan.toolkit] },
        installation: { ...installation, maxScope: 'read', confirmationPolicy: 'never' },
        connection,
        agentId: job.agentId,
        action: {
          connectorId: job.connectorId,
          actionId: plan.identityProbe.actionId,
          toolkit: plan.toolkit,
          scope: 'read',
          curated: true,
          cachedAt: new Date().toISOString(),
        },
        args: {},
        confirmed: true,
      });
      if (execution.decision !== 'allowed') throw new Error(execution.reason);
      connection = upsertConnectorConnection({
        ...connection,
        identity: normalizeConnectorIdentity(plan.toolkit, execution.result),
      });
      const identityKey = connectorIdentityKey(plan.toolkit, connection.identity);
      if (identityKey) {
        const account = reconcileConnectorAccount({
          connectionId: connection.id,
          identityKey,
          identity: connection.identity,
        });
        const connectionId = connection.id;
        const refreshed = listConnectorConnections().find((candidate) => candidate.id === connectionId);
        if (!refreshed) throw new Error('Connector account no longer exists.');
        connection = refreshed;
        job = updateConnectorLearningJob(job.id, {
          accountId: account.id,
          sourceInstanceId: `composio:${connection.connectorId}:${account.id}`,
        });
      }
    }
    let itemsSeen = 0;
    let itemsIndexed = 0;
    const changedSourceItemIds = new Set<string>();
    const connectionIdentity = connection.identity;
    for (const stream of plan.streams) {
      const synced = await ingestComposioConnectedSource({
        config: options.getConfig(),
        connectorId: job.connectorId,
        connectionId: job.connectionId,
        collectionScope: stream.scope,
        streamKind: stream.kind,
        actionId: stream.actionId,
        arguments: stream.arguments,
        buildArguments: (pull) => buildConnectorLearningArguments(plan, stream, pull, connectionIdentity),
        ...(stream.maxItems ? { maxItems: stream.maxItems } : {}),
        agentId: job.agentId,
      });
      itemsSeen += synced.itemsSeen;
      itemsIndexed += synced.itemsIndexed;
      for (const sourceItemId of synced.sourceItemIds) changedSourceItemIds.add(sourceItemId);
      if (synced.sourceItemIds.length > 0 && options.onStreamSynced) {
        try {
          options.onStreamSynced({
            job,
            toolkit: plan.toolkit,
            stream,
            changedSourceItemIds: synced.sourceItemIds,
          });
        } catch (err) {
          log.warn({ err, jobId: job.id, toolkit: plan.toolkit, scope: stream.scope, phase: 'delta_feed_relay' }, 'Connector delta feed relay failed');
        }
      }
    }
    const enrichmentErrors: string[] = [];
    if (plan.toolkit === 'googledrive') {
      const targetDocs = job.mode === 'bootstrap' ? 20 : 10;
      const candidates = listConnectedContentCandidates({
        agentId: job.agentId,
        sourceInstanceId: job.sourceInstanceId,
        limit: targetDocs,
      });
      for (let offset = 0; offset < candidates.length; offset += 5) {
        const batch = candidates.slice(offset, offset + 5);
        const enriched = await readConnectedContent({
          agentId: job.agentId,
          sourceItemIds: batch.map((candidate) => candidate.sourceItemId),
        });
        enrichmentErrors.push(...enriched.failed.map((failure) => failure.error));
        itemsIndexed += enriched.completed;
        for (const sourceItemId of enriched.sourceItemIds) changedSourceItemIds.add(sourceItemId);
      }
    }
    if (listConnectorLearningJobs({ accountId: job.accountId, limit: 100 })
      .find((candidate) => candidate.id === job.id)?.status === 'paused') return;
    publish(updateConnectorLearningJob(job.id, {
      phase: 'indexing',
      itemsDiscovered: itemsSeen,
      itemsIndexed,
    }));
    publish(updateConnectorLearningJob(job.id, { phase: 'deriving' }));
    let semantic: Awaited<ReturnType<typeof deriveConnectedSourceUnderstanding>> = {
      created: 0,
      knowledgeCount: 0,
      status: 'completed',
    };
    const sourceGrantPolicy = getUnderstandingSourceGrant(sourceRun.grantId)?.processingPolicy;
    if (learningEnabled(options.getConfig())) {
      try {
        semantic = await deriveConnectedSourceUnderstanding({
          config: options.getConfig(),
          agentId: job.agentId,
          sourceInstanceId: job.sourceInstanceId,
          sourceItemIds: [...changedSourceItemIds],
          sourceRunId: sourceRun.id,
          processingPolicy: getUnderstandingSourceGrant(sourceRun.grantId)?.processingPolicy ?? 'local_only',
          assertAuthorized: () => {
            const grant = getUnderstandingSourceGrant(sourceRun.grantId);
            if (grant?.status !== 'active' || !getConnectorAccount(job.accountId)?.enabled
              || grant.processingPolicy !== sourceGrantPolicy || !learningEnabled(options.getConfig())
              || listConnectorLearningJobs({ accountId: job.accountId, limit: 100 }).find((item) => item.id === job.id)?.status !== 'running') {
              throw new Error('Source authorization changed during analysis.');
            }
          },
        });
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        semantic = { created: 0, knowledgeCount: 0, status: 'failed', error: CONNECTED_SOURCE_ANALYSIS_FAILED };
        log.warn({ err: error, jobId: job.id, connectorId: job.connectorId }, `Connected source semantic analysis failed: ${errorMessage}`);
      }
    }
    const candidatesCreated = semantic.created + semantic.knowledgeCount;
    const incomplete = enrichmentErrors.length > 0 || semantic.status !== 'completed';
    const completed = updateConnectorLearningJob(job.id, {
      status: 'completed',
      phase: 'completed',
      candidatesCreated,
      nextRunAt: null,
      finished: true,
    });
    updateUnderstandingSourceRun(sourceRun.id, {
      status: incomplete ? 'partial' : 'completed',
      itemsSeen,
      cursorAfter: new Date().toISOString(),
      completed: true,
      metadata: {
        ...sourceRun.metadata,
        itemsIndexed,
        candidatesCreated,
        semanticStatus: semantic.status,
        ...(semantic.error ? { semanticError: semantic.error } : {}),
        ...(enrichmentErrors.length ? { enrichmentFailureCount: enrichmentErrors.length } : {}),
      },
    });
    updateUnderstandingSourceGrantCheckpoint(sourceRun.grantId, {
      checkpoint: { cursor: new Date().toISOString(), connectorLearningJobId: job.id },
      lastCollectedAt: Date.now(),
    });
    publish(completed);
    if (job.mode === 'bootstrap' || job.idempotencyKey.startsWith('understanding-refresh:')) {
      scheduleCrossSourceSynthesis(job.mode === 'bootstrap' ? 'bootstrap' : 'refresh');
    }
    ConnectedKnowledgePipeline.pruneExpiredSources(job.sourceInstanceId);
    const syncPolicy = getConnectorSyncPolicyForConnection(job.connectionId);
    if (syncPolicy?.scanEnabled !== true) return;
    const intervalMinutes = syncPolicy?.intervalMinutes ?? plan.intervalMinutes;
    const nextRunAt = Date.now() + intervalMinutes * 60_000;
    const account = getConnectorAccount(job.accountId);
    enqueueConnection(account?.currentConnectionId ?? job.connectionId, {
      mode: 'incremental',
      reason: 'schedule',
      nextRunAt,
      idempotencyKey: `scheduled:${job.accountId}:${nextRunAt}`,
    });
  }

  async function runNow(): Promise<void> {
    if (running || stopped) return;
    running = true;
    try {
      recoverAuthorizedConnections();
      for (let count = 0; count < 10; count += 1) {
        const job = claimNextConnectorLearningJob();
        if (!job) break;
        try {
          await execute(job);
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          const exhausted = job.attemptCount >= 5 || job.idempotencyKey.startsWith('understanding-refresh:');
          const failed = updateConnectorLearningJob(job.id, {
            status: exhausted ? 'paused' : 'failed',
            error: learningFailureCode(err),
            nextRunAt: exhausted
              ? null
              : Date.now() + Math.min(30 * 60_000, 30_000 * 2 ** Math.min(job.attemptCount, 6)),
            finished: true,
          });
          publish(failed);
          const definition = getConnectorDefinition(job.connectorId, options.getConfig());
          if (definition?.runtime.type === 'composio' && definition.runtime.role === 'toolkit') {
            const grant = listUnderstandingSourceGrants({ includeRevoked: true }).find((item) => item.sourceKey === `connector-account:${job.accountId}`);
            const sourceRun = grant && getConnectorUnderstandingSourceRun(job.id);
            if (sourceRun) updateUnderstandingSourceRun(sourceRun.id, {
              status: 'failed', errorMessage: learningFailureCode(err), completed: true,
            });
          }
          log.warn({ err, jobId: job.id, connectorId: job.connectorId }, `Connector learning failed: ${errorMessage}`);
        }
      }
    } finally {
      running = false;
    }
  }

  function recoverAuthorizedConnections(): void {
    if (!syncEnabled(options.getConfig())) return;
    for (const connection of activeAccountConnections()) {
      const jobs = listConnectorLearningJobs({ accountId: connection.accountId!, limit: 100 });
      if (jobs.some(job => ['queued', 'running', 'failed', 'paused'].includes(job.status))) continue;
      const policy = getConnectorSyncPolicyForConnection(connection.id);
      if (!policy?.scanEnabled) continue;
      const last = jobs[0];
      const nextRunAt = last ? Date.parse(last.updatedAt) + (policy.intervalMinutes ?? 30) * 60000 : undefined;
      enqueueConnection(connection.id, { reason: 'schedule', nextRunAt,
        idempotencyKey: last ? `recovery:${connection.accountId}:${last.id}` : undefined });
    }
  }

  recoverStaleConnectorLearningJobs(Date.now());
  recoverAuthorizedConnections();

  timer = setTimeout(() => {
    void runNow();
    timer = setInterval(() => void runNow(), intervalMs);
    timer.unref?.();
  }, Math.max(0, options.initialDelayMs ?? 2_000));
  timer.unref?.();

  return {
    enqueueConnection,
    enqueueToolkit,
    setPaused(connectionId, paused) {
      const accountId = listConnectorConnections().find((connection) => connection.id === connectionId)?.accountId;
      if (!accountId) return 0;
      const changed = setConnectorLearningPaused(accountId, paused);
      if (!paused && changed > 0) queueMicrotask(() => void runNow());
      return changed;
    },
    runNow,
    scheduleCrossSourceSynthesis,
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        clearInterval(timer);
        timer = null;
      }
      if (crossSourceTimer) {
        clearTimeout(crossSourceTimer);
        crossSourceTimer = null;
      }
    },
  };
}
