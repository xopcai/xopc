import { weixinPrivateIdentity } from '../../agent/mcp/weixin-setup-scope.js';
import { getSessionMetadata } from '../../storage/sqlite/session-repository.js';
import type { AutomationDeliveryPolicy } from '../domain/types.js';
import { randomUUID } from 'node:crypto';
import { withLocalAppRunAuthority } from '../../local-apps/execution-authority.js';

import { isCloudCellMode } from '../../gateway/security/cloud-edge-assertion.js';
import { isCloudCreditBudgetExhausted } from '../../providers/xopc-cloud-credit-budget.js';
import { createLogger } from '../../utils/logger.js';
import { DEFAULT_AGENT_ID, normalizeAgentId } from '../../agent/agent-scope.js';
import { getAutomationMcpSource, assertAutomationMcpSource } from '../mcp-source.js';
import { mcpConfigRevision } from '../../agent/mcp/connection-drafts.js';
import type { Config } from '../../config/schema.js';
import { afterSqliteCommit, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { computeNextAutomationRunAtMs } from '../domain/schedule.js';
import { LeaseHeartbeatRegistry } from '../../infra/lease-heartbeat.js';
import { normalizeAndValidateScheduleRule, ScheduleValidationError } from '../../infra/schedule-rule.js';
import { ScheduleTimerLoop } from '../../infra/schedule-timer.js';
import type {
  Automation,
  AutomationArtifact,
  AutomationDeps,
  AutomationEvent,
  AutomationMetrics,
  AutomationProductEventRun,
  AutomationRun,
  AutomationRunEvent,
  AutomationRunEventType,
  AutomationRunStatus,
} from '../domain/types.js';
import {
  AutomationDeliveryPolicySchema,
  CreateAutomationSchema,
  UpdateAutomationSchema,
  type CreateAutomationInput,
  type UpdateAutomationInput,
  AutomationSchema,
} from '../domain/validation.js';
import {
  appendAutomationRunEvent,
  deleteAutomation,
  getAutomation,
  getDeletedAutomationRevision,
  getAutomationRun,
  getAutomationRunRequest,
  saveAutomationRunRequest,
  listUnfinishedAutomationRuns,
  listAutomationRunEvents,
  listAutomationRuns,
  getAutomationExecutionSummaries,
  isAutomationConversationShared,
  listAutomationRunsForProductEvent,
  listAutomations,
  markAllAutomationRunsRead,
  markAutomationRunRead,
  saveAutomation,
  saveAutomationRun,
  saveAutomations,
  touchAutomationRunLease,
  pruneAutomationHistory,
} from '../storage/index.js';
import { AutomationActionExecutor } from './action-executor.js';
import { AutomationEventDispatcher } from '../events/event-dispatcher.js';
import {
  getAutomationEventForRun,
  getAutomationEventDeliveryRunId,
  getAutomationEventQueueMetrics,
  ingestAutomationEvent,
  listAutomationEventRecords,
  markAutomationEventDeliveryQueued,
  replayAutomationEvent,
} from '../events/event-repository.js';
import {
  AutomationDeliveryRouter,
  getAutomationResultDeliveryMetrics,
  listAutomationResultDeliveries,
  retryAutomationResultDelivery,
} from '../delivery/index.js';

const log = createLogger('AutomationService');

const DEFAULT_MAX_CONCURRENT_RUNS = 5;
const RUN_HEARTBEAT_INTERVAL_MS = 10_000;
const RUN_LEASE_DURATION_MS = 30_000;
const RETRY_BASE_DELAY_MS = 1_000;

export class AutomationInvalidScheduleError extends Error {}
export class AutomationInvalidAgentError extends Error {}
export class AutomationInvalidSourceError extends Error {}

export class AutomationAlreadyRunningError extends Error {
  constructor(readonly automationId: string, readonly runningRunId?: string) {
    super(`Automation is already running: ${automationId}`);
    this.name = 'AutomationAlreadyRunningError';
  }
}

export class AutomationAlreadyExistsError extends Error {
  constructor(readonly automationId: string) {
    super(`Automation already exists: ${automationId}`);
    this.name = 'AutomationAlreadyExistsError';
  }
}

export class AutomationService {
  private readonly executor = new AutomationActionExecutor();
  private readonly eventDispatcher = new AutomationEventDispatcher(this, {
    onEvent: (event, signal) => this.deps.onEvent?.(event, signal),
    onDeadLetter: input => this.deps.onReliabilityAttention?.(input),
  });
  private readonly deliveryRouter = new AutomationDeliveryRouter({
    onDeliveryChanged: runId => this.deps.onDeliveryChanged?.(runId),
    deliverWeixin: (conversationId, principalId, run) => {
      if (!this.deps.onWeixinRunCompleted) throw new Error('Weixin delivery is unavailable.');
      return this.deps.onWeixinRunCompleted(conversationId, principalId, run);
    },
    deliverGatewayEvent: (run, context) => {
      if (!this.deps.onRunCompleted) throw new Error('Notification service is unavailable. Delivery will retry.');
      return this.deps.onRunCompleted(run, context);
    },
    onDeadLetter: input => this.deps.onReliabilityAttention?.(input),
  });
  private readonly schedulerTimer = new ScheduleTimerLoop({
    getNextRunAtMs: () => {
      if (this.availableRunSlots() === 0) return null;
      const next = listAutomations()
        .filter((automation) => automation.enabled && automation.state.nextRunAtMs != null && !automation.state.runningRunId)
        .toSorted((a, b) => (a.state.nextRunAtMs ?? 0) - (b.state.nextRunAtMs ?? 0))[0];
      return next?.state.nextRunAtMs ?? null;
    },
    onTick: () => this.runDueSchedules(),
  });
  private deps: AutomationDeps = {};
  private maxConcurrentRuns = DEFAULT_MAX_CONCURRENT_RUNS;
  private readonly activeRuns = new Map<string, AbortController>();
  private readonly activeRunTasks = new Map<string, Promise<void>>();
  private readonly leaseHeartbeats = new LeaseHeartbeatRegistry();
  private readonly leaseOwner = `automation-service:${process.pid}:${randomUUID()}`;


  setDeps(deps: AutomationDeps): void {
    this.deps = { ...this.deps, ...deps };
    this.executor.setDeps(this.deps);
  }

  async initialize(options?: { maxConcurrentRuns?: number }): Promise<void> {
    this.maxConcurrentRuns = Math.max(1, Math.floor(options?.maxConcurrentRuns ?? DEFAULT_MAX_CONCURRENT_RUNS));
    await this.recoverInterruptedRuns();
    pruneAutomationHistory();
    await this.recomputeNextRuns({ catchUp: true });
    this.schedulerTimer.start();
    this.eventDispatcher.start();
    this.deliveryRouter.start();
    log.info('Automation service initialized');
  }

  async stop(): Promise<void> {
    this.schedulerTimer.stop();
    await this.eventDispatcher.stop();
    for (const controller of this.activeRuns.values()) {
      controller.abort(new Error('Automation service stopped'));
    }
    await Promise.allSettled(this.activeRunTasks.values());
    this.leaseHeartbeats.stopAll();
    await this.deliveryRouter.stop();
    log.info('Automation service stopped');
  }

  bindConversationDelivery(conversationId: string | undefined, input: unknown): AutomationDeliveryPolicy {
    const delivery = AutomationDeliveryPolicySchema.parse(input) as AutomationDeliveryPolicy;
    if (!conversationId || getSessionMetadata(conversationId)?.sourceChannel !== 'weixin') return delivery;
    const scope = this.deps.getConfig && weixinPrivateIdentity(conversationId, this.deps.getConfig() as Config);
    if (!scope) throw new AutomationInvalidSourceError('A paired Weixin conversation is required for this notification.');
    const destinations = delivery.destinations.filter(item => item.kind !== 'weixin');
    if (delivery.destinations.some(item => item.kind === 'weixin' && (item.conversationId !== conversationId || item.principalId !== scope.principalId))) {
      throw new AutomationInvalidSourceError('Notifications cannot be redirected to another Weixin identity.');
    }
    let key = 'weixin'; while (destinations.some(item => item.key === key)) key = `_${key}`;
    return { ...delivery, destinations: [...destinations, { key, kind: 'weixin', conversationId, principalId: scope.principalId }] };
  }

  async create(input: CreateAutomationInput): Promise<Automation> {
    const automation = this.createAtomically(input);
    this.refreshSchedule();
    return automation;
  }

  /** SQLite-only creation; scheduling starts after the caller commits. */
  createAtomically(input: CreateAutomationInput): Automation {
    return runSqliteWriteTransaction(() => this.applyCreate(input));
  }

  private applyCreate(input: CreateAutomationInput): Automation {
    const parsed = CreateAutomationSchema.parse(input);
    const now = Date.now();
    const automation = AutomationSchema.parse({
      ...parsed,
      id: parsed.id?.trim() || randomUUID().slice(0, 12),
      enabled: parsed.enabled ?? true,
      safety: parsed.safety ?? { mode: 'auto_apply' },
      conversationMode: parsed.conversationMode ?? 'new_session',
      delivery: parsed.delivery ?? {
        notificationPolicy: 'attention',
        destinations: [{ key: 'gateway_event', kind: 'gateway_event' }],
      },
      state: parsed.state ?? {},
      createdAtMs: now,
      updatedAtMs: now,
    }) as Automation;
    this.assertExecutionAgent(automation);
    this.prepareSchedule(automation, now);
    this.assertMcpSource(automation);
    if (getAutomation(automation.id)) throw new AutomationAlreadyExistsError(automation.id);
    automation.updatedAtMs = Math.max(automation.updatedAtMs, (getDeletedAutomationRevision(automation.id) ?? -1) + 1);
    automation.state.nextRunAtMs = computeNextAutomationRunAtMs(automation, now);
    saveAutomation(automation);
    afterSqliteCommit(() => this.deps.onAutomationChanged?.(automation.id));
    return automation;
  }

  private assertExecutionAgent(automation: Automation): void {
    if (automation.action.kind !== 'agent' || !automation.action.agentId || !this.deps.isAgentAvailable) return;
    if (!this.deps.isAgentAvailable(automation.action.agentId)) throw new AutomationInvalidAgentError('Execution assistant is unavailable. Choose an available assistant or use the default.');
  }

  private assertMcpSource(automation: Automation): void {
    if (automation.action.kind !== 'agent' || !automation.action.mcpSourceId || !automation.enabled) return;
    try {
      const source = getAutomationMcpSource(automation.action.mcpSourceId,
        normalizeAgentId(automation.action.agentId || this.deps.getDefaultAgentId?.() || DEFAULT_AGENT_ID));
      if (!this.deps.getConfig) throw new Error('The selected MCP source cannot be checked in this runtime.');
      assertAutomationMcpSource(source, this.deps.getConfig() as Config);
      const tested = listAutomationRuns({ automationId: automation.id, limit: 500 }).some(run => run.status === 'succeeded'
        && mcpConfigRevision(run.actionSnapshot) === mcpConfigRevision(automation.action));
      if (!tested) throw new Error('Run and verify this exact source-bound action before enabling its schedule. Save a disabled draft first.');
    } catch (error) { throw new AutomationInvalidSourceError(error instanceof Error ? error.message : 'The MCP source is unavailable.'); }
  }

  private prepareSchedule(automation: Automation, now: number): void {
    if (automation.trigger.kind !== 'schedule') return;
    try {
      automation.trigger.schedule = normalizeAndValidateScheduleRule(automation.trigger.schedule, now, {
        defaultAnchorMs: automation.createdAtMs || now,
      });
    } catch (error) {
      if (error instanceof ScheduleValidationError) {
        if (error.code === 'INVALID_ONCE_TIME') {
          throw new AutomationInvalidScheduleError('Choose a future run date and time.');
        }
        if (error.code === 'INVALID_TIMEZONE') {
          throw new AutomationInvalidScheduleError('Choose a valid timezone, such as Asia/Shanghai or America/New_York.');
        }
        throw new AutomationInvalidScheduleError('The schedule has no upcoming run. Check its time rule.');
      }
      throw error;
    }
  }

  async list(options?: { projectId?: string }): Promise<Automation[]> {
    return listAutomations(options);
  }

  executionSummaries(projectId?: string) {
    return getAutomationExecutionSummaries(projectId);
  }

  async get(id: string): Promise<Automation | null> {
    return getAutomation(id);
  }

  async update(id: string, patch: UpdateAutomationInput): Promise<Automation | null> {
    const automation = this.updateAtomically(id, patch);
    this.refreshSchedule();
    return automation;
  }

  /** SQLite-only mutation; callers must refresh scheduling after their outer transaction commits. */
  updateAtomically(id: string, patch: UpdateAutomationInput): Automation | null {
    return runSqliteWriteTransaction(() => this.applyUpdate(id, patch));
  }

  refreshSchedule(): void {
    this.armTimer();
  }

  private applyUpdate(id: string, patch: UpdateAutomationInput): Automation | null {
    const parsed = UpdateAutomationSchema.parse(patch);
    const current = getAutomation(id);
    if (!current) return null;
    const now = Date.now();
    const next = AutomationSchema.parse({
      ...current,
      ...parsed,
      id: current.id,
      createdAtMs: current.createdAtMs,
      updatedAtMs: Math.max(now, current.updatedAtMs + 1),
      state: {
        ...current.state,
        ...(parsed.state ?? {}),
      },
    }) as Automation;
    if (current.action.kind === 'agent' && current.action.mcpSourceId && next.action.kind === 'agent' && !next.action.mcpSourceId) {
      next.action.mcpSourceId = current.action.mcpSourceId;
    }
    if (parsed.action) this.assertExecutionAgent(next);
    if (parsed.trigger || (parsed.enabled === true && next.trigger.kind === 'schedule' && next.trigger.schedule.kind === 'once')) this.prepareSchedule(next, now);
    this.assertMcpSource(next);
    if ('enabled' in parsed || 'trigger' in parsed) {
      next.state.nextRunAtMs = computeNextAutomationRunAtMs(next, now);
    }
    saveAutomation(next);
    afterSqliteCommit(() => this.deps.onAutomationChanged?.(id));
    return next;
  }

  async remove(id: string): Promise<boolean> {
    const result = this.removeAtomically(id);
    this.finishRemoval(result.cancelRunId);
    return result.removed;
  }

  /** Persist deletion and cancellation intent together; never abort within a transaction. */
  removeAtomically(id: string): { removed: boolean; automation?: Automation; cancelRunId?: string } {
    return runSqliteWriteTransaction(() => {
      const automation = getAutomation(id);
      if (!automation) return { removed: false };
      const run = automation.state.runningRunId ? getAutomationRun(automation.state.runningRunId) : null;
      let cancelRunId: string | undefined;
      if (run?.automationId === id && ['queued', 'running', 'cancelling'].includes(run.status)) {
        cancelRunId = run.id;
        if (run.status !== 'cancelling') {
          const cancelling: AutomationRun = { ...run, status: 'cancelling', currentPhase: 'cancelling', cancelRequestedAtMs: Date.now() };
          saveAutomationRun(cancelling);
          this.appendRunEvent(cancelling, 'run.cancel_requested', 'Automation deletion requested cancellation', { reason: 'automation_deleted' });
        }
      }
      const removed = deleteAutomation(id);
      if (removed) afterSqliteCommit(() => this.deps.onAutomationChanged?.(id));
      return { removed, automation, cancelRunId };
    });
  }

  finishRemoval(cancelRunId?: string): void {
    if (cancelRunId) this.activeRuns.get(cancelRunId)?.abort(new Error('Automation was deleted by the user'));
    this.refreshSchedule();
  }

  async pause(id: string): Promise<Automation | null> {
    return this.update(id, { enabled: false });
  }

  async resume(id: string): Promise<Automation | null> {
    return this.update(id, { enabled: true });
  }

  async runNow(id: string): Promise<AutomationRun> {
    return this.ingestTargetedTrigger(id, {
      type: 'automation.manual.requested',
      source: 'user',
      trust: 'user',
      payload: { automationId: id },
    });
  }

  async rerunFromRun(runId: string): Promise<AutomationRun> {
    const previous = getAutomationRun(runId);
    if (!previous) throw new Error(`Automation run not found: ${runId}`);
    const request: AutomationEvent = {
      type: 'automation.rerun.requested',
      source: 'user',
      trust: 'user',
      payload: { automationId: previous.automationId, previousRunId: runId },
    };
    const run = this.queueTriggerAtomically(previous.automationId, request, getAutomationEventForRun(runId) ?? request);
    this.dispatchQueuedRun(run.id);
    return run;
  }

  ingestEvent(event: AutomationEvent, targetAutomationIds?: string[]) {
    const result = ingestAutomationEvent(event, targetAutomationIds ? { targetAutomationIds } : undefined);
    void this.eventDispatcher.dispatch();
    return result;
  }

  dispatchEvents(): Promise<number> {
    return this.eventDispatcher.dispatch();
  }

  replayEventAtomically(eventId: string): boolean {
    return replayAutomationEvent(eventId);
  }

  retryResultDeliveryAtomically(runId: string, destinationKey: string): boolean {
    const changed = retryAutomationResultDelivery(runId, destinationKey);
    if (changed) afterSqliteCommit(() => this.deps.onDeliveryChanged?.(runId));
    return changed;
  }

  dispatchRecoveryWork(): void {
    void this.eventDispatcher.dispatch();
    this.deliveryRouter.dispatchInBackground();
  }

  listEventRecords(input?: { type?: string; source?: string; limit?: number }) {
    return listAutomationEventRecords(input);
  }

  listResultDeliveries(input?: {
    runId?: string;
    status?: 'pending' | 'delivering' | 'retrying' | 'delivered' | 'dead_letter';
    limit?: number;
  }) {
    return listAutomationResultDeliveries(input);
  }

  private async ingestTargetedTrigger(automationId: string, event: AutomationEvent): Promise<AutomationRun> {
    const run = this.queueTriggerAtomically(automationId, event);
    this.dispatchQueuedRun(run.id);
    return run;
  }

  queueTriggerAtomically(
    automationId: string,
    input: AutomationEvent,
    executionEvent: AutomationEvent = input,
  ): AutomationRun {
    return runSqliteWriteTransaction(() => {
      const eventId = input.id?.trim() || randomUUID();
      const result = ingestAutomationEvent({
        ...input,
        id: eventId,
        subject: input.subject ?? { kind: 'automation', id: automationId },
        correlationId: input.correlationId ?? eventId,
      }, { targetAutomationIds: [automationId] });
      const existingRunId = getAutomationEventDeliveryRunId(result.event.id, automationId);
      const existingRun = existingRunId ? getAutomationRun(existingRunId) : null;
      if (existingRun) return existingRun;
      const manual = result.event.type === 'automation.manual.requested'
        || result.event.type === 'automation.rerun.requested';
      const run = this.queueRunAtomically(automationId, { manual, event: executionEvent });
      markAutomationEventDeliveryQueued(result.event.id, automationId, run.id);
      return run;
    });
  }

  queueRunAtomically(id: string, opts: { manual: boolean; event?: AutomationEvent } = { manual: true }): AutomationRun {
    return runSqliteWriteTransaction(() => {
      const automation = getAutomation(id);
      if (!automation) throw new Error(`Automation not found: ${id}`);
      if (automation.state.runningRunId) throw new AutomationAlreadyRunningError(id, automation.state.runningRunId);
      return this.persistQueuedRun(automation, opts);
    });
  }

  /** Claim before invoking external work; replays never restart running or completed runs. */
  dispatchQueuedRun(runId: string): void {
    const claimed = runSqliteWriteTransaction(() => {
      const run = getAutomationRun(runId);
      if (!run || run.status !== 'queued') return null;
      const current = getAutomation(run.automationId);
      if (!current || current.state.runningRunId !== run.id) return null;
      const automation = getAutomationRunRequest(run.id);
      if (!automation) throw new Error(`Execution configuration is missing for run: ${run.id}`);
      const now = Date.now();
      const next: AutomationRun = { ...run, status: 'running', startedAtMs: now, currentPhase: 'action',
        heartbeatAtMs: now, leaseOwner: this.leaseOwner, leaseExpiresAtMs: now + RUN_LEASE_DURATION_MS };
      saveAutomationRun(next);
      return { automation, run: next };
    });
    if (!claimed) return;
    const task = this.executeRun(claimed.automation, claimed.run)
      .catch(err => { log.error({ err, runId }, 'Queued automation run failed'); })
      .finally(() => { this.activeRunTasks.delete(runId); });
    this.activeRunTasks.set(runId, task);
  }

  availableRunSlots(): number {
    return Math.max(0, this.maxConcurrentRuns - this.activeRuns.size);
  }

  async listRuns(options?: Parameters<typeof listAutomationRuns>[0]): Promise<AutomationRun[]> {
    return listAutomationRuns(options);
  }

  async listRunsForProductEvent(options: {
    eventType: string;
    source?: string;
    payloadKey?: string;
    payloadValue?: string;
    limit?: number;
  }): Promise<AutomationProductEventRun[]> {
    return listAutomationRunsForProductEvent(options);
  }

  async getRun(runId: string): Promise<AutomationRun | null> {
    const run = getAutomationRun(runId);
    return run ? { ...run, conversationShared: Boolean(run.conversationId && isAutomationConversationShared(run.automationId, run.conversationId, runId)) } : null;
  }

  async listRunEvents(runId: string): Promise<AutomationRunEvent[]> {
    return listAutomationRunEvents(runId);
  }

  notifyRunsRead(runId?: string): void {
    this.deps.onRunsRead?.(runId ? getAutomationRun(runId)?.automationId : undefined);
  }

  async markRunRead(runId: string): Promise<boolean> {
    const marked = markAutomationRunRead(runId);
    if (marked) this.notifyRunsRead(runId);
    return marked;
  }

  async markAllRunsRead(options?: { projectId?: string }): Promise<number> {
    const count = markAllAutomationRunsRead(options);
    if (count) this.notifyRunsRead();
    return count;
  }

  async cancelRun(runId: string): Promise<boolean> {
    const result = this.cancelRunAtomically(runId);
    if (result.cancelled) this.dispatchCancellation(runId);
    return result.cancelled;
  }

  dispatchCancellation(runId: string): void {
    this.activeRuns.get(runId)?.abort(new Error('Automation run was cancelled by the user'));
    const run = getAutomationRun(runId);
    if (run?.status === 'cancelled') this.eventDispatcher.runCompleted(run);
    this.refreshSchedule();
  }

  cancelRunAtomically(runId: string): { cancelled: boolean; confirmed: boolean } {
    return runSqliteWriteTransaction(() => {
      const current = getAutomationRun(runId);
      if (!current || !['queued', 'running', 'cancelling'].includes(current.status)) {
        return { cancelled: false, confirmed: false };
      }
      const now = Date.now();
      if (current.status !== 'queued') {
        if (current.status === 'running') {
          const cancelling: AutomationRun = { ...current, status: 'cancelling', currentPhase: 'cancelling', cancelRequestedAtMs: now };
          saveAutomationRun(cancelling);
          this.appendRunEvent(cancelling, 'run.cancel_requested', 'Automation cancellation requested', { reason: 'user_cancelled' });
        }
        return { cancelled: true, confirmed: false };
      }
      const cancelled: AutomationRun = { ...current, status: 'cancelled', currentPhase: 'completed',
        endedAtMs: now, cancelRequestedAtMs: now, cancelConfirmedAtMs: now,
        termination: { reason: 'user_cancelled', component: 'automation', cancellationConfirmed: true } };
      saveAutomationRun(cancelled);
      this.appendRunEvent(cancelled, 'run.cancel_requested', 'Queued automation cancellation requested');
      this.appendRunEvent(cancelled, 'run.cancel_confirmed', 'Queued automation cancelled before execution');
      this.appendRunEvent(cancelled, 'run.completed', 'Automation run cancelled', { status: 'cancelled' });
      this.finishAutomationRun(current.automationId, runId, 'cancelled', undefined, now);
      afterSqliteCommit(() => this.deps.onAutomationChanged?.(current.automationId));
      const automation = getAutomation(current.automationId);
      if (automation) this.deliveryRouter.enqueue(cancelled, automation);
      return { cancelled: true, confirmed: true };
    });
  }

  async getMetrics(): Promise<AutomationMetrics> {
    const automations = listAutomations();
    const enabled = automations.filter((automation) => automation.enabled);
    const next = enabled
      .filter((automation) => automation.state.nextRunAtMs != null)
      .toSorted((a, b) => (a.state.nextRunAtMs ?? 0) - (b.state.nextRunAtMs ?? 0))[0];
    const oneHourAgo = Date.now() - 60 * 60_000;
    const eventMetrics = getAutomationEventQueueMetrics();
    const deliveryMetrics = getAutomationResultDeliveryMetrics();
    return {
      totalAutomations: automations.length,
      enabledAutomations: enabled.length,
      runningRuns: this.activeRuns.size,
      failedLastHour: automations.filter(
        (automation) =>
          (automation.state.lastRunStatus === 'failed' || automation.state.lastRunStatus === 'timeout') &&
          (automation.state.lastRunAtMs ?? 0) >= oneHourAgo,
      ).length,
      nextRun: next?.state.nextRunAtMs
        ? {
            automationId: next.id,
            name: next.name,
            runAtMs: next.state.nextRunAtMs,
          }
        : undefined,
      pendingEvents: eventMetrics.pending,
      oldestPendingEventAgeMs: eventMetrics.oldestPendingAgeMs,
      projectionDeadLetters: eventMetrics.projectionDeadLetters,
      pendingRunDeliveries: eventMetrics.pendingDeliveries,
      runDeliveryDeadLetters: eventMetrics.deliveryDeadLetters,
      pendingResultDeliveries: deliveryMetrics.pending,
      resultDeliveryDeadLetters: deliveryMetrics.deadLetters,
      activeExecutions: this.activeRuns.size,
      activeDeliveryLeases: eventMetrics.activeLeases + deliveryMetrics.activeLeases,
    };
  }

  private async recomputeNextRuns(options?: { catchUp?: boolean }): Promise<void> {
    const now = Date.now();
    const automations = listAutomations().map((automation) => {
      const next: Automation = {
        ...automation,
        state: { ...automation.state },
      };
      if (next.state.runningRunId && !this.activeRuns.has(next.state.runningRunId)) {
        next.state.lastRunStatus = 'failed';
        next.state.lastError = 'Interrupted by gateway restart';
        next.state.consecutiveFailures = (next.state.consecutiveFailures ?? 0) + 1;
        delete next.state.runningRunId;
      }
      const previousDue = next.state.nextRunAtMs;
      if (next.trigger.kind === 'schedule' && next.trigger.schedule.kind === 'interval') next.trigger.schedule.anchorMs ??= next.createdAtMs;
      const computed = computeNextAutomationRunAtMs(next, now);
      const missed = next.enabled && next.trigger.kind === 'schedule'
        && previousDue != null && previousDue <= now;
      // Coalesce missed occurrences into one run; never replay already-started work.
      next.state.nextRunAtMs = options?.catchUp && missed && !next.state.runningRunId
        ? previousDue
        : computed;
      return next;
    });
    saveAutomations(automations);
  }

  private armTimer(): void {
    this.schedulerTimer.arm();
  }

  private async runDueSchedules(): Promise<void> {
    const now = Date.now();
    const due = listAutomations()
      .filter(
        (automation) =>
          automation.enabled &&
          automation.trigger.kind === 'schedule' &&
          automation.state.nextRunAtMs != null &&
          automation.state.nextRunAtMs <= now &&
          !automation.state.runningRunId,
      )
      .slice(0, this.availableRunSlots());
    await Promise.all(due.map((automation) => this.ingestTargetedTrigger(automation.id, {
      id: `schedule:${automation.id}:${automation.state.nextRunAtMs}`,
      type: 'automation.schedule.due',
      source: 'scheduler',
      subject: { kind: 'automation', id: automation.id },
      correlationId: `schedule:${automation.id}:${automation.state.nextRunAtMs}`,
      dedupeKey: `${automation.id}:${automation.state.nextRunAtMs}`,
      trust: 'system',
      payload: { automationId: automation.id, dueAtMs: automation.state.nextRunAtMs },
      occurredAtMs: automation.state.nextRunAtMs,
    })));
  }

  private persistQueuedRun(automation: Automation, opts: { manual: boolean; event?: AutomationEvent }): AutomationRun {
    const now = Date.now();
    const run: AutomationRun = {
      id: randomUUID(),
      automationId: automation.id,
      automationName: automation.name,
      status: 'queued',
      triggerSnapshot: automation.trigger,
      actionSnapshot: automation.action,
      manual: opts.manual || opts.event?.type === 'automation.manual.requested' || opts.event?.type === 'automation.rerun.requested',
      createdAtMs: now,
      attemptNumber: 1,
    };
    run.rootRunId = run.id;
    saveAutomationRun(run);
    this.appendRunEvent(
      run,
      'run.queued',
      opts.event
        ? `Event ${opts.event.type} queued automation`
        : opts.manual
          ? 'Manual run queued'
          : 'Scheduled run queued',
      {
        trigger: automation.trigger,
        actionKind: automation.action.kind,
        safety: automation.safety ?? { mode: 'auto_apply' },
        event: opts.event,
      },
    );
    const nextAutomation: Automation = {
      ...automation,
      state: {
        ...automation.state,
        runningRunId: run.id,
      },
    };
    saveAutomation(nextAutomation);
    saveAutomationRunRequest(run.id, automation);
    afterSqliteCommit(() => this.deps.onAutomationChanged?.(automation.id, opts.event));
    return run;
  }

  private async executeRun(automation: Automation, initialRun: AutomationRun): Promise<void> {
    const controller = new AbortController();
    this.activeRuns.set(initialRun.id, controller);
    const startedAtMs = initialRun.startedAtMs ?? Date.now();
    let run: AutomationRun = {
      ...initialRun,
      status: 'running',
      startedAtMs,
      currentPhase: 'action',
      heartbeatAtMs: startedAtMs,
      leaseOwner: this.leaseOwner,
      leaseExpiresAtMs: startedAtMs + RUN_LEASE_DURATION_MS,
    };
    saveAutomationRun(run);
    this.appendRunEvent(run, 'run.started', 'Automation run started');
    this.leaseHeartbeats.start(run.id, RUN_HEARTBEAT_INTERVAL_MS, () => {
      const now = Date.now();
      touchAutomationRunLease(
        run.id,
        this.leaseOwner,
        now,
        now + RUN_LEASE_DURATION_MS,
      );
    });

    let status: AutomationRunStatus = 'failed';
    let error: string | undefined;
    let artifacts: AutomationArtifact[] | undefined;
    const triggerEvent = listAutomationRunEvents(run.id)
      .map(readAutomationEventFromRunEvent)
      .find((item): item is AutomationEvent => item !== null);
    try {
      const maxAttempts = Math.max(1, (automation.reliability?.retryCount ?? 0) + 1);
      let task: Awaited<ReturnType<AutomationActionExecutor['execute']>>;
      for (let attempt = 1; ; attempt += 1) {
        run = { ...run, attemptNumber: attempt };
        saveAutomationRun(run);
        this.appendRunEvent(run, 'action.started', `Running ${automation.action.kind} action`, {
          actionKind: automation.action.kind,
          safety: automation.safety ?? { mode: 'auto_apply' },
          attempt,
          maxAttempts,
        });
        task = await withLocalAppRunAuthority(run.id, controller.signal, executionSignal => this.executor.execute(automation, run, executionSignal, {
          onRunPatch: (patch) => {
            const previousDeadline = run.deadlineAtMs;
            run = { ...run, ...patch };
            saveAutomationRun(run);
            if (patch.deadlineAtMs !== undefined && patch.deadlineAtMs !== previousDeadline) {
              this.appendRunEvent(run, 'run.deadline_resolved', 'Automation deadline resolved', {
                deadlineAtMs: patch.deadlineAtMs,
                timeoutMs: patch.deadlineAtMs - startedAtMs,
              });
            }
          },
        }, { triggerEvent }));
        // A timeout consumes the shared automation deadline, so only ordinary
        // failures can start another attempt within the same run.
        const retryable = task.status === 'failed'
          && this.executor.canRetry(automation.action.kind, task.error);
        if (!retryable || attempt >= maxAttempts || controller.signal.aborted) break;
        const delayMs = Math.min(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), 30_000);
        this.appendRunEvent(run, 'action.retry_scheduled', 'Automation action retry scheduled', {
          attempt,
          nextAttempt: attempt + 1,
          maxAttempts,
          delayMs,
          status: task.status,
          error: task.error,
        });
        await this.waitForRetry(delayMs, controller.signal);
      }
      this.deliveryRouter.validateArtifacts(task.artifacts ?? []);
      status = task.status;
      error = task.error;
      artifacts = task.artifacts;
      const persistedRun = getAutomationRun(run.id);
      if (persistedRun) run = { ...run, ...persistedRun };
      this.appendRunEvent(
        run,
        status === 'succeeded' ? 'action.completed' : 'action.failed',
        status === 'succeeded'
          ? `${automation.action.kind} action completed`
          : `${automation.action.kind} action ${status}`,
        {
          summary: task.summary,
          error: task.error,
          conversationId: task.conversationId ?? run.conversationId,
          model: task.model,
        },
      );
      run = {
        ...run,
        status,
        summary: task.summary,
        error,
        conversationId: task.conversationId ?? run.conversationId,
        model: task.model,
        deadlineAtMs: task.deadlineAtMs ?? run.deadlineAtMs,
        termination: task.termination ?? (status === 'succeeded'
          ? { reason: 'completed', cancellationConfirmed: true }
          : status === 'failed'
            ? { reason: 'failed', cancellationConfirmed: true }
            : run.termination),
      };
      if (task.termination) {
        const now = Date.now();
        run = {
          ...run,
          currentPhase: 'cancelling',
          cancelRequestedAtMs: run.cancelRequestedAtMs ?? now,
          cancelConfirmedAtMs: task.termination.cancellationConfirmed ? now : undefined,
        };
        this.appendRunEvent(
          run,
          task.termination.cancellationConfirmed ? 'run.cancel_confirmed' : 'run.cancellation_unconfirmed',
          task.termination.cancellationConfirmed
            ? 'Automation cancellation confirmed'
            : 'Automation cancellation was not confirmed within the cleanup grace period',
          { termination: task.termination },
        );
      }
    } catch (err) {
      const persistedRun = getAutomationRun(run.id);
      if (persistedRun) run = { ...run, ...persistedRun };
      error = err instanceof Error ? err.message : String(err);
      const deadlineExceeded = run.deadlineAtMs !== undefined && Date.now() >= run.deadlineAtMs;
      status = controller.signal.aborted ? 'cancelled' : deadlineExceeded ? 'timeout' : 'failed';
      this.appendRunEvent(run, 'action.failed', `Automation run ${status}`, {
        error,
      });
      run = {
        ...run,
        status,
        error,
        termination: {
          reason: status === 'cancelled'
            ? 'user_cancelled'
            : status === 'timeout'
              ? 'deadline_exceeded'
              : 'failed',
          component: run.termination?.component,
          cancellationConfirmed: status !== 'cancelled' || controller.signal.aborted,
        },
      };
    } finally {
      const endedAtMs = Date.now();
      run = {
        ...run,
        status,
        endedAtMs,
        durationMs: endedAtMs - startedAtMs,
        currentPhase: 'completed',
      };
      this.activeRuns.delete(initialRun.id);
      this.leaseHeartbeats.stop(initialRun.id);
      run = {
        ...run,
        heartbeatAtMs: endedAtMs,
        leaseOwner: undefined,
        leaseExpiresAtMs: undefined,
      };
      runSqliteWriteTransaction(() => {
        saveAutomationRun(run);
        this.appendRunEvent(run, 'run.completed', `Automation run ${status}`, { status, durationMs: run.durationMs, error });
        this.finishAutomationRun(automation.id, run.id, status, error, endedAtMs);
        afterSqliteCommit(() => this.deps.onAutomationChanged?.(automation.id));
        this.deliveryRouter.enqueue(run, automation, artifacts);
      });
      this.refreshSchedule();
      this.eventDispatcher.runCompleted(run);
      this.deliveryRouter.dispatchInBackground();
    }
  }

  private async recoverInterruptedRuns(): Promise<void> {
    const recoverable = listUnfinishedAutomationRuns();
    for (const run of recoverable) {
      const automation = getAutomation(run.automationId);
      if (run.status === 'queued' && automation?.state.runningRunId === run.id && getAutomationRunRequest(run.id)) {
        this.appendRunEvent(run, 'run.recovered', 'Queued automation run recovered after restart', {
          previousLeaseOwner: run.leaseOwner,
        });
        this.dispatchQueuedRun(run.id);
        continue;
      }

      const now = Date.now();
      const status: AutomationRunStatus = run.status === 'cancelling' ? 'cancelled' : 'failed';
      const error = run.status === 'cancelling'
        ? 'Cancellation interrupted by gateway restart'
        : 'Automation execution interrupted by gateway restart';
      const recovered: AutomationRun = {
        ...run,
        status,
        error,
        endedAtMs: now,
        durationMs: run.startedAtMs ? now - run.startedAtMs : undefined,
        currentPhase: 'completed',
        heartbeatAtMs: now,
        leaseOwner: undefined,
        leaseExpiresAtMs: undefined,
        termination: {
          reason: status === 'cancelled' ? 'user_cancelled' : 'failed',
          component: 'automation',
          cancellationConfirmed: false,
        },
      };
      saveAutomationRun(recovered);
      this.appendRunEvent(recovered, 'run.recovered', error, {
        previousLeaseOwner: run.leaseOwner,
        previousLeaseExpiresAtMs: run.leaseExpiresAtMs,
      });
      this.appendRunEvent(recovered, 'run.completed', `Automation run ${status}`, { status, error });
      if (automation) {
        this.finishAutomationRun(automation.id, run.id, status, error, now);
        this.deliveryRouter.enqueue(recovered, automation);
      }
    }
  }

  private waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, delayMs);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason ?? new Error('Automation run was cancelled'));
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private appendRunEvent(
    run: Pick<AutomationRun, 'id' | 'automationId'>,
    type: AutomationRunEventType,
    message: string,
    data?: unknown,
  ): void {
    appendAutomationRunEvent({
      id: randomUUID(),
      runId: run.id,
      automationId: run.automationId,
      type,
      message,
      data,
      createdAtMs: Date.now(),
    });
  }

  private finishAutomationRun(
    automationId: string,
    runId: string,
    status: AutomationRunStatus,
    error: string | undefined,
    finishedAtMs: number,
  ): void {
    const current = getAutomation(automationId);
    if (!current || current.state.runningRunId !== runId) return;
    const failed = status === 'failed' || status === 'timeout';
    const consecutiveFailures = failed ? (current.state.consecutiveFailures ?? 0) + 1 : 0;
    const explicitDisableAfter = current.reliability?.disableAfterConsecutiveFailures;
    const disableAfter = resolveEffectiveDisableAfterFailures(current, error);
    const shouldDisable = disableAfter != null && consecutiveFailures >= disableAfter;
    const autoPausedByCloudGuard = shouldDisable && explicitDisableAfter == null;
    const finalError = autoPausedByCloudGuard
      ? `${error ?? 'Automation run failed'} (auto-paused after ${consecutiveFailures} consecutive failures to protect Credits)`
      : error;
    if (autoPausedByCloudGuard) {
      log.warn(
        { automationId, runId, consecutiveFailures, disableAfter, error },
        `Auto-paused Cloud automation after ${consecutiveFailures} consecutive failures`,
      );
    }
    const completedOnce = current.trigger.kind === 'schedule' && current.trigger.schedule.kind === 'once'
      && getAutomationRun(runId)?.manual === false;
    const next: Automation = {
      ...current,
      enabled: shouldDisable || completedOnce ? false : current.enabled,
      state: {
        ...current.state,
        lastRunAtMs: finishedAtMs,
        lastRunStatus: status,
        lastError: finalError,
        consecutiveFailures,
      },
      updatedAtMs: shouldDisable || completedOnce ? Math.max(finishedAtMs, current.updatedAtMs + 1) : current.updatedAtMs,
    };
    delete next.state.runningRunId;
    next.state.nextRunAtMs = computeNextAutomationRunAtMs(next, finishedAtMs);
    saveAutomation(next);
  }

}

