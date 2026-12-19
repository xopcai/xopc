import { randomUUID } from 'node:crypto';

import type { NextTurnSuggestionResponse } from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import { resolveEffectiveModelIntents, resolveModelSelector } from '../../config/agent-model-intents.js';
import { onMediaGenerationChanged } from '../../media/generation-changes.js';
import { getSessionConfig } from '../../storage/sqlite/config-repository.js';
import {
  readNextTurnSuggestionWithSchedule,
  saveNextTurnSuggestion,
  SUGGESTION_DISPLAY_MS,
} from '../../storage/sqlite/next-turn-suggestion-repository.js';
import { getCurrentTranscriptId } from '../../storage/sqlite/session-repository.js';
import { createLogger } from '../../utils/logger.js';
import { onUserContextChange } from '../../user-context/changes.js';
import { generateNextTurnPlan, isClosingTurn, SuggestionFailure } from './generator.js';
import { recordSuggestionOutcomeFromFollowUp } from './outcomes-repository.js';
import { readAgentSuggestionPriors } from './priors-repository.js';
import {
  isCandidateDisallowedByConstraints,
  rankSuggestionCandidates,
  type SuggestionCandidate,
} from './ranker.js';
import {
  compileSuggestionSchedule,
  DEFAULT_CURRENT_DURATION_MS,
  getDefaultTimeZone,
  resolveTimeZone,
  summarizeSchedulePhasesForPrompt,
  type GeneratedSuggestionPlan,
} from './schedule.js';
import { readSuggestionSnapshot, suggestionSnapshotKey, type SuggestionSnapshot } from './snapshot.js';

const log = createLogger('NextTurnSuggestion');
const MAX_RUNNING = 4;
const MAX_WAITING = 12;
const RECENT_MS = 15 * 60_000;
const PREDICTION_TIMEOUT_MS = 6500;
const RETRY_DELAY_MS = 1200;
type Locale = 'zh' | 'en';
type Trigger = 'live' | 'catch_up';
type SuggestionGeneratorResult = string | null | SuggestionCandidate[] | GeneratedSuggestionPlan;
type SuggestionGeneratorFn = (
  snapshot: SuggestionSnapshot,
  locale: Locale,
  modelRef: string,
  signal: AbortSignal,
  generationTrigger?: Trigger,
) => Promise<SuggestionGeneratorResult>;
type Job = {
  id: string;
  baseKey: string;
  jobKey: string;
  replanEpoch: number;
  locale: Locale;
  trigger: Trigger;
  snapshot: SuggestionSnapshot;
  modelRef: string;
  controller: AbortController;
  attempt: number;
};

function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 512) map.delete(map.keys().next().value!);
}

function report(job: Job, outcome: string, fields: Record<string, unknown> = {}) {
  const { conversationId, sourceRunId } = job.snapshot;
  log.info({
    conversationId,
    sourceRunId,
    generationTrigger: job.trigger,
    locale: job.locale,
    timezone: job.snapshot.timezone,
    replanEpoch: job.replanEpoch,
    modelRef: job.modelRef,
    attempt: job.attempt,
    outcome,
    ...fields,
  }, 'Next turn prediction ' + outcome);
}

function isGeneratedSuggestionPlan(value: SuggestionGeneratorResult): value is GeneratedSuggestionPlan {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && 'currentCandidates' in value);
}

export class NextTurnSuggestionService {
  private readonly running = new Map<string, Job>();
  private readonly waiting = new Map<string, Job>();
  private readonly viewers = new Map<string, { locale: Locale; timeZone: string; at: number }>();
  private readonly failures = new Map<string, { retryAt: number; attempt: number; trigger: Trigger }>();
  private readonly unsubscribeUserContext: () => void;
  private readonly unsubscribeMedia: () => void;
  private disposed = false;

  constructor(private readonly deps: {
    getConfig: () => Config; emit: (conversationId: string) => void; isAcceptingInput: (conversationId: string) => boolean;
    generate?: SuggestionGeneratorFn; resolveModel?: (snapshot: SuggestionSnapshot) => string | undefined; timeoutMs?: number;
  }) {
    this.unsubscribeUserContext = onUserContextChange(change => {
      if (change.id) {
        this.changed(change.id);
      } else {
        // Policy or global user-model update: invalidate active viewers; unchanged keys still hit cache.
        for (const conversationId of [...this.viewers.keys()]) this.changed(conversationId);
      }
    });
    this.unsubscribeMedia = onMediaGenerationChanged((conversationId, transcriptId) => {
      if (getCurrentTranscriptId(conversationId) === transcriptId) this.changed(conversationId);
    });
  }

