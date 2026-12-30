import {
  parseUserTurnDocument,
  renderUserTurnDocument,
  type MessageReplyToInput,
  type ResolvedMessageReplyTo,
  type SecretRequestView,
  type SessionInputControlCommand,
} from '@xopcai/gateway-contract';
import { resolveReplyToInTranscript } from '../../session/reply-to-resolver.js';
import crypto from 'node:crypto';
import { consumeBrowserAssistance, finishBrowserAssistance, queueBrowserAssistance, reconcileBrowserAssistance } from '../../browser/assistance.js';
import { isDeepStrictEqual } from 'node:util';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import type { ConnectionWait } from '@xopcai/gateway-contract';

import { acceptSessionInputControl, hasSessionInputControlOperation, readSessionInputControl, SessionInputControlConflict } from '../../storage/sqlite/session-input-control-repository.js';
import { injectSourceContextsIntoUserMessage } from '../../agent/source-context/injector.js';
import { findSessionInputByRunId, type SessionInput } from '../../storage/sqlite/session-input-repository.js';
import { consumeConnectionResume, publishConnectionWait, getActiveConnectionWait, getConnectionWait, hasPendingConnectionMessages, interruptedConnectionMessage, cancelConnectionObjective, reconcileConnectionWaits } from '../../storage/sqlite/connection-wait-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { emitSessionTranscriptUpdate } from '../../session/transcript-events.js';
import { isNaturalVoiceDelegation } from '../../session/voice-transcript.js';
import { readCurrentTranscriptId } from '../../storage/sqlite/session-instance-repository.js';
import {
  consumeClarificationResume,
  getActiveClarification,
  supersedeActiveClarification,
} from '../../storage/sqlite/clarification-wait-repository.js';
import {
  cancelActiveSecretRequests,
  consumeSecretResume,
} from '../../storage/sqlite/secret-request-repository.js';
import { SessionInstanceChangedError } from '../../storage/sqlite/session-input-repository.js';
import type { UserTurnAttachment } from '../user-turn-input.js';
import {
  summarizeSourceContext,
  type AgentSourceContext,
  type TurnContextRef,
} from '../../agent/source-context/types.js';
import {
  cancelQueuedSessionInput,
  claimNextSessionInput,
  findSessionInput,
  finishSessionInputRun,
  getSessionInputState,
  getSessionInputById,
  insertSessionInput,
  mutateQueuedSessionInput,
  recoverSessionInputState,
  replaceLatestSessionTurnAndQueueInput,
  setSessionInputStatus,
  validateLatestSessionTurnTarget,
  type SessionInputDelivery,
  type SessionInputState,
} from '../../storage/sqlite/index.js';
import { deleteMediaUrisNoLongerReferenced } from '../../media/session-references.js';
import { createLogger } from '../../utils/logger.js';
import { fitSourceContextsToBudget } from '../../agent/source-context/budget.js';
import type { GatewayPrincipal } from '../security/gateway-principal.js';
import { isDeviceExecutionInputOwner, recordDeviceExecutionActor } from '../../endpoint-tools/execution-actor.js';
import {
  activeExternalTurnReplacements, getExternalTurnReplacement, listActiveExternalTurnReplacementConversations, updateExternalTurnReplacement,
  type ReplaceLatestSessionTurnInput,
} from '../../storage/sqlite/session-turn-replace-repository.js';
import {
  getExternalConversationAgent,
  isExternalRollbackNotAppliedError,
  restoreSessionTurnCheckpoint,
  rollbackExternalSession,
} from '../../agent/external/index.js';
import { TaskApplicationService } from '../../tasks/task-application-service.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { reconcileRestartSentinels } from './restart-recovery.js';

// Never replay queued handbacks from a retired device session as fresh user requests.
const RETIRED_RESUME_PREFIX = 'computer-assistance:';

const log = createLogger('SessionInputCoordinator');
const MAX_PENDING_INPUTS = 10;

function connectionControl(input: SubmitSessionInput, wait: ConnectionWait): 'continue' | 'cancel' | undefined {
  if (input.attachments?.length || input.contextRefs?.length || input.sourceContexts?.some(source => source.kind !== 'device_context')
    || (input.origin.type === 'system' && input.origin.source !== 'cli')) return undefined;
  const text = input.content.trim().toLowerCase().replace(/[。.!！?？]+$/u, '').trim();
  if (/^(?:继续|继续看下|继续看看|继续这个目标|继续原目标|continue|resume)$/u.test(text)) {
    if (text !== '继续原目标' && (hasPendingConnectionMessages(wait) || getActiveClarification(wait.conversationId))) return undefined;
    return 'continue';
  }
  if (/^(?:取消这个目标|取消原目标|取消当前目标|cancel this objective|cancel the original objective)$/u.test(text)) return 'cancel';
  return undefined;
}

function connectionInputPayload(wait: ConnectionWait | undefined, control: 'continue' | 'cancel' | undefined): SessionInput['payload'] {
  if (!wait) return undefined;
  if (control) return { waitId: wait.id, objectiveRevision: wait.objectiveRevision, connectionAction: control };
  if (wait.status !== 'closed') return { waitId: wait.id, objectiveRevision: wait.objectiveRevision, connectionBarrier: true };
  return undefined;
}

function sameAppContext(input: SubmitSessionInput, existing: SessionInput): boolean {
  const identity = (sources?: AgentSourceContext[]) => sources?.filter(source => source.kind === 'app_context' || source.kind === 'device_context')
    .map(source => ({ snapshot: source.appContext, principal: source.appContextGrant?.principal.principalId, interactionCapabilities: source.interactionCapabilities })) ?? [];
  return isDeepStrictEqual(input.origin, existing.origin)
    && isDeepStrictEqual(identity(input.sourceContexts), identity(existing.contextSnapshots));
}

function steeringText(content: string, contexts?: AgentSourceContext[]): string {
  const document = parseUserTurnDocument(content);
  if (document) content = renderUserTurnDocument(document, refId => contexts?.find(context => context.refId === refId)?.title ?? null);
  if (!contexts?.length) return content;
  const message = injectSourceContextsIntoUserMessage({ role: 'user', content, timestamp: Date.now() } as AgentMessage, contexts);
  const enriched = (message as { content: string | Array<{ type: string; text?: string }> }).content;
  return typeof enriched === 'string' ? enriched : enriched.filter(part => part.type === 'text').map(part => part.text ?? '').join('\n');
}

function contextRefsMatchFrozenSnapshot(
  requested: readonly TurnContextRef[],
  frozen: SessionInputState['inputs'][number]['contextRefs'],
): boolean {
  const editable = frozen?.filter(ref => ref.kind === 'result' || ref.kind === 'note' || ref.kind === 'task'
    || ref.kind === 'file' || ref.kind === 'session' || ref.kind === 'browser_tab') ?? [];
  if (requested.length !== editable.length) return false;
  return requested.every((ref, index) => {
    const snapshot = editable[index];
    return snapshot?.kind === ref.kind
      && snapshot.sourceId === ref.sourceId
      && snapshot.refId === ref.refId
      && ref.expectedVersion === snapshot.version;
  });
}

