import { randomUUID } from 'node:crypto';

import type { NextTurnSuggestionResponse } from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import { resolveEffectiveModelIntents, resolveModelSelector } from '../../config/agent-model-intents.js';
import { onMediaGenerationChanged } from '../../media/generation-changes.js';
import { getSessionConfig } from '../../storage/sqlite/config-repository.js';
import { readNextTurnSuggestion, saveNextTurnSuggestion, SUGGESTION_DISPLAY_MS } from '../../storage/sqlite/next-turn-suggestion-repository.js';
import { getCurrentTranscriptId } from '../../storage/sqlite/session-repository.js';
import { createLogger } from '../../utils/logger.js';
import { onUserContextChange } from '../../user-context/changes.js';
import { generateNextTurnCandidates, isClosingTurn, SuggestionFailure } from './generator.js';
import { recordSuggestionOutcomeFromFollowUp } from './outcomes-repository.js';
import { readAgentSuggestionPriors } from './priors-repository.js';
import { rankSuggestionCandidates, type SuggestionCandidate } from './ranker.js';
import { readSuggestionSnapshot, suggestionSnapshotKey, type SuggestionSnapshot } from './snapshot.js';

const log = createLogger('NextTurnSuggestion');
const MAX_RUNNING = 4;
const MAX_WAITING = 12;
const RECENT_MS = 15 * 60_000;
const PREDICTION_TIMEOUT_MS = 6500;
const RETRY_DELAY_MS = 1200;
type Locale = 'zh' | 'en';
type Trigger = 'live' | 'catch_up';
type SuggestionGeneratorFn = (
  snapshot: SuggestionSnapshot,
  locale: Locale,
  modelRef: string,
  signal: AbortSignal,
  generationTrigger?: Trigger,
) => Promise<string | null | SuggestionCandidate[]>;
type Job = {
  id: string; key: string; locale: Locale; trigger: Trigger; snapshot: SuggestionSnapshot;
  modelRef: string; controller: AbortController; attempt: number;
};

function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 512) map.delete(map.keys().next().value!);
}

function report(job: Job, outcome: string, fields: Record<string, unknown> = {}) {
  const { conversationId, sourceRunId } = job.snapshot;
  log.info({ conversationId, sourceRunId, generationTrigger: job.trigger, locale: job.locale,
    modelRef: job.modelRef, attempt: job.attempt, outcome, ...fields }, 'Next turn prediction ' + outcome);
}

export class NextTurnSuggestionService {
  private readonly running = new Map<string, Job>();
  private readonly waiting = new Map<string, Job>();
  private readonly viewers = new Map<string, { locale: Locale; at: number }>();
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
    const locale = viewer && viewer.at >= recent ? viewer.locale : undefined;
    log.info({ conversationId, sourceRunId, generationTrigger: 'live', outcome: 'turn_completed' }, 'Chat turn completed');
    if (!locale && inputCreatedAt < recent) {
      log.info({ conversationId, sourceRunId, generationTrigger: 'live', outcome: 'inactive' }, 'Next turn prediction skipped for inactive chat');
      return;
    }
    this.request(conversationId, locale, sourceRunId);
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