  changed(conversationId: string): void {
    if (this.disposed) return;
    for (const locale of ['zh', 'en']) this.cancel(`${conversationId}:${locale}`);
    this.drain();
    this.deps.emit(conversationId);
  }

  /** Record a real user follow-up against the previous turn's suggestion for gradual adaptation. */
  observeUserFollowUp(conversationId: string, userText: string): void {
    if (this.disposed) return;
    try {
      recordSuggestionOutcomeFromFollowUp({
        config: this.deps.getConfig(),
        conversationId,
        userText,
      });
    } catch (err) {
      log.debug({ err, conversationId }, 'Failed to observe next turn suggestion follow-up');
    }
  }

  /** Run only after the final input state has been committed and published. */
  completed(conversationId: string, sourceRunId: string, inputCreatedAt: number): void {
    if (this.disposed) return;
    const viewer = this.viewers.get(conversationId);
    const recent = Date.now() - RECENT_MS;
    const activeViewer = viewer && viewer.at >= recent ? viewer : undefined;
    const locale = activeViewer?.locale;
    // Reuse the last known timezone for this conversation even if the viewer was idle >15m.
    const timeZone = viewer?.timeZone ?? getDefaultTimeZone();
    log.info({ conversationId, sourceRunId, generationTrigger: 'live', outcome: 'turn_completed' }, 'Chat turn completed');
    if (!locale && inputCreatedAt < recent) {
      log.info({ conversationId, sourceRunId, generationTrigger: 'live', outcome: 'inactive' }, 'Next turn prediction skipped for inactive chat');
      return;
    }
    this.request(conversationId, locale, sourceRunId, timeZone);
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribeUserContext();
    this.unsubscribeMedia();
    for (const job of this.running.values()) job.controller.abort();
    this.waiting.clear();
    this.running.clear();
    this.viewers.clear();
    this.failures.clear();
  }

  get(conversationId: string, locale: Locale, timeZone?: string): NextTurnSuggestionResponse {
    if (this.disposed) return { status: 'none' };
    // Legacy clients omitting `tz` inherit the conversation's remembered timezone instead of clobbering cache.
    const resolvedTz = timeZone ? resolveTimeZone(timeZone) : (this.viewers.get(conversationId)?.timeZone ?? getDefaultTimeZone());
    remember(this.viewers, conversationId, { locale, timeZone: resolvedTz, at: Date.now() });
    return this.request(conversationId, locale, undefined, resolvedTz);
  }

  private models(snapshot: SuggestionSnapshot): string[] {
    if (this.deps.resolveModel) {
      const ref = this.deps.resolveModel(snapshot);
      return ref ? [ref] : [];
    }
    const config = this.deps.getConfig();
    const intents = resolveEffectiveModelIntents(config, snapshot.agentId);
    const route = intents.get('suggestion') ?? intents.get('fast');
    if (route) return [route.model, ...route.fallbacks];
    return [getSessionConfig(snapshot.conversationId)?.modelOverride
      ?? resolveModelSelector(config, snapshot.agentId, 'fast')];
  }

