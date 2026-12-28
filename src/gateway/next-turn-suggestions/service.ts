import { randomUUID } from 'node:crypto';

import type { NextTurnSuggestionResponse } from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import { resolveEffectiveModelIntents, resolveModelSelector } from '../../config/agent-model-intents.js';
import { getSessionConfig } from '../../storage/sqlite/config-repository.js';
import { onUserContextChange } from '../../user-context/changes.js';
import { createLogger } from '../../utils/logger.js';
import { generateNextTurnSuggestion, isClosingTurn } from './generator.js';
import { readSuggestionSnapshot, type SuggestionSnapshot } from './snapshot.js';

const log = createLogger('NextTurnSuggestion');
const WINDOW_MS = 15 * 60_000;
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
    const entry = this.latest.get(id);
    if (!entry) return;
    this.latest.delete(id);
    entry.controller.abort();
    this.deps.emit(id);
  }

  dispose() {
    this.disposed = true;
    this.unsubscribe();
    for (const entry of this.latest.values()) entry.controller.abort();
    this.latest.clear();
  }

  completed(id: string, sourceRunId: string, inputCreatedAt: number) {
    try {
      if (!this.enabled() || Date.now() - inputCreatedAt > WINDOW_MS || this.deps.isAcceptingInput(id)) return;
      const snapshot = readSuggestionSnapshot(id);
      if (!snapshot || snapshot.sourceRunId !== sourceRunId || isClosingTurn(snapshot)) return;
      const previous = this.latest.get(id);
      if (previous?.sourceRunId === sourceRunId && previous.transcriptId === snapshot.transcriptId) return;
      previous?.controller.abort();
      const entry: Prediction = { sourceRunId, transcriptId: snapshot.transcriptId, controller: new AbortController() };
      this.latest.set(id, entry);
      const expiry = setTimeout(() => {
        if (this.latest.get(id) === entry) this.changed(id);
      }, WINDOW_MS);
      expiry.unref();
      entry.controller.signal.addEventListener('abort', () => clearTimeout(expiry), { once: true });
      if (this.running < 4) void this.predict(snapshot, entry);
    } catch (err) {
      log.debug({ err, sourceRunId }, 'Prediction unavailable');
    }
  }

  private async predict(snapshot: SuggestionSnapshot, entry: Prediction) {
    const { conversationId, transcriptId, sourceRunId, inputRevision, transcriptCursor, agentId } = snapshot;
    const expiresAt = Date.now() + WINDOW_MS;
    const signal = AbortSignal.any([entry.controller.signal, AbortSignal.timeout(this.deps.timeoutMs ?? 3000)]);
    this.running++;
    try {
      const config = this.deps.getConfig();
      const routes = resolveEffectiveModelIntents(config, agentId);
      const model = routes.get('suggestion')?.model ?? routes.get('fast')?.model
        ?? getSessionConfig(conversationId)?.modelOverride ?? resolveModelSelector(config, agentId, 'fast');
      if (!model) return;
      const prompt = await (this.deps.generate ?? generateNextTurnSuggestion)(snapshot, model, signal);
      if (!prompt || signal.aborted || !this.enabled() || this.latest.get(conversationId) !== entry
        || this.deps.isAcceptingInput(conversationId)) return;
      const current = readSuggestionSnapshot(conversationId);
      if (current?.sourceRunId !== sourceRunId || current.transcriptId !== transcriptId
        || current.inputRevision !== inputRevision || current.transcriptCursor !== transcriptCursor) return;
      entry.result = { id: randomUUID(), conversationId, transcriptId, sourceRunId, inputRevision,
        transcriptCursor, agentId, prompt, expiresAt };
      this.deps.emit(conversationId);
    } catch {
      log.debug({ sourceRunId, cancelled: signal.aborted }, 'Prediction skipped');
    } finally {
      this.running--;
    }
  }

  get(id: string, locale: 'zh' | 'en'): NextTurnSuggestionResponse {
    const result = this.latest.get(id)?.result;
    if (!result || !this.enabled() || result.expiresAt <= Date.now()) return { status: 'none' };
    return { status: 'ready', suggestion: { ...result, locale } };
  }
}