export type SubmitSessionInput = {
  controlVersion?: number;
  expectedTranscriptId?: string;
  conversationId: string;
  clientMessageId: string;
  delivery: SessionInputDelivery;
  /** False explicitly defers a Personal AI message or requests cooperative steering. */
  interrupt?: boolean;
  content: string;
  attachments?: UserTurnAttachment[];
  contextRefs?: TurnContextRef[];
  replyTo?: MessageReplyToInput;
  sourceContexts?: AgentSourceContext[];
  thinking?: string;
  origin: TurnOrigin;
};

export interface SubmitSessionInputOptions {
  /** Persist related state in the same transaction as a new input. Throw to roll both back. */
  commitWithInput?: () => void;
}

type ReplaceTurnFailure = {
  ok: false;
  code: 'BAD_REQUEST' | 'TARGET_NOT_FOUND' | 'NOT_LATEST' | 'SESSION_BUSY' | 'CONTEXT_UNAVAILABLE' | 'ROLLBACK_FAILED';
  message?: string;
};

export type ReplaceLatestTurnInput = SubmitSessionInput & {
  targetTurnId: string;
};

export class SessionInputCoordinator {
  private readonly pendingSubmissions = new Map<string, number>();
  private readonly resumeAfter = new Map<string, number>();
  private readonly draining = new Set<string>();
  private readonly submissionTails = new Map<string, Promise<void>>();
  private readonly pendingConnectionStops = new Set<string>();
  private readonly activeRunSettlements = new Map<string, Promise<void>>();
  private restarting = false;

  beginRestartShutdown(): void {
    this.restarting = true;
  }