  private request(
    conversationId: string,
    requestedLocale?: Locale,
    expectedRun?: string,
    requestedTimeZone?: string,
  ): NextTurnSuggestionResponse {
    let sourceRunId = expectedRun;
    const generationTrigger = expectedRun ? 'live' : 'catch_up';
    const skip = (reason: string) => {
      const level = expectedRun ? 'info' : 'debug';
      log[level]({ conversationId, sourceRunId, generationTrigger, outcome: 'ineligible', reason }, 'Next turn prediction skipped: ' + reason);
      return { status: 'none' } as const;
    };
    try {
      if (this.deps.isAcceptingInput(conversationId)) return skip('submitting');
      let reason = 'unavailable';
      const timeZone = resolveTimeZone(requestedTimeZone);
      const snapshot = readSuggestionSnapshot(conversationId, value => { reason = value; }, this.deps.getConfig(), timeZone);
      if (!snapshot) return skip(reason);
      if (expectedRun && snapshot.sourceRunId !== expectedRun) return skip('superseded');
      sourceRunId = snapshot.sourceRunId;
      if (isClosingTurn(snapshot)) return skip('closed');
      const locale = requestedLocale ?? (/\p{Script=Han}/u.test(snapshot.messages.at(-2)!.text) ? 'zh' : 'en');
      const models = this.models(snapshot);
      if (!models.length) return skip('no_model');
      const baseKey = suggestionSnapshotKey(snapshot, locale, JSON.stringify(models));
      const now = Date.now();
      const lookup = readNextTurnSuggestionWithSchedule(conversationId, locale, baseKey, now);
      if (lookup.kind === 'resolved') {
        log.debug({
          conversationId,
          sourceRunId,
          generationTrigger,
          outcome: 'cache_hit',
          state: lookup.response.status,
          phaseIndex: lookup.response.suggestion?.phaseIndex,
        }, 'Next turn cache hit');
        return lookup.response;
      }

      let replanEpoch = 0;
      let effectiveSnapshot = snapshot;
      if (lookup.kind === 'replan_needed') {
        if (expectedRun) return { status: 'none' };
        replanEpoch = lookup.replanCount + 1;
        effectiveSnapshot = {
          ...snapshot,
          replanEpoch,
          previousPhases: summarizeSchedulePhasesForPrompt(lookup.previousSchedule, snapshot.timezone),
        };
      }

      const jobKey = replanEpoch > 0 ? `${baseKey}:replan:${replanEpoch}` : baseKey;
      const id = `${conversationId}:${locale}`;
      const previous = this.running.get(id) ?? this.waiting.get(id);
      if (previous?.jobKey === jobKey) return { status: 'pending' };
      if (previous) {
        this.cancel(id);
        this.drain();
      }

      // A second attempt requires a fresh composer read. Never retry an unattended live turn.
      const failed = this.failures.get(jobKey);
      if (failed && failed.attempt >= 2) return skip('retry_exhausted');
      if (failed && (expectedRun || now < failed.retryAt)) return { status: 'pending' };
      const job: Job = {
        id,
        baseKey,
        jobKey,
        replanEpoch,
        locale,
        snapshot: effectiveSnapshot,
        trigger: failed?.trigger ?? generationTrigger,
        modelRef: models[failed ? 1 : 0] ?? models[0],
        controller: new AbortController(),
        attempt: failed ? 2 : 1,
      };
      if (this.running.size < MAX_RUNNING) this.start(job);
      else if (this.waiting.size < MAX_WAITING) {
        this.waiting.set(id, job);
        report(job, 'queued');
      } else {
        log.debug({ conversationId, sourceRunId, generationTrigger, outcome: 'busy' }, 'Prediction queue full, retry on poll');
      }
      return { status: 'pending' };
    } catch {
      return skip('snapshot_or_model_error');
    }
  }

  private cancel(id: string) {
    const job = this.running.get(id) ?? this.waiting.get(id);
    if (!job) return;
    this.running.delete(id);
    this.waiting.delete(id);
    job.controller.abort();
    report(job, 'cancelled');
  }

  private current(job: Job) {
    if (this.disposed || this.deps.isAcceptingInput(job.snapshot.conversationId)) return false;
    const latest = readSuggestionSnapshot(
      job.snapshot.conversationId,
      undefined,
      this.deps.getConfig(),
      job.snapshot.timezone,
    );
    return latest && suggestionSnapshotKey(latest, job.locale, JSON.stringify(this.models(latest))) === job.baseKey;
  }

  private drain() {
    while (!this.disposed && this.running.size < MAX_RUNNING && this.waiting.size) {
      const queue = [...this.waiting.values()];
      const job = queue.find(item => item.trigger === 'live') ?? queue[0];
      this.waiting.delete(job.id);
      try {
        if (this.current(job)) this.start(job);
        else report(job, 'superseded');
      } catch {
        report(job, 'snapshot_error');
      }
    }
  }

  private start(job: Job) {
    this.running.set(job.id, job);
    void this.generate(job).finally(() => {
      if (this.running.get(job.id) === job) this.running.delete(job.id);
      this.drain();
    });
  }