/**
 * Resolve consecutive-failure auto-pause threshold.
 * In Cloud Cell mode, unattended automations without an explicit threshold auto-pause
 * after 3 consecutive failures (or 2 consecutive Credit budget exhaustion failures).
 */
export function resolveEffectiveDisableAfterFailures(
  automation: Pick<Automation, 'reliability'>,
  error: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  if (automation.reliability?.disableAfterConsecutiveFailures != null) {
    return automation.reliability.disableAfterConsecutiveFailures;
  }
  if (!isCloudCellMode(env)) return undefined;
  return error && isCloudCreditBudgetExhausted(error) ? 2 : 3;
}

function readAutomationEventFromRunEvent(event: AutomationRunEvent): AutomationEvent | null {
  if (!event.data || typeof event.data !== 'object' || Array.isArray(event.data)) return null;
  const raw = (event.data as { event?: unknown }).event;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as Partial<AutomationEvent>;
  if (typeof candidate.type !== 'string' || !candidate.type.trim()) return null;
  return {
    type: candidate.type,
    source: typeof candidate.source === 'string' ? candidate.source : undefined,
    payload: candidate.payload && typeof candidate.payload === 'object' && !Array.isArray(candidate.payload)
      ? candidate.payload as Record<string, unknown>
      : undefined,
    occurredAtMs: typeof candidate.occurredAtMs === 'number' ? candidate.occurredAtMs : undefined,
  };
}
