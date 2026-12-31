import { randomUUID } from 'node:crypto';

import type { NextTurnSuggestionResponse } from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import {
  resolveEffectiveModelIntents,
  resolveModelRouteForRole,
} from '../../config/agent-model-intents.js';
import { getSessionConfig } from '../../storage/sqlite/config-repository.js';
import { onUserContextChange } from '../../user-context/changes.js';
import { createLogger } from '../../utils/logger.js';
import { generateNextTurnSuggestion } from './generator.js';
import { readSuggestionSnapshot, type SuggestionSnapshot } from './snapshot.js';
import {
  canReuseWarmTurnContext,
  clearAllWarmTurnContexts,
  clearWarmTurnContext,
  getWarmTurnContext,
  type WarmTurnContext,
} from './warm-context.js';

const log = createLogger('NextTurnSuggestion');
const STALE_COMPLETION_WINDOW_MS = 15 * 60_000;
// Keep wire expiresAt safely within 32-bit signed setTimeout range (~24.8 days) for other clients.
const WIRE_EXPIRES_MS = 7 * 24 * 60 * 60_000;
const MAX_CACHED_SUGGESTIONS = 200;
export const DEFAULT_PREDICTION_TIMEOUT_MS = 8_000;
type Prediction = {
  sourceRunId: string;
  transcriptId: string;
  controller: AbortController;
  result?: Omit<NonNullable<NextTurnSuggestionResponse['suggestion']>, 'locale'>;
};

export class NextTurnSuggestionService {
  private readonly latest = new Map<string, Prediction>();
  private running = 0;
  private disposed = false;
  private readonly unsubscribe = onUserContextChange(change => {
    if (change.id && (change.kind === 'session-reset' || change.kind === 'history-forgotten')) this.changed(change.id);
    if (!change.id && !this.enabled()) {
      for (const id of this.latest.keys()) this.changed(id);
    }
  });

  constructor(private readonly deps: {
    getConfig: () => Config;
    emit: (conversationId: string) => void;
    isAcceptingInput: (conversationId: string) => boolean;
    generate?: typeof generateNextTurnSuggestion;
    timeoutMs?: number;
  }) {}

  private enabled() {
    return !this.disposed && this.deps.getConfig().gateway.composerPredictions !== false;
  }

  changed(id: string) {
    clearWarmTurnContext(id);
    const entry = this.latest.get(id);
    if (!entry) return;
    this.latest.delete(id);
    entry.controller.abort();
    this.deps.emit(id);
  }

  dispose() {
    this.disposed = true;
    this.unsubscribe();
    clearAllWarmTurnContexts();
    for (const entry of this.latest.values()) entry.controller.abort();
    this.latest.clear();
  }

  completed(id: string, sourceRunId: string, completedAtMs: number) {
    try {
      if (!this.enabled()) return;
      if (Date.now() - completedAtMs > STALE_COMPLETION_WINDOW_MS) {
        log.debug({ conversationId: id, sourceRunId, phase: 'completed', reason: 'stale_window' }, 'Next-turn prediction skipped: stale completion window');
        return;
      }
      if (this.deps.isAcceptingInput(id)) {
        log.debug({ conversationId: id, sourceRunId, phase: 'completed', reason: 'accepting_input' }, 'Next-turn prediction skipped: session accepting input');
        return;
      }
      const snapshot = readSuggestionSnapshot(id);
      if (!snapshot || snapshot.sourceRunId !== sourceRunId) {
        log.debug({ conversationId: id, sourceRunId, phase: 'completed', reason: 'snapshot_unavailable' }, 'Next-turn prediction skipped: snapshot unavailable');
        return;
      }
      const previous = this.latest.get(id);
      if (previous?.sourceRunId === sourceRunId && previous.transcriptId === snapshot.transcriptId) return;
      previous?.controller.abort();
      const entry: Prediction = { sourceRunId, transcriptId: snapshot.transcriptId, controller: new AbortController() };
      this.latest.delete(id);
      this.latest.set(id, entry);
      while (this.latest.size > MAX_CACHED_SUGGESTIONS) {
        const oldestKey = this.latest.keys().next().value;
        if (!oldestKey || oldestKey === id) break;
        const oldest = this.latest.get(oldestKey);
        this.latest.delete(oldestKey);
        oldest?.controller.abort();
      }
      if (this.running < 4) {
        void this.predict(snapshot, entry);
      } else {
        log.debug({ conversationId: id, sourceRunId, running: this.running, phase: 'completed', reason: 'concurrency_full' }, 'Next-turn prediction skipped: concurrency cap reached');
      }
    } catch (err) {
      log.debug({ err, conversationId: id, sourceRunId, phase: 'completed' }, 'Prediction unavailable');
    }
  }

