import { voiceTelemetry } from './telemetry.js';
import {
  hasContinuationHint,
  type TurnDecision,
  type TurnPolicy,
  type TurnSnapshot,
} from './turnPolicy.js';

export const SEMANTIC_EOU_TIMEOUT_MS = 120;
const COMPLETE_HOLD_MS = 80;
const WAIT_HOLD_MS = 650;
const GREETING_HOLD_MS = 1_100;
const INCOMPLETE_HOLD_MS = 1_800;
const MAX_BACKCHANNEL_DURATION_MS = 900;

export interface SemanticTurnContext {
  text: string;
  silenceDurationMs: number;
  speechDurationMs?: number;
  isAssistantSpeaking?: boolean;
  vadMode?: 'server_vad' | 'fast_semantic';
  recentTurns?: ReadonlyArray<{ role: 'user' | 'assistant'; text: string }>;
}

export interface SemanticTurnScores {
  /** Probability [0, 1] that the speaker has finished their turn. */
  pEndOfTurn: number;
  /** Probability [0, 1] that the utterance is purely a backchannel ("嗯/好/uh-huh"). */
  pBackchannel: number;
  latencyMs?: number;
}

/**
 * Pluggable inference backend for semantic end-of-utterance detection.
 * In production, wired to `xopc-link-daemon` (Rust `ort` ONNX runner) over Admin IPC
 * so Node.js Gateway stays 100% pure JS.
 */
export interface SemanticTurnEvaluator {
  evaluate(context: SemanticTurnContext, signal?: AbortSignal): Promise<SemanticTurnScores>;
}

const STOP_OR_CORRECTION_RE =
  /(?:停一下|停|不对|不是|别说了|打断|换个|重新|取消|算了|\b(?:stop|no|nope|cancel|actually)\b)/iu;

const CONTINUATION_PAUSE_RE =
  /(?:我想问(?:一下)?|等一下|等等|等一等|\b(?:wait|hold on|hang on)\b)[\s。！？、，；：,.!?;:]*$/iu;

const BACKCHANNEL_TOKEN =
  '(?:嗯+|嗯嗯|好的|好呀|好啊|好哒|好|对|对对|对的|是的|是啊|没错|明白|明白了|收到|了解|知道了|哦+|喔+|行|行的|可以|继续|请继续|然后呢|uh[\\s-]?huh|mm[\\s-]?hmm|mhm|yeah|yep|yup|right|ok|okay|got it|i see|sure|go on|continue)';

const BACKCHANNEL_EXACT_RE = new RegExp(
  `^${BACKCHANNEL_TOKEN}(?:[\\s，,、]*${BACKCHANNEL_TOKEN}){0,2}[\\s，。！？、；：,.!?;:]*$`,
  'iu',
);

const COMPLETE_QUESTION_OR_COMMAND_RE =
  /(?:吗|呢|吧|么|\?|？|！|!|。)$/u;

const SHORT_GREETING_RE =
  /^(?:你好|您好|嗨|哈喽|喂|hello|hi|hey)[\s。！？、，；：,.!?;:]*$/iu;

export function isLikelyBackchannel(text: string, speechDurationMs?: number): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 24) return false;
  if (speechDurationMs !== undefined && speechDurationMs > MAX_BACKCHANNEL_DURATION_MS) return false;
  if (STOP_OR_CORRECTION_RE.test(trimmed) || CONTINUATION_PAUSE_RE.test(trimmed)) return false;
  return BACKCHANNEL_EXACT_RE.test(trimmed);
}

export function evaluateHeuristicSemanticScores(context: SemanticTurnContext): SemanticTurnScores {
  const text = context.text.trim();
  if (!text) return { pEndOfTurn: 0.1, pBackchannel: 0 };

  if (
    context.isAssistantSpeaking &&
    isLikelyBackchannel(text, context.speechDurationMs)
  ) {
    return { pEndOfTurn: 0.15, pBackchannel: 0.92 };
  }

  if (hasContinuationHint(text) || CONTINUATION_PAUSE_RE.test(text)) {
    return { pEndOfTurn: 0.2, pBackchannel: 0.02 };
  }

  if (STOP_OR_CORRECTION_RE.test(text)) {
    return { pEndOfTurn: 0.9, pBackchannel: 0.02 };
  }

  if (SHORT_GREETING_RE.test(text)) {
    // Fast 180ms semantic VAD (Higgs) waits 1.1s after a lone greeting so the user can state their request;
    // standard server_vad already waited silenceDurationMs so a lone greeting commits immediately.
    return context.vadMode === 'fast_semantic'
      ? { pEndOfTurn: 0.45, pBackchannel: 0.08 }
      : { pEndOfTurn: 0.85, pBackchannel: 0.05 };
  }

  if (COMPLETE_QUESTION_OR_COMMAND_RE.test(text) || text.length >= 10) {
    return { pEndOfTurn: 0.86, pBackchannel: 0.03 };
  }

  if (context.vadMode !== 'fast_semantic' || context.silenceDurationMs >= 500) {
    return { pEndOfTurn: 0.82, pBackchannel: 0.05 };
  }

  return { pEndOfTurn: 0.65, pBackchannel: 0.05 };
}