  async waitForActiveSettlements(timeoutMs = 1_500): Promise<void> {
    const pending = [...this.activeRunSettlements.values()];
    if (pending.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  constructor(private readonly deps: {
    prioritizeInput?: (input: SubmitSessionInput) => boolean;
    resolveRunId?: (input: SessionInput) => string | undefined;
    onInputSettled?: (
      input: SessionInput,
      status: 'completed' | 'failed' | 'cancelled' | 'suspended' | 'interrupted',
      error?: string,
    ) => void;
    interrupt?: (conversationId: string, runId: string, reason?: 'connection_cancel' | 'user_stop' | 'browser_suspend') => Promise<void>;
    coalesceWindowMs?: number;
    onInputReceived?: (conversationId: string) => void;
    onTurnCompleted?: (conversationId: string, runId: string, completedAtMs: number) => void;
    beforeExecute?: (input: SessionInput) => Promise<boolean>;
    continueConnection?: (wait: ConnectionWait, idempotencyKey: string) => Promise<void>;
    cancelConnection?: (wait: ConnectionWait) => void;
    onSecretRequestsUpdated?: (requests: SecretRequestView[]) => void;
    sessionExists: (conversationId: string) => Promise<boolean>;
    execute: (input: {
      inputReceivedAtMs?: number;
      inputIdentity: { inputId: string; clientMessageId: string };
      runId: string;
      taskRunId?: string;
      conversationId: string;
      content: string;
      attachments?: UserTurnAttachment[];
      sourceContexts?: AgentSourceContext[];
      replyTo?: ResolvedMessageReplyTo;
      thinking?: string;
      origin: TurnOrigin;
    }) => Promise<{ status: string; summary: string }>;
    prepareAttachments: (
      conversationId: string,
      attachments?: UserTurnAttachment[],
    ) => Promise<UserTurnAttachment[] | undefined>;
    prepareContexts: (
      conversationId: string,
      contextRefs?: TurnContextRef[],
    ) => Promise<AgentSourceContext[] | undefined>;
    steer: (conversationId: string, content: string, runId?: string, options?: {
      attachments?: UserTurnAttachment[];
      sourceContexts?: AgentSourceContext[];
      replyTo?: ResolvedMessageReplyTo;
      voiceAgentInstruction?: boolean;
      clientMessageId?: string;
      userTurnDocument?: NonNullable<ReturnType<typeof parseUserTurnDocument>>;
      onHandled?: () => void;
    }) => Promise<boolean>;
    emit: (type: string, payload: unknown) => void;
  }) {}

  async control(conversationId: string, command: SessionInputControlCommand) {
    if (!await this.deps.sessionExists(conversationId)) throw new SessionInputControlConflict('Conversation not found');
    const replay = hasSessionInputControlOperation(conversationId, command.operationId);
    if (!replay && command.turnId) {
      const target = validateLatestSessionTurnTarget(conversationId, command.turnId);
      if (!target.ok) throw new SessionInputControlConflict('Only the latest user turn can be edited');
    }
    const row = command.inputId ? getSessionInputById(conversationId, command.inputId) : undefined;
    if (!replay && command.action === 'steer') {
      if (!row) {
        throw new SessionInputControlConflict('This input cannot steer the active reply');
      }
      if (row.contextSnapshots?.some(source => source.kind === 'app_context') && this.deps.beforeExecute) {
        let allowed = false;
        try {
          allowed = await this.deps.beforeExecute(row);
        } catch {
          allowed = false;
        }
        if (!allowed) {
          throw new SessionInputControlConflict('This input cannot steer the active reply');
        }
      }
    }
    const accepted = acceptSessionInputControl(conversationId, command);
    if (command.action === 'steer') {
      if (!accepted.replay && row) {
        try {
          if (await this.steerInput(row, accepted.runId)) {
            supersedeActiveClarification(conversationId);
            const cancelledSecrets = cancelActiveSecretRequests(conversationId);
            if (cancelledSecrets.length > 0) {
              this.deps.onSecretRequestsUpdated?.(cancelledSecrets);
            }
          } else {
            setSessionInputStatus(row.id, 'queued', { effectiveDelivery: 'next', targetRunId: null, error: null });
            void this.drain(conversationId);
          }
        } catch (err) {
          log.warn({ err, conversationId, inputId: row.id }, 'Steering delivery is awaiting confirmation');
        }
      }
      return this.publish(conversationId);
    }
    this.publish(conversationId);
    if (accepted.runId) {
      // Keep the durable stop fence if cancellation fails. Retrying the same operation
      // must never capture or cancel a later run.
      const runId = accepted.runId;
      const settled = this.activeRunSettlements.get(runId);
      const cancellation = Promise.resolve(this.deps.interrupt?.(conversationId, runId, 'user_stop'))
        .then(async () => {
          if (settled) await settled;
        });
      const STOP_HTTP_WAIT_MS = 400;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = await Promise.race([
        cancellation.then(() => false),
        new Promise<boolean>(resolve => {
          timer = setTimeout(() => resolve(true), STOP_HTTP_WAIT_MS);
          timer.unref();
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (timedOut) {
        void cancellation.catch(err => {
          log.warn({ err, conversationId, runId }, 'Background session stop failed');
        });
        return this.publish(conversationId);
      }
    }
    if ((command.action === 'resume' || command.action === 'send') && !accepted.replay) void this.drain(conversationId);
    return this.publish(conversationId);
  }

  isAcceptingInput(conversationId: string): boolean {
    return (this.pendingSubmissions.get(conversationId) ?? 0) > 0;
  }

  snapshot(conversationId: string): SessionInputState {
    return getSessionInputState(conversationId);
  }
  resumeBrowser(conversationId: string, waitId: string, options?: { resumeNote?: string }): void {
    const wait = queueBrowserAssistance(conversationId, waitId, options);
    this.publish(conversationId);
    const activeRunId = this.snapshot(conversationId).activeRunId;
    if (activeRunId && activeRunId === wait.originRunId && this.deps.interrupt) {
      void this.deps.interrupt(conversationId, activeRunId, 'browser_suspend').catch((err) => {
        log.warn({ err, conversationId, runId: activeRunId }, 'Suspended browser run abort on handback failed');
      });
    }
    void this.drain(conversationId);
  }

  kickBrowserInputResume(conversationId: string, originRunId: string): void {
    this.publish(conversationId);
    const activeRunId = this.snapshot(conversationId).activeRunId;
    if (activeRunId && activeRunId === originRunId && this.deps.interrupt) {
      void this.deps.interrupt(conversationId, activeRunId, 'browser_suspend').catch((err) => {
        log.warn({ err, conversationId, runId: activeRunId }, 'Suspended browser input run abort on submit failed');
      });
    }
    void this.drain(conversationId);
  }

  private connectionTarget(conversationId: string, runtime = this.snapshot(conversationId)): ConnectionWait | undefined {
    const active = runtime.activeInputId ? getSessionInputById(conversationId, runtime.activeInputId) : undefined;
    return getActiveConnectionWait(conversationId)
      ?? (active?.kind === 'connection_resume' && active.payload ? getConnectionWait(active.payload.waitId) : undefined);
  }

  async prepareInput(input: SubmitSessionInput) {
    const attachments = await this.deps.prepareAttachments(input.conversationId, input.attachments);
    const resolved = await this.deps.prepareContexts(input.conversationId, input.contextRefs) ?? [];
    const contexts = fitSourceContextsToBudget([...resolved, ...(input.sourceContexts ?? [])]);
    const replyTo = input.replyTo
      ? resolveReplyToInTranscript(input.conversationId, input.replyTo, {
          expectedTranscriptId: input.expectedTranscriptId,
        }) ?? undefined
      : undefined;
    const wait = this.connectionTarget(input.conversationId);
    const control = wait?.principalId === 'local-owner' ? connectionControl(input, wait) : undefined;
    const payload = connectionInputPayload(wait, control);
    return {
      status: 'queued' as const, requestedDelivery: input.delivery, effectiveDelivery: 'next' as const,
      content: input.content.trim(), attachments, contextRefs: contexts.map(summarizeSourceContext),
      interruptRequested: !wait
        && input.interrupt !== false && this.deps.prioritizeInput?.(input) === true,
      contextSnapshots: contexts,
      ...(replyTo ? { replyTo } : {}),
      thinking: input.thinking, origin: input.origin,
      ...(payload ? { payload } : {}),
    };
  }

  async dispatchAcceptedInput(conversationId: string, inputId: string): Promise<void> {
    const input = getSessionInputById(conversationId, inputId);
    if (!input) return;
    await this.runSubmissionExclusive(input.conversationId, async () => {
      const row = getSessionInputById(conversationId, inputId);
      const state = this.snapshot(input.conversationId);
      if (!row || row.status !== 'queued' || state.control.paused
        || (row.taskRunId && row.effectiveDelivery === 'steer')) return;
      if (row.payload?.connectionAction === 'cancel') this.completeConnectionCancellation(row);
      if (row.payload?.connectionAction || this.connectionTarget(row.conversationId, state)) {
        this.requestConnectionStop(row);
        return;
      }
      if (row.interruptRequested) {
        this.prioritizeAcceptedInput(row, state);
        return;
      }
      if (row.requestedDelivery !== 'steer'
        || !state.activeRunId
        || (state.preparation && state.preparation.state !== 'ready')) return;
      setSessionInputStatus(row.id, 'injecting', { effectiveDelivery: 'steer', targetRunId: state.activeRunId });
      try {
        if (!await this.steerInput(row, state.activeRunId)) {
          setSessionInputStatus(row.id, 'queued', { effectiveDelivery: 'next', targetRunId: null, error: null });
          void this.drain(row.conversationId);
        }
      } catch (error) {
        // An ambiguous injection must not be executed again as a queued turn.
        log.warn({ err: error, conversationId: row.conversationId, inputId }, 'Accepted steering input awaits execution recovery');
      }
      this.publish(row.conversationId);
    });
  }

  private prioritizeAcceptedInput(row: SessionInput, runtime: SessionInputState): void {
    const conversationId = row.conversationId;
    const now = Date.now();
    // An idle conversation can start immediately. Once an interruption opens
    // a window, retain it for the rest of the burst even if the old run ends.
    if (runtime.activeRunId || (this.resumeAfter.get(conversationId) ?? 0) > now) {
      this.resumeAfter.set(conversationId, now + (this.deps.coalesceWindowMs ?? 200));
    }
    this.publish(conversationId);
    if (runtime.activeRunId && this.deps.interrupt) {
      this.deps.emit('session.input-interrupt', { conversationId, runId: runtime.activeRunId, inputId: row.id });
      // Only interrupt after validation and durable acceptance. Never cancel delegated Tasks here.
      void this.deps.interrupt(conversationId, runtime.activeRunId).catch(err => {
        log.warn({ err, conversationId, runId: runtime.activeRunId }, 'Conversation interruption failed; accepted input remains queued');
      });
    }
    void this.drain(conversationId);
  }

  notifyStateChanged(conversationId: string): SessionInputState {
    return this.publish(conversationId);
  }

  private readonly stateListeners = new Map<string, Set<() => void>>();

  subscribeState(conversationId: string, listener: () => void): () => void {
    let listeners = this.stateListeners.get(conversationId);
    if (!listeners) {
      listeners = new Set();
      this.stateListeners.set(conversationId, listeners);
    }
    listeners.add(listener);
    return () => {
      const current = this.stateListeners.get(conversationId);
      current?.delete(listener);
      if (current?.size === 0) this.stateListeners.delete(conversationId);
    };
  }

  private publish(conversationId: string): SessionInputState {
    const state = this.snapshot(conversationId);
    this.deps.emit('session.input-state', state);
    for (const listener of this.stateListeners.get(conversationId) ?? []) {
      try { listener(); } catch { /* listener error isolated */ }
    }
    return state;
  }

  private async runSubmissionExclusive<T>(conversationId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.submissionTails.get(conversationId) ?? Promise.resolve();
    let release = () => {};
    const current = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => current);
    this.submissionTails.set(conversationId, tail);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.submissionTails.get(conversationId) === tail) this.submissionTails.delete(conversationId);
    }
  }

  async withSubmission<T>(conversationId: string, operation: () => Promise<T>): Promise<T> {
    this.pendingSubmissions.set(conversationId, (this.pendingSubmissions.get(conversationId) ?? 0) + 1);
    try {
      this.deps.onInputReceived?.(conversationId);
      return await operation();
    } finally {
      const remaining = (this.pendingSubmissions.get(conversationId) ?? 1) - 1;
      if (remaining) this.pendingSubmissions.set(conversationId, remaining);
      else this.pendingSubmissions.delete(conversationId);
      void this.drain(conversationId);
    }
  }

  async submit(input: SubmitSessionInput, options?: SubmitSessionInputOptions): Promise<
    | { ok: true; effectiveDelivery: SessionInputDelivery; state: SessionInputState }
    | { ok: false; code: 'BAD_REQUEST' | 'QUEUE_FULL' | 'CONTEXT_UNAVAILABLE' | 'SESSION_CHANGED' }
  > {
    input = structuredClone(input);
    const conversationId = input.conversationId.trim();
    try {
      return await this.withSubmission(conversationId, () =>
        this.runSubmissionExclusive(conversationId, () => this.submitLocked({ ...input, conversationId }, options)));
    } catch (error) {
      if (error instanceof SessionInstanceChangedError) return { ok: false, code: 'SESSION_CHANGED' };
      throw error;
    }
  }

  /** Atomically verify the conversation is idle and submit an input inside the exclusive lock. */
  async submitIfIdle<Reason extends string>(
    input: SubmitSessionInput,
    getBusyReason: () => Reason | null,
  ): Promise<
    | { ok: true; effectiveDelivery: SessionInputDelivery; state: SessionInputState; sessionInputId?: string }
    | { ok: false; code: 'SESSION_BUSY'; skipReason: Reason }
    | { ok: false; code: 'BAD_REQUEST' | 'QUEUE_FULL' | 'CONTEXT_UNAVAILABLE' | 'SESSION_CHANGED' }
  > {
    input = structuredClone(input);
    const conversationId = input.conversationId.trim();
    try {
      return await this.withSubmission(conversationId, () =>
        this.runSubmissionExclusive(conversationId, async () => {
          const skipReason = getBusyReason();
          if (skipReason) return { ok: false as const, code: 'SESSION_BUSY' as const, skipReason };
          const result = await this.submitLocked({ ...input, conversationId });
          if (!result.ok) return result;
          const persisted = findSessionInput(conversationId, input.clientMessageId.trim());
          return { ...result, sessionInputId: persisted?.id };
        }));
    } catch (error) {
      if (error instanceof SessionInstanceChangedError) return { ok: false, code: 'SESSION_CHANGED' };
      throw error;
    }
  }

  async replaceLatestTurn(
    input: ReplaceLatestTurnInput,
    beforeReplace: (allowAbort: boolean) => Promise<void>,
    actor?: GatewayPrincipal,
  ): Promise<
    | { ok: true; effectiveDelivery: 'next'; state: SessionInputState }
    | ReplaceTurnFailure
  > {
    input = structuredClone(input);
    const conversationId = input.conversationId.trim();
    const replaced = await this.withSubmission(conversationId, () => this.runSubmissionExclusive<
      | { ok: true; effectiveDelivery: 'next' }
      | ReplaceTurnFailure
    >(conversationId, async () => {
      const clientMessageId = input.clientMessageId.trim();
      const content = input.content.trim();
      const targetTurnId = input.targetTurnId.trim();
      if (!conversationId || !clientMessageId || !targetTurnId
        || (!content && !input.attachments?.length && !input.sourceContexts?.length && !input.contextRefs?.length)) {
        return { ok: false, code: 'BAD_REQUEST' };
      }
      if (!await this.deps.sessionExists(conversationId)) return { ok: false, code: 'BAD_REQUEST' };

      const existing = findSessionInput(conversationId, clientMessageId);
      if (existing) {
        input.origin = existing.origin;
        if (!sameAppContext(input, existing)) return { ok: false, code: 'CONTEXT_UNAVAILABLE' };
        return { ok: true, effectiveDelivery: 'next' } as const;
      }

      const externalAgent = getExternalConversationAgent(conversationId);
      if (externalAgent && targetTurnId.startsWith('steer:')) return { ok: false, code: 'BAD_REQUEST' };
      const pending = getExternalTurnReplacement(conversationId);
      if (pending) {
        if (pending.input.clientMessageId !== clientMessageId || pending.input.targetTurnId !== targetTurnId
          || (actor && !isDeviceExecutionInputOwner(conversationId, clientMessageId, actor))) {
          return { ok: false, code: 'SESSION_BUSY', message: 'External turn replacement is pending recovery.' };
        }
        if (!await this.recoverExternalReplacement(conversationId, pending)) {
          return {
            ok: false,
            code: 'ROLLBACK_FAILED',
            message: pending.state === 'rolling_back'
              ? 'External rollback could not be confirmed. Reset the session before continuing.'
              : 'External rollback is incomplete. Resolve the workspace conflict or reset the session.',
          };
        }
        if (pending.state !== 'reserved') return { ok: true, effectiveDelivery: 'next' };
      }
      const target = validateLatestSessionTurnTarget(conversationId, targetTurnId, input.expectedTranscriptId);
      if (target.ok === false) return target;

      const original = targetTurnId.startsWith('steer:')
        ? findSessionInput(conversationId, targetTurnId.slice('steer:'.length))
        : findSessionInputByRunId(conversationId, targetTurnId);
      if (original) {
        input.origin = original.origin;
        input.sourceContexts = [...(input.sourceContexts ?? []).filter(source => source.kind !== 'device_context'),
          ...(original.contextSnapshots ?? []).filter(source => source.kind === 'device_context')];
      }
      const attachments = await this.deps.prepareAttachments(conversationId, input.attachments);
      let sourceContexts: AgentSourceContext[] | undefined;
      try {
        const resolved = await this.deps.prepareContexts(conversationId, input.contextRefs) ?? [];
        sourceContexts = fitSourceContextsToBudget([...resolved, ...(input.sourceContexts ?? [])]);
      } catch (err) {
        log.warn({ err, conversationId }, 'Session input context preparation failed');
        return { ok: false, code: 'CONTEXT_UNAVAILABLE' };
      }
      const controlState = readSessionInputControl(conversationId);
      if (input.controlVersion !== undefined && input.controlVersion !== controlState.version) throw new SessionInputControlConflict('Queue control changed');
      if ((controlState.paused || input.controlVersion !== undefined) && controlState.phase !== 'idle') return { ok: false, code: 'SESSION_BUSY' };
      await beforeReplace(input.controlVersion === undefined);
      const replyTo = input.replyTo
        ? resolveReplyToInTranscript(conversationId, input.replyTo, { expectedTranscriptId: input.expectedTranscriptId }) ?? undefined
        : original?.replyTo;
      const replacement = {
        conversationId,
        targetTurnId,
        expectedTranscriptId: input.expectedTranscriptId,
        controlVersion: input.controlVersion,
        clientMessageId,
        content,
        attachments,
        contextRefs: sourceContexts?.map(summarizeSourceContext),
        contextSnapshots: sourceContexts,
        ...(replyTo ? { replyTo } : {}),
        thinking: input.thinking,
        origin: input.origin,
      };
      if (externalAgent) {
        const reserved = runSqliteWriteTransaction(() => {
          const intent = replaceLatestSessionTurnAndQueueInput(replacement, 'reserve');
          if (intent.ok && !intent.idempotent && actor) recordDeviceExecutionActor(conversationId, clientMessageId, actor);
          return intent;
        });
        if (reserved.ok === false) return reserved;
        if (reserved.idempotent) return { ok: true, effectiveDelivery: 'next' } as const;
        const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId)!;
        replacement.expectedTranscriptId = transcriptId;
        activeExternalTurnReplacements.add(conversationId);
        try {
          await restoreSessionTurnCheckpoint(conversationId, targetTurnId, 'before', { optional: true, checkOnly: true });
          updateExternalTurnReplacement(transcriptId, 'rolling_back');
          if (!await rollbackExternalSession(conversationId, 1, { expectedTranscriptId: transcriptId, targetTurnId })) {
            throw new Error('External runtime changed before rollback.');
          }
          updateExternalTurnReplacement(transcriptId, 'native_rolled_back');
          await restoreSessionTurnCheckpoint(conversationId, targetTurnId, 'before', { optional: true });
          updateExternalTurnReplacement(transcriptId, 'rolled_back');
        } catch (err) {
          const failure = err instanceof Error ? err.message : String(err);
          const state = getExternalTurnReplacement(conversationId)?.state;
          const rollbackNotApplied = state === 'reserved'
            || (state === 'rolling_back' && isExternalRollbackNotAppliedError(err));
          if (rollbackNotApplied) updateExternalTurnReplacement(transcriptId);
          log.warn({ err, conversationId, targetTurnId, state, rollbackNotApplied }, 'External turn replacement rollback failed');
          const message = rollbackNotApplied || state === 'native_rolled_back'
            ? failure : 'External rollback could not be confirmed. Reset the session before continuing.';
          return { ok: false, code: 'ROLLBACK_FAILED', message };
        } finally {
          activeExternalTurnReplacements.delete(conversationId);
        }
      }
      const result = runSqliteWriteTransaction(() => {
        const accepted = replaceLatestSessionTurnAndQueueInput(replacement, externalAgent ? 'complete' : undefined);
        if (accepted.ok && !accepted.idempotent && actor && !externalAgent) recordDeviceExecutionActor(conversationId, clientMessageId, actor);
        return accepted;
      });
      if (result.ok === false) return externalAgent
        ? { ok: false, code: 'ROLLBACK_FAILED', message: 'External rollback is confirmed but the edit is still pending. Retry the same replacement.' }
        : result;

      await this.cleanupReplacedTurn(replacement, result);
      return { ok: true, effectiveDelivery: 'next' } as const;
    }));
    if (replaced.ok === false) return replaced;
    return { ...replaced, state: this.publish(conversationId) };
  }

  private async cleanupReplacedTurn(
    input: ReplaceLatestSessionTurnInput,
    result: Extract<ReturnType<typeof replaceLatestSessionTurnAndQueueInput>, { ok: true }>,
  ): Promise<void> {
    if (result.idempotent) return;
    cancelConnectionObjective(input.conversationId);
    supersedeActiveClarification(input.conversationId);
    const cancelledSecrets = cancelActiveSecretRequests(input.conversationId);
    if (cancelledSecrets.length > 0) this.deps.onSecretRequestsUpdated?.(cancelledSecrets);
    await deleteMediaUrisNoLongerReferenced({
      removed: result.removedMessages,
      remaining: [...result.remainingMessages, { role: 'user', content: input.content, media: input.attachments } as unknown as AgentMessage],
    });
  }

  /** A lost provider reply leaves rollback uncertain and requires a session reset. */
  private async recoverExternalReplacement(
    conversationId: string,
    replacement: NonNullable<ReturnType<typeof getExternalTurnReplacement>>,
  ): Promise<boolean> {
    if (replacement.state === 'rolling_back' || activeExternalTurnReplacements.has(conversationId)) return false;
    const { expectedTranscriptId, targetTurnId } = replacement.input;
    if (replacement.state === 'reserved') {
      updateExternalTurnReplacement(expectedTranscriptId);
      return true;
    }

    activeExternalTurnReplacements.add(conversationId);
    try {
      if (replacement.state === 'native_rolled_back') {
        await restoreSessionTurnCheckpoint(conversationId, targetTurnId, 'before', { optional: true });
        updateExternalTurnReplacement(expectedTranscriptId, 'rolled_back');
      }
      const result = replaceLatestSessionTurnAndQueueInput(replacement.input, 'complete');
      if (!result.ok) return false;
      await this.cleanupReplacedTurn(replacement.input, result);
      this.publish(conversationId);
      return true;
    } catch (err) {
      log.warn({ err, conversationId, targetTurnId }, 'External turn replacement recovery failed');
      return false;
    } finally {
      activeExternalTurnReplacements.delete(conversationId);
    }
  }

  private async submitLocked(input: SubmitSessionInput, options?: SubmitSessionInputOptions): Promise<
    | { ok: true; effectiveDelivery: SessionInputDelivery; state: SessionInputState }
    | { ok: false; code: 'BAD_REQUEST' | 'QUEUE_FULL' | 'CONTEXT_UNAVAILABLE' | 'SESSION_CHANGED' }
  > {
    const conversationId = input.conversationId;
    if (getExternalTurnReplacement(conversationId)) return { ok: false, code: 'SESSION_CHANGED' };
    const clientMessageId = input.clientMessageId.trim();
    const content = input.content.trim();
    if (!conversationId || !clientMessageId || clientMessageId.startsWith(RETIRED_RESUME_PREFIX)
      || (!content && !input.attachments?.length && !input.sourceContexts?.length && !input.contextRefs?.length)) {
      return { ok: false, code: 'BAD_REQUEST' };
    }
    if (!await this.deps.sessionExists(conversationId)) return { ok: false, code: 'BAD_REQUEST' };

    const existing = findSessionInput(conversationId, clientMessageId);
    if (existing) {
      if (!sameAppContext(input, existing)) return { ok: false, code: 'CONTEXT_UNAVAILABLE' };
      return { ok: true, effectiveDelivery: existing.effectiveDelivery, state: this.snapshot(conversationId) };
    }
    if (this.snapshot(conversationId).inputs.length >= MAX_PENDING_INPUTS) {
      return { ok: false, code: 'QUEUE_FULL' };
    }

    const attachments = await this.deps.prepareAttachments(conversationId, input.attachments);
    let sourceContexts: AgentSourceContext[] | undefined;
    try {
      const resolved = await this.deps.prepareContexts(conversationId, input.contextRefs) ?? [];
      sourceContexts = fitSourceContextsToBudget([...resolved, ...(input.sourceContexts ?? [])]);
    } catch (err) {
      log.warn({ err, conversationId }, 'Session input context preparation failed');
      return { ok: false, code: 'CONTEXT_UNAVAILABLE' };
    }
    const replyTo = input.replyTo
      ? resolveReplyToInTranscript(conversationId, input.replyTo, { expectedTranscriptId: input.expectedTranscriptId }) ?? undefined
      : undefined;
    const runtime = this.snapshot(conversationId);
    const wait = this.connectionTarget(conversationId, runtime);
    const control = wait?.principalId === 'local-owner' ? connectionControl(input, wait) : undefined;
    const payload = connectionInputPayload(wait, control);
    const priority = !runtime.control.paused && !wait && input.interrupt !== false && this.deps.prioritizeInput?.(input) === true;
    const canSteer = !runtime.control.paused && !wait && !priority && input.delivery === 'steer'
      && runtime.activeRunId !== undefined;
    const effectiveDelivery: SessionInputDelivery = canSteer ? 'steer' : 'next';
    const row = runSqliteWriteTransaction(() => {
      const row = insertSessionInput({
        expectedTranscriptId: input.expectedTranscriptId ?? (payload ? wait?.transcriptId : undefined),
        id: crypto.randomUUID(),
        conversationId,
        clientMessageId,
        requestedDelivery: input.delivery,
        interruptRequested: priority,
        effectiveDelivery,
        status: canSteer ? 'injecting' : 'queued',
        content,
        attachments,
        contextRefs: sourceContexts?.map(summarizeSourceContext),
        contextSnapshots: sourceContexts,
        ...(replyTo ? { replyTo } : {}),
        thinking: input.thinking,
        origin: input.origin,
        targetRunId: canSteer ? runtime.activeRunId : undefined,
        ...(payload ? { payload } : {}),
      });
      options?.commitWithInput?.();
      if (control === 'cancel') cancelConnectionObjective(conversationId, wait?.id, wait?.objectiveRevision);
      return row;
    });
    if (control === 'cancel') this.completeConnectionCancellation(row);
    this.requestConnectionStop(row);
    supersedeActiveClarification(conversationId);
    const cancelledSecrets = cancelActiveSecretRequests(conversationId);
    if (cancelledSecrets.length > 0) this.deps.onSecretRequestsUpdated?.(cancelledSecrets);
    if (priority) {
      this.prioritizeAcceptedInput(row, runtime);
      return { ok: true, effectiveDelivery: 'next', state: this.publish(conversationId) };
    }
    if (canSteer) {
      const accepted = await this.steerInput(row, runtime.activeRunId);
      if (!accepted) {
        setSessionInputStatus(row.id, 'queued', { effectiveDelivery: 'next', targetRunId: null, error: null });
        void this.drain(conversationId);
        return { ok: true, effectiveDelivery: 'next', state: this.publish(conversationId) };
      }
      return { ok: true, effectiveDelivery: 'steer', state: this.publish(conversationId) };
    }

    void this.drain(conversationId);
    return { ok: true, effectiveDelivery: 'next', state: this.publish(conversationId) };
  }

  async deliverDelegatedTaskSteer(conversationId: string, inputId: string): Promise<void> {
    const row = runSqliteWriteTransaction(() => {
      const input = getSessionInputById(conversationId, inputId);
      if (!input?.taskRunId || !input.targetRunId || input.effectiveDelivery !== 'steer' || input.status !== 'queued') return;
      const state = this.snapshot(conversationId);
      const run = new TaskRunRepository().get(input.taskRunId);
      if (state.activeRunId !== input.targetRunId || state.control.paused || run?.status !== 'running') {
        setSessionInputStatus(input.id, 'interrupted', { error: 'Target task turn stopped accepting steering' });
        return;
      }
      setSessionInputStatus(input.id, 'injecting');
      return input;
    });
    if (!row) return;
    try {
      if (!await this.steerInput(row, row.targetRunId)) {
        const current = getSessionInputById(conversationId, inputId);
        if (current?.status === 'injecting') setSessionInputStatus(inputId, 'interrupted', { error: 'Target task turn ended before steering' });
      }
    } catch (err) {
      // The runtime may already have received the message. Never replay an ambiguous injection.
      log.warn({ err, conversationId, inputId }, 'Delegated steering delivery could not be confirmed');
    } finally {
      this.publish(conversationId);
    }
  }

  private steerInput(row: SessionInput, runId?: string): Promise<boolean> {
    const text = steeringText(row.content, row.contextSnapshots);
    const userTurnDocument = parseUserTurnDocument(row.content);
    const voiceAgentInstruction = isNaturalVoiceDelegation(row);
    const trackDelivery = row.origin.type === 'endpoint' || (row.taskRunId !== undefined && row.effectiveDelivery === 'steer');
    if (!trackDelivery && !voiceAgentInstruction && !row.attachments?.length && !row.contextSnapshots?.length && !row.replyTo) return this.deps.steer(row.conversationId, text, runId);
    return this.deps.steer(row.conversationId, text, runId, {
      attachments: row.attachments as UserTurnAttachment[] | undefined,
      sourceContexts: row.contextSnapshots,
      ...(row.replyTo ? { replyTo: row.replyTo } : {}),
      ...(voiceAgentInstruction ? { voiceAgentInstruction: true } : {}),
      ...(trackDelivery ? {
        clientMessageId: row.clientMessageId,
        ...(userTurnDocument ? { userTurnDocument } : {}),
        onHandled: () => {
          const current = getSessionInputById(row.conversationId, row.id);
          if (current?.status === 'injecting' && current.targetRunId === runId) {
            setSessionInputStatus(row.id, 'completed');
            this.publish(row.conversationId);
          }
        },
      } : {}),
    });
  }

  async drain(conversationId: string): Promise<void> {
    if (this.draining.has(conversationId)) return;
    this.draining.add(conversationId);
    try {
      while (true) {
        if (this.restarting) return;
        // Attachment/context validation is asynchronous; do not consume a recovery ahead of it.
        if (this.isAcceptingInput(conversationId)) return;
        const replacement = getExternalTurnReplacement(conversationId);
        if (replacement && !await this.recoverExternalReplacement(conversationId, replacement)) return;
        if (this.isAcceptingInput(conversationId)) return;
        const delay = (this.resumeAfter.get(conversationId) ?? 0) - Date.now();
        if (delay > 0) {
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
        this.resumeAfter.delete(conversationId);
        const input = claimNextSessionInput(
          conversationId,
          (claimedRow) => this.deps.resolveRunId?.(claimedRow) ?? crypto.randomUUID(),
        );
        if (!input) {
          return;
        }
        const runId = input.runId!;
        let allowed: boolean;
        try {
          allowed = !input.clientMessageId.startsWith(RETIRED_RESUME_PREFIX)
            && (!this.deps.beforeExecute || await this.deps.beforeExecute(input));
          const wait = input.kind === 'connection_resume' && input.payload ? getConnectionWait(input.payload.waitId) : undefined;
          if (allowed && wait?.status === 'queued' && wait.queuedInputId === input.id
            && (this.isAcceptingInput(conversationId) || hasPendingConnectionMessages(wait, true))) {
            finishSessionInputRun(conversationId, runId, 'interrupted');
            setSessionInputStatus(input.id, 'queued');
            this.publish(conversationId);
            continue;
          }
          allowed = allowed && readSessionInputControl(conversationId).phase !== 'stopping';
          allowed = allowed && consumeConnectionResume(input) && consumeClarificationResume(input) && consumeSecretResume(input)
            && consumeBrowserAssistance(input);
        } catch (err) {
          log.warn({ err, conversationId, runId, inputId: input.id }, 'Session input preflight failed');
          finishBrowserAssistance(input, false);
          finishSessionInputRun(conversationId, runId, 'failed', 'Input preflight failed');
          this.deps.onInputSettled?.(input, 'failed', 'Input preflight failed');
          if (input.kind === 'connection_resume') reconcileConnectionWaits();
          this.publish(conversationId);
          continue;
        }
        if (!allowed) {
          finishSessionInputRun(conversationId, runId, 'cancelled');
          this.deps.onInputSettled?.(input, 'cancelled');
          finishBrowserAssistance(input, false);
          this.publish(conversationId);
          continue;
        }
        if (input.kind === 'connection_resume') publishConnectionWait(conversationId);
        this.publish(conversationId);
        let settleRun!: () => void;
        this.activeRunSettlements.set(runId, new Promise<void>(resolve => { settleRun = resolve; }));
        try {
          let result: { status: string; summary: string };
          try {
            result = input.payload?.connectionAction ? await this.executeConnectionControl(input) : await this.deps.execute({
              inputReceivedAtMs: input.createdAtMs,
              inputIdentity: { inputId: input.id, clientMessageId: input.clientMessageId },
              runId,
              taskRunId: input.taskRunId,
              conversationId,
              content: input.content,
              attachments: input.attachments as UserTurnAttachment[] | undefined,
              sourceContexts: input.contextSnapshots,
              ...(input.replyTo ? { replyTo: input.replyTo } : {}),
              thinking: input.thinking,
              origin: input.origin,
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            result = { status: 'error', summary: message };
            log.warn({ err: error, conversationId, runId, inputId: input.id }, 'Session input execution failed');
          }
          const cancelledWait = input.kind === 'connection_resume' && input.payload ? getConnectionWait(input.payload.waitId) : undefined;
          const cancelled = cancelledWait?.resolution === 'cancelled' && cancelledWait.objectiveRevision === input.payload?.objectiveRevision;
          if (cancelled && input.taskRunId) {
            const runs = new TaskRunRepository();
            const run = runs.get(input.taskRunId);
            if (run && ['queued', 'running', 'waiting', 'verifying'].includes(run.status)) {
              new TaskApplicationService().completeRun({ runId: run.id, expectedRunVersion: run.version,
                actor: { kind: 'user' }, terminalCode: 'cancelled_by_user', suppressAttention: true,
                receipt: { status: 'cancelled', summary: 'Connection objective cancelled', changes: [], evidence: [],
                  verification: { status: 'unverified', checks: [] }, remainingWork: [], needsUser: false, completionVerdict: 'not_achieved' } });
            }
          }
          const restartInterrupted = this.restarting && !cancelled && (result.status === 'aborted' || result.status === 'error');
          const terminal = cancelled
            ? 'cancelled'
            : restartInterrupted
              ? 'interrupted'
              : result.status === 'suspended'
                ? 'suspended'
                : result.status === 'ok'
                  ? 'completed'
                  : result.status === 'aborted'
                    ? 'cancelled'
                    : 'failed';
          const terminalError = terminal === 'interrupted'
            ? 'Gateway restarted during delivery'
            : terminal === 'failed'
              ? result.summary
              : undefined;
          finishSessionInputRun(
            conversationId,
            runId,
            terminal,
            terminalError,
          );
          this.deps.onInputSettled?.(input, terminal, terminalError);
          finishBrowserAssistance(input, terminal);
          if (terminal === 'suspended') {
            this.deps.emit('session.input-suspended', { conversationId, runId });
          }
          this.publish(conversationId);
          if (terminal === 'completed' && input.kind === 'message' && (input.origin.type === 'endpoint'
            || (input.origin.type === 'channel' && input.origin.channel === 'webchat'))) {
            this.deps.onTurnCompleted?.(conversationId, runId, Date.now());
          }
        } finally {
          this.activeRunSettlements.delete(runId);
          settleRun();
        }
      }
    } finally {
      this.draining.delete(conversationId);
    }
  }

  private requestConnectionStop(input: SessionInput): void {
    const target = input.payload;
    if (target?.connectionAction !== 'cancel' || !this.deps.interrupt) return;
    const wait = getConnectionWait(target.waitId);
    if (!wait || wait.resolution !== 'cancelled' || wait.objectiveRevision !== target.objectiveRevision
      || wait.transcriptId !== input.expectedTranscriptId) return;
    const runtime = this.snapshot(input.conversationId);
    const active = runtime.activeInputId ? getSessionInputById(input.conversationId, runtime.activeInputId) : undefined;
    if (!runtime.activeRunId || active?.kind !== 'connection_resume' || !active.payload) return;
    const sameVersion = active.payload.waitId === target.waitId && active.payload.objectiveRevision === target.objectiveRevision;
    const parent = getConnectionWait(active.payload.waitId);
    const sameExecution = wait.originInputId === active.id && parent?.objectiveId === wait.objectiveId;
    if ((!sameVersion && !sameExecution) || this.pendingConnectionStops.has(runtime.activeRunId)) return;
    const runId = runtime.activeRunId;
    this.pendingConnectionStops.add(runId);
    this.deps.emit('session.input-interrupt', { conversationId: input.conversationId, runId, inputId: input.id });
    // Acceptance must not wait for an SDK/tool to acknowledge cancellation.
    void this.deps.interrupt(input.conversationId, runId, 'connection_cancel').catch(err => {
      log.warn({ err, conversationId: input.conversationId, runId }, 'Connection cancellation saved; execution stop was not confirmed');
    }).finally(() => { this.pendingConnectionStops.delete(runId); });
  }

  private completeConnectionCancellation(input: SessionInput): void {
    const wait = input.payload ? getConnectionWait(input.payload.waitId) : undefined;
    if (wait?.objectiveRevision !== input.payload?.objectiveRevision || wait?.resolution !== 'cancelled') return;
    try { this.deps.cancelConnection?.(wait); }
    catch (err) {
      log.warn({ err, conversationId: input.conversationId, waitId: wait.id }, 'Connection cancellation saved; domain cleanup will retry with its control');
    }
  }

  private async executeConnectionControl(input: SessionInput): Promise<{ status: string; summary: string }> {
    const target = input.payload;
    if (!target?.connectionAction) throw new Error('Connection control is required');
    let wait = getConnectionWait(target.waitId);
    if (target.connectionAction === 'cancel' && wait?.objectiveRevision === target.objectiveRevision) {
      this.deps.cancelConnection?.(wait);
    }
    if (target.connectionAction === 'continue' && wait?.objectiveRevision === target.objectiveRevision) {
      try { await this.deps.continueConnection?.(wait, `connection-control:${input.id}`); }
      catch (err) {
        log.warn({ err, conversationId: input.conversationId, waitId: target.waitId }, 'Connection control preserved for current status feedback');
      }
    }
    wait = getConnectionWait(target.waitId);
    const zh = /[\u3400-\u9fff]/u.test(input.content);
    const summary = !wait || wait.objectiveRevision !== target.objectiveRevision
      ? (zh ? '原目标已发生变化，请查看当前目标状态。' : 'The original objective changed. Check the current objective status.')
      : target.connectionAction === 'cancel' ? (zh ? '已取消原目标。' : 'The original objective was cancelled.')
        : interruptedConnectionMessage(wait) ? (zh ? '原目标已保留。请重新发送重启时中断的补充要求，或移除中断的消息后继续。' : 'The original objective is saved. Resend the interrupted message or remove it before continuing.')
        : wait.resolution === 'cancelled' ? (zh ? '原目标已取消。' : 'The original objective was cancelled.')
          : wait.status === 'closed' ? (zh ? '原目标已交给执行流程，无需重复继续。' : 'The original objective has already been handed to execution. No additional continuation is needed.')
          : wait.status === 'queued' ? (zh ? '原目标已准备好，正在等待执行，无需重复继续。' : 'The original objective is queued. No additional continuation is needed.')
            : wait.intent ? (zh ? '原目标已保留，完成连接和能力检查后会自动继续。' : 'The original objective is saved and will continue automatically after connection and capability checks.')
              : (zh ? '原目标已保留，请查看连接操作区完成所需操作。' : 'The original objective is saved. Complete the required action in the connection panel.');
    const persisted = runSqliteWriteTransaction(() => {
      const runtime = this.snapshot(input.conversationId);
      if (runtime.activeInputId !== input.id || runtime.activeRunId !== input.runId
        || readCurrentTranscriptId(getSqliteDatabase(), input.conversationId) !== input.expectedTranscriptId) return false;
      appendTranscriptEntry(input.conversationId, { role: 'user', content: input.content, timestamp: input.createdAtMs });
      appendTranscriptEntry(input.conversationId, { role: 'custom', customType: 'connection_control_status', content: summary,
        details: { inputId: input.id, waitId: target.waitId, objectiveRevision: target.objectiveRevision }, display: true, timestamp: Date.now() });
      finishSessionInputRun(input.conversationId, input.runId!, 'completed');
      return true;
    });
    if (persisted) emitSessionTranscriptUpdate({ conversationId: input.conversationId });
    return { status: persisted ? 'ok' : 'aborted', summary: persisted ? summary : '' };
  }

  async update(conversationId: string, id: string, body: {
    version: number; content?: string; attachments?: UserTurnAttachment[]; contextRefs?: TurnContextRef[];
    replyTo?: MessageReplyToInput | null;
    thinking?: string; position?: number;
  }): Promise<{ ok: boolean; state: SessionInputState; contextUnavailable?: boolean }> {
    const attachments = body.attachments === undefined
      ? undefined
      : await this.deps.prepareAttachments(conversationId, body.attachments);
    let sourceContexts: AgentSourceContext[] | undefined;
    if (body.contextRefs !== undefined) {
      const existing = getSessionInputById(conversationId, id);
      if (!contextRefsMatchFrozenSnapshot(body.contextRefs, existing?.contextRefs)) {
        try {
          const resolved = await this.deps.prepareContexts(conversationId, body.contextRefs) ?? [];
          const captured = existing?.contextSnapshots?.filter(
            source => source.kind === 'app_context' || source.kind === 'browser_page' || source.kind === 'device_context',
          ) ?? [];
          sourceContexts = fitSourceContextsToBudget([...captured, ...resolved]);
        } catch (err) {
          log.warn({ err, conversationId, inputId: id }, 'Queued input context preparation failed');
          return { ok: false, contextUnavailable: true, state: this.snapshot(conversationId) };
        }
      }
    }
    const { replyTo: rawReplyTo, ...restBody } = body;
    const resolvedReplyTo = rawReplyTo === undefined
      ? undefined
      : rawReplyTo === null
        ? null
        : resolveReplyToInTranscript(conversationId, rawReplyTo) ?? undefined;
    const ok = mutateQueuedSessionInput({
      conversationId,
      id,
      ...restBody,
      attachments,
      contextRefs: sourceContexts?.map(summarizeSourceContext),
      contextSnapshots: sourceContexts,
      ...(rawReplyTo !== undefined ? { replyTo: resolvedReplyTo ?? null } : {}),
    });
    return { ok, state: ok ? this.publish(conversationId) : this.snapshot(conversationId) };
  }

  remove(conversationId: string, id: string, version: number): { ok: boolean; state: SessionInputState } {
    const ok = cancelQueuedSessionInput(conversationId, id, version);
    if (ok) {
      publishConnectionWait(conversationId);
      void this.drain(conversationId);
    }
    return { ok, state: ok ? this.publish(conversationId) : this.snapshot(conversationId) };
  }

  async waitForCompletion(conversationId: string, clientMessageId: string): Promise<void> {
    while (true) {
      const row = findSessionInput(conversationId, clientMessageId);
      if (!row) throw new Error('Session input disappeared before completion');
      if (row.status === 'completed' || row.status === 'suspended') return;
      if (row.status === 'failed' || row.status === 'cancelled' || row.status === 'interrupted') {
        throw new Error(row.error ?? `Session input ended with status ${row.status}`);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
  }

  recover(): void {
    const interrupted = recoverSessionInputState();
    const sentinelRecovery = reconcileRestartSentinels();
    new TaskRunRepository().reconcileCancelledRuns();
    for (const conversationId of new Set([
      ...interrupted,
      ...sentinelRecovery.resumedConversations,
      ...sentinelRecovery.skippedConversations,
      ...listActiveExternalTurnReplacementConversations(),
      ...reconcileConnectionWaits(true),
      ...reconcileBrowserAssistance(),
    ])) {
      this.publish(conversationId);
      void this.drain(conversationId);
    }
  }
}