  get(conversationId: string, locale: Locale): NextTurnSuggestionResponse {
    if (this.disposed) return { status: 'none' };
    remember(this.viewers, conversationId, { locale, at: Date.now() });
    return this.request(conversationId, locale);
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

  private request(conversationId: string, requestedLocale?: Locale, expectedRun?: string): NextTurnSuggestionResponse {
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
      const snapshot = readSuggestionSnapshot(conversationId, value => { reason = value; }, this.deps.getConfig());
      if (!snapshot) return skip(reason);
      if (expectedRun && snapshot.sourceRunId !== expectedRun) return skip('superseded');
      sourceRunId = snapshot.sourceRunId;
      if (isClosingTurn(snapshot)) return skip('closed');
      const locale = requestedLocale ?? (/\p{Script=Han}/u.test(snapshot.messages.at(-2)!.text) ? 'zh' : 'en');
      const models = this.models(snapshot);
      if (!models.length) return skip('no_model');
      const key = suggestionSnapshotKey(snapshot, locale, JSON.stringify(models));
      const id = `${conversationId}:${locale}`;
      const previous = this.running.get(id) ?? this.waiting.get(id);
      if (previous?.key === key) return { status: 'pending' };
      if (previous) {
        this.cancel(id);
        this.drain();
      }
      const cached = readNextTurnSuggestion(conversationId, locale, key);
      if (cached) {
        log.debug({ conversationId, sourceRunId, generationTrigger, outcome: 'cache_hit', state: cached.status }, 'Next turn cache hit');
        return cached;
      }
      // A second attempt requires a fresh composer read. Never retry an unattended live turn.
      const failed = this.failures.get(key);
      if (failed && failed.attempt >= 2) return skip('retry_exhausted');
      if (failed && (expectedRun || Date.now() < failed.retryAt)) return { status: 'pending' };
      const job: Job = { id, key, locale, snapshot, trigger: failed?.trigger ?? generationTrigger,
        modelRef: models[failed ? 1 : 0] ?? models[0], controller: new AbortController(), attempt: failed ? 2 : 1 };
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
    const latest = readSuggestionSnapshot(job.snapshot.conversationId, undefined, this.deps.getConfig());
    return latest && suggestionSnapshotKey(latest, job.locale, JSON.stringify(this.models(latest))) === job.key;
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
      let generated: string | null | SuggestionCandidate[];
      try {
        const generator: SuggestionGeneratorFn = this.deps.generate ?? generateNextTurnCandidates;
        generated = await Promise.race([cancelled, generator(
          snapshot, locale, modelRef, controller.signal, job.trigger)]);
      } catch (error) {
        if (this.running.get(job.id) !== job) return;
        const reason = controller.signal.aborted ? 'timeout' : error instanceof SuggestionFailure ? error.reason
          : /credential|api key|oauth/i.test(String(error)) ? 'credentials' : 'model_error';
        remember(this.failures, job.key, { attempt: job.attempt, retryAt: Date.now() + RETRY_DELAY_MS, trigger: job.trigger });
        report(job, reason, { durationMs: Date.now() - started });
        this.deps.emit(snapshot.conversationId);
        return;
      }
      if (this.running.get(job.id) !== job) return;
      if (!this.current(job)) return report(job, 'superseded');
      this.failures.delete(job.key);

      let selectedPrompt: string | null = null;
      let selectedIntent: SuggestionCandidate['intent'] | undefined;
      let selectedKind: SuggestionCandidate['kind'] | undefined;
      let selectedStyle: SuggestionCandidate['style'] | undefined;
      let candidatesJson: string | undefined;

      if (Array.isArray(generated)) {
        const priors = readAgentSuggestionPriors(snapshot.agentId, locale);
        const decision = rankSuggestionCandidates({
          candidates: generated,
          snapshot,
          priors,
          snapshotKey: job.key,
        });
        candidatesJson = JSON.stringify({
          ranked: decision.ranked,
          filtered: decision.filtered,
        });
        if (decision.selected) {
          selectedPrompt = decision.selected.prompt;
          selectedIntent = decision.selected.intent;
          selectedKind = decision.selected.kind;
          selectedStyle = decision.selected.style;
        }
      } else if (typeof generated === 'string' && generated.trim()) {
        selectedPrompt = generated;
        selectedIntent = 'deepen';
        selectedKind = 'question';
        selectedStyle = 'direct';
      }

      const suggestionId = randomUUID();
      const expiresAt = Date.now() + SUGGESTION_DISPLAY_MS;
      saveNextTurnSuggestion(
        snapshot.conversationId,
        locale,
        job.key,
        suggestionId,
        expiresAt,
        selectedPrompt ? {
          id: suggestionId,
          conversationId: snapshot.conversationId,
          transcriptId: snapshot.transcriptId,
          sourceRunId: snapshot.sourceRunId,
          inputRevision: snapshot.inputRevision,
          transcriptCursor: snapshot.transcriptCursor,
          agentId: snapshot.agentId,
          locale,
          prompt: selectedPrompt,
          expiresAt,
          ...(selectedIntent ? { intent: selectedIntent } : {}),
          ...(selectedKind ? { kind: selectedKind } : {}),
        } : null,
        {
          agentId: snapshot.agentId,
          intent: selectedIntent,
          kind: selectedKind,
          style: selectedStyle,
          candidatesJson,
          contextPolicyRevision: snapshot.contextPolicyRevision,
        },
      );
      report(job, selectedPrompt ? 'generated' : 'abstained', {
        suggestionId,
        intent: selectedIntent,
        style: selectedStyle,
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