export function scoresToTurnDecision(
  scores: SemanticTurnScores,
  context: SemanticTurnContext,
  source: 'semantic' | 'heuristic',
): TurnDecision {
  const trimmed = context.text.trim();
  if (
    context.isAssistantSpeaking &&
    scores.pBackchannel >= 0.8 &&
    (context.speechDurationMs === undefined || context.speechDurationMs < MAX_BACKCHANNEL_DURATION_MS) &&
    !STOP_OR_CORRECTION_RE.test(trimmed)
  ) {
    return {
      disposition: 'backchannel',
      confidence: Math.min(1, Math.max(0, scores.pBackchannel)),
      holdMs: 0,
      source,
      latencyMs: scores.latencyMs,
    };
  }

  if (scores.pEndOfTurn >= 0.78) {
    return {
      disposition: 'complete',
      confidence: Math.min(1, Math.max(0, scores.pEndOfTurn)),
      holdMs: COMPLETE_HOLD_MS,
      source,
      latencyMs: scores.latencyMs,
    };
  }

  if (scores.pEndOfTurn >= 0.35) {
    return {
      disposition: 'wait',
      confidence: Math.min(1, Math.max(0, scores.pEndOfTurn)),
      holdMs: SHORT_GREETING_RE.test(trimmed) ? GREETING_HOLD_MS : WAIT_HOLD_MS,
      source,
      latencyMs: scores.latencyMs,
    };
  }

  return {
    disposition: 'incomplete',
    confidence: Math.min(1, Math.max(0, 1 - scores.pEndOfTurn)),
    holdMs: INCOMPLETE_HOLD_MS,
    source,
    latencyMs: scores.latencyMs,
  };
}

/**
 * Two-tier Hybrid Semantic EOU + Backchannel Policy.
 * Calls the optional Rust `ort` daemon evaluator with a strict 120ms timeout,
 * falling back seamlessly to the multilingual heuristic scorer (synchronously
 * when no daemon evaluator is attached) so calls never stall.
 */
export function createSemanticTurnPolicy(options?: {
  evaluator?: SemanticTurnEvaluator;
  timeoutMs?: number;
  getRecentTurns?: () => ReadonlyArray<{ role: 'user' | 'assistant'; text: string }>;
}): TurnPolicy {
  const timeoutMs = options?.timeoutMs ?? SEMANTIC_EOU_TIMEOUT_MS;

  return {
    decide(snapshot: TurnSnapshot): TurnDecision | Promise<TurnDecision> {
      const startedAt = performance.now();
      const context: SemanticTurnContext = {
        text: snapshot.text,
        silenceDurationMs: snapshot.silenceDurationMs,
        speechDurationMs: snapshot.speechDurationMs,
        isAssistantSpeaking: snapshot.isAssistantSpeaking,
        vadMode: snapshot.vadMode,
        recentTurns: options?.getRecentTurns?.(),
      };

      if (!options?.evaluator) {
        const scores = evaluateHeuristicSemanticScores(context);
        const latencyMs = Number((performance.now() - startedAt).toFixed(2));
        voiceTelemetry.recordTiming('eou_latency_ms', latencyMs);
        return scoresToTurnDecision({ ...scores, latencyMs }, context, 'heuristic');
      }

      const evaluator = options.evaluator;
      return (async () => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const scores = await Promise.race([
            evaluator.evaluate(context, controller.signal),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                controller.abort();
                reject(new Error('Semantic EOU timeout'));
              }, timeoutMs);
            }),
          ]);
          const latencyMs = scores.latencyMs ?? Number((performance.now() - startedAt).toFixed(2));
          voiceTelemetry.recordTiming('eou_latency_ms', latencyMs);
          return scoresToTurnDecision({ ...scores, latencyMs }, context, 'semantic');
        } catch {
          const scores = evaluateHeuristicSemanticScores(context);
          const latencyMs = Number((performance.now() - startedAt).toFixed(2));
          voiceTelemetry.recordTiming('eou_latency_ms', latencyMs);
          return scoresToTurnDecision({ ...scores, latencyMs }, context, 'heuristic');
        } finally {
          if (timer) clearTimeout(timer);
        }
      })();
    },
  };
}