  private async generate(job: Job): Promise<void> {
    const { snapshot, locale, controller, modelRef } = job;
    const started = Date.now();
    const timer = setTimeout(() => controller.abort(), this.deps.timeoutMs ?? PREDICTION_TIMEOUT_MS);
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    });
    report(job, 'generation_started');
    try {
      let generated: SuggestionGeneratorResult;
      try {
        const generator: SuggestionGeneratorFn = this.deps.generate ?? generateNextTurnPlan;
        generated = await Promise.race([cancelled, generator(
          snapshot, locale, modelRef, controller.signal, job.trigger)]);
      } catch (error) {
        if (this.running.get(job.id) !== job) return;
        const reason = controller.signal.aborted ? 'timeout' : error instanceof SuggestionFailure ? error.reason
          : /credential|api key|oauth/i.test(String(error)) ? 'credentials' : 'model_error';
        remember(this.failures, job.jobKey, { attempt: job.attempt, retryAt: Date.now() + RETRY_DELAY_MS, trigger: job.trigger });
        report(job, reason, { durationMs: Date.now() - started });
        this.deps.emit(snapshot.conversationId);
        return;
      }
      if (this.running.get(job.id) !== job) return;
      if (!this.current(job)) return report(job, 'superseded');
      this.failures.delete(job.jobKey);

      const now = Date.now();
      let plan: GeneratedSuggestionPlan;
      if (isGeneratedSuggestionPlan(generated)) {
        plan = generated;
      } else if (Array.isArray(generated)) {
        plan = {
          currentCandidates: generated,
          futurePhases: [],
          afterSchedule: 'expire',
          legacyNoSchedule: true,
        };
      } else if (typeof generated === 'string' && generated.trim()) {
        plan = {
          currentCandidates: [{
            prompt: generated.trim(),
            intent: 'deepen',
            kind: 'question',
            style: 'direct',
          }],
          futurePhases: [],
          afterSchedule: 'expire',
          legacyNoSchedule: true,
        };
      } else {
        plan = {
          currentCandidates: [],
          futurePhases: [],
          afterSchedule: 'expire',
          legacyNoSchedule: true,
        };
      }

      let selectedCurrent: SuggestionCandidate | null = null;
      let candidatesJson: string | undefined;

      if (plan.currentCandidates.length > 0) {
        if (typeof generated === 'string') {
          selectedCurrent = plan.currentCandidates[0]!;
        } else {
          const priors = readAgentSuggestionPriors(snapshot.agentId, locale);
          const decision = rankSuggestionCandidates({
            candidates: plan.currentCandidates,
            snapshot,
            priors,
            snapshotKey: job.jobKey,
          });
          candidatesJson = JSON.stringify({
            ranked: decision.ranked,
            filtered: decision.filtered,
          });
          selectedCurrent = decision.selected;
        }
      }

      const schedule = compileSuggestionSchedule({
        now,
        timeZone: snapshot.timezone,
        selectedCurrent,
        currentValidUntil: plan.currentValidUntil,
        futurePhases: plan.futurePhases,
        afterSchedule: plan.afterSchedule,
        defaultCurrentDurationMs: plan.legacyNoSchedule ? SUGGESTION_DISPLAY_MS : DEFAULT_CURRENT_DURATION_MS,
        isFutureCandidateAllowed: candidate => isCandidateDisallowedByConstraints(candidate, snapshot) === null,
      });

      const primaryPhase = schedule.phases[0] ?? null;
      const suggestionId = primaryPhase?.suggestionId ?? randomUUID();
      const expiresAt = primaryPhase?.endAt ?? (now + SUGGESTION_DISPLAY_MS);

      saveNextTurnSuggestion(
        snapshot.conversationId,
        locale,
        job.baseKey,
        suggestionId,
        expiresAt,
        primaryPhase ? {
          id: primaryPhase.suggestionId,
          conversationId: snapshot.conversationId,
          transcriptId: snapshot.transcriptId,
          sourceRunId: snapshot.sourceRunId,
          inputRevision: snapshot.inputRevision,
          transcriptCursor: snapshot.transcriptCursor,
          agentId: snapshot.agentId,
          locale,
          prompt: primaryPhase.prompt,
          expiresAt: primaryPhase.endAt,
          intent: primaryPhase.intent,
          kind: primaryPhase.kind,
          phaseIndex: primaryPhase.phaseIndex,
          phaseReason: primaryPhase.phaseReason,
        } : null,
        {
          agentId: snapshot.agentId,
          intent: primaryPhase?.intent,
          kind: primaryPhase?.kind,
          style: primaryPhase?.style,
          candidatesJson,
          contextPolicyRevision: snapshot.contextPolicyRevision,
          timezone: snapshot.timezone,
          scheduleJson: JSON.stringify(schedule),
          replanCount: job.replanEpoch,
        },
      );
      report(job, primaryPhase ? 'generated' : 'abstained', {
        suggestionId,
        intent: primaryPhase?.intent,
        style: primaryPhase?.style,
        phaseCount: schedule.phases.length,
        afterSchedule: schedule.afterSchedule,
        tendencyCount: snapshot.userTendencies.length,
        durationMs: Date.now() - started,
      });
      this.deps.emit(snapshot.conversationId);
    } catch {
      report(job, 'cache_error');
    } finally {
      clearTimeout(timer);
    }
  }
}