  private resolvePredictionTarget(
    config: Config,
    snapshot: SuggestionSnapshot,
  ): { modelRef: string | undefined; warmContext?: WarmTurnContext } {
    const routes = resolveEffectiveModelIntents(config, snapshot.agentId);
    const explicitSuggestionModel = routes.get('suggestion')?.model;
    const warm = getWarmTurnContext(snapshot.conversationId, snapshot.transcriptId, snapshot.sourceRunId);

    if (explicitSuggestionModel) {
      const canUseWarm = warm && warm.modelRef === explicitSuggestionModel && canReuseWarmTurnContext(warm);
      return {
        modelRef: explicitSuggestionModel,
        ...(canUseWarm ? { warmContext: warm } : {}),
      };
    }

    if (warm && canReuseWarmTurnContext(warm)) {
      return { modelRef: warm.modelRef, warmContext: warm };
    }

    // Default: inherit the main turn model (never silently downgrade to `fast`).
    const inheritedModel = warm?.modelRef
      ?? snapshot.lastModelRef
      ?? getSessionConfig(snapshot.conversationId)?.modelOverride
      ?? resolveModelRouteForRole(config, snapshot.agentId, 'work').primary;

    return { modelRef: inheritedModel };
  }

  private async predict(snapshot: SuggestionSnapshot, entry: Prediction) {
    const { conversationId, transcriptId, sourceRunId, inputRevision, transcriptCursor, agentId } = snapshot;
    const expiresAt = Date.now() + WIRE_EXPIRES_MS;
    const timeoutMs = this.deps.timeoutMs ?? DEFAULT_PREDICTION_TIMEOUT_MS;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([entry.controller.signal, timeoutSignal]);
    this.running++;
    try {
      const config = this.deps.getConfig();
      const target = this.resolvePredictionTarget(config, snapshot);
      if (!target.modelRef) {
        log.debug({ conversationId, sourceRunId, agentId, phase: 'predict', reason: 'no_model' }, 'Next-turn prediction skipped: no model resolved');
        return;
      }
      const prompt = await (this.deps.generate ?? generateNextTurnSuggestion)(
        snapshot,
        target.modelRef,
        signal,
        target.warmContext ? { warmContext: target.warmContext } : undefined,
      );
      if (!prompt || signal.aborted || !this.enabled() || this.latest.get(conversationId) !== entry
        || this.deps.isAcceptingInput(conversationId)) {
        if (prompt && signal.aborted) {
          log.debug({ conversationId, sourceRunId, model: target.modelRef, timedOut: timeoutSignal.aborted, phase: 'predict', reason: 'aborted' }, 'Next-turn prediction discarded after abort');
        }
        return;
      }
      const current = readSuggestionSnapshot(conversationId);
      if (current?.sourceRunId !== sourceRunId || current.transcriptId !== transcriptId
        || current.inputRevision !== inputRevision || current.transcriptCursor !== transcriptCursor) {
        log.debug({ conversationId, sourceRunId, phase: 'predict', reason: 'snapshot_changed' }, 'Next-turn prediction discarded: session changed');
        return;
      }
      entry.result = { id: randomUUID(), conversationId, transcriptId, sourceRunId, inputRevision,
        transcriptCursor, agentId, prompt, expiresAt };
      this.deps.emit(conversationId);
    } catch (err) {
      log.debug({ err, conversationId, sourceRunId, cancelled: signal.aborted, timedOut: timeoutSignal.aborted, timeoutMs, phase: 'predict' }, 'Prediction skipped');
    } finally {
      this.running--;
    }
  }

  get(id: string, locale: 'zh' | 'en'): NextTurnSuggestionResponse {
    const result = this.latest.get(id)?.result;
    if (!result || !this.enabled()) return { status: 'none' };
    return {
      status: 'ready',
      suggestion: {
        ...result,
        expiresAt: Math.max(result.expiresAt, Date.now() + WIRE_EXPIRES_MS),
        locale,
      },
    };
  }
}
