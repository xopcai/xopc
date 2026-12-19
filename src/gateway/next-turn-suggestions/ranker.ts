import { createHash } from 'node:crypto';

import type { SuggestionIntent, SuggestionKind, SuggestionStyle } from '@xopcai/gateway-contract';

import type { AgentSuggestionPriors, DecayedPriorRow } from './priors-repository.js';
import type { SuggestionSnapshot } from './snapshot.js';

export type SuggestionCandidate = {
  prompt: string;
  intent: SuggestionIntent;
  kind: SuggestionKind;
  style: SuggestionStyle;
};

export type RankedSuggestionCandidate = SuggestionCandidate & {
  score: number;
  breakdown: {
    modelOrder: number;
    stateFit: number;
    intentPrior: number;
    stylePrior: number;
    repeatPenalty: number;
    explorationBonus: number;
  };
};

export type RankDecision = {
  selected: RankedSuggestionCandidate | null;
  ranked: RankedSuggestionCandidate[];
  filtered: Array<{ prompt: string; intent: SuggestionIntent; reason: string }>;
};

export const MIN_DISPLAY_SCORE = 0.42;

const MODEL_ORDER_SCORES = [1.0, 0.82, 0.65];
const PRIOR_ALPHA = 3;
const PRIOR_BETA = 7;

const NO_EXECUTE_RE = /(?:先|暂时|先别|不要|别|切勿).{0,6}(?:写代码|改代码|修改|实现|动手|执行|发送|发布|删除)|只(?:分析|给方案|讨论|看|聊聊)|analysis\s+only|do\s+not\s+(?:implement|modify|edit|change|write\s+code|execute)|don't\s+(?:implement|modify|edit|change|write\s+code)/iu;

export function isCandidateDisallowedByConstraints(
  candidate: SuggestionCandidate,
  snapshot: SuggestionSnapshot,
): string | null {
  const latestUserText = snapshot.messages.findLast(m => m.role === 'user')?.text ?? '';
  const disallowExecute = NO_EXECUTE_RE.test(latestUserText) || snapshot.interactionState.repairStatus === 'needed';
  if (disallowExecute && candidate.intent === 'execute') return 'constraint_no_execute';
  const repeatedPrompt = snapshot.recentShownPrompts.some(
    prev => promptLexicalOverlap(prev.prompt, candidate.prompt) >= 0.75,
  );
  if (repeatedPrompt) return 'recent_duplicate';
  return null;
}

function bigrams(text: string): Set<string> {
  const normalized = text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  const set = new Set<string>();
  if (normalized.length <= 2) {
    if (normalized) set.add(normalized);
    return set;
  }
  for (let i = 0; i < normalized.length - 1; i++) {
    set.add(normalized.slice(i, i + 2));
  }
  return set;
}

export function promptLexicalOverlap(a: string, b: string): number {
  const left = bigrams(a);
  const right = bigrams(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared++;
  }
  const union = left.size + right.size - shared;
  return union === 0 ? 0 : shared / union;
}

function stateFitScore(
  candidate: SuggestionCandidate,
  interactionState: SuggestionSnapshot['interactionState'],
): number {
  if (interactionState.repairStatus === 'needed') {
    if (candidate.intent === 'express') return 1.0;
    if (candidate.intent === 'deepen' || candidate.intent === 'challenge') return 0.65;
    if (candidate.intent === 'execute') return -0.8;
    return 0.35;
  }
  switch (interactionState.supportNeed) {
    case 'listen':
      if (candidate.intent === 'express') return 1.0;
      if (candidate.intent === 'deepen') return 0.6;
      if (candidate.intent === 'execute') return -0.6;
      return 0.35;
    case 'clarify':
      if (candidate.intent === 'deepen' || candidate.intent === 'plan' || candidate.intent === 'challenge') return 0.85;
      if (candidate.intent === 'execute') return 0.25;
      return 0.5;
    case 'advise':
      if (candidate.intent === 'challenge' || candidate.intent === 'plan' || candidate.intent === 'deepen') return 0.85;
      return 0.55;
    case 'act':
      if (candidate.intent === 'execute' || candidate.intent === 'verify' || candidate.intent === 'refine') return 0.85;
      if (candidate.intent === 'plan') return 0.65;
      return 0.5;
    case 'unknown':
    default:
      return 0.55;
  }
}

function shrunkIntentPrior(row: DecayedPriorRow | undefined): number {
  if (!row) return PRIOR_ALPHA / (PRIOR_ALPHA + PRIOR_BETA);
  const exactSubmitted = Math.max(0, row.submitted - row.edited);
  const positive = exactSubmitted * 1.0 + row.edited * 0.75 + row.implicitMatch * 0.65;
  const negative = row.dismissed * 1.2 + Math.max(0, row.shown - row.submitted - row.dismissed) * 0.08;
  return (positive + PRIOR_ALPHA) / (positive + negative + PRIOR_ALPHA + PRIOR_BETA);
}

function shrunkStylePrior(
  row: DecayedPriorRow | undefined,
  candidatePromptLen: number,
  avgActualCharLen: number | null,
): number {
  let score: number;
  if (!row) {
    score = PRIOR_ALPHA / (PRIOR_ALPHA + PRIOR_BETA);
  } else {
    const exactSubmitted = Math.max(0, row.submitted - row.edited);
    // Edited submissions signal "direction right, phrasing slightly off", so discount style slightly.
    const positive = exactSubmitted * 1.0 + row.edited * 0.35;
    const negative = row.dismissed * 1.0 + row.edited * 0.45;
    score = (positive + PRIOR_ALPHA) / (positive + negative + PRIOR_ALPHA + PRIOR_BETA);
  }
  if (avgActualCharLen !== null && avgActualCharLen > 0) {
    const ratio = Math.abs(candidatePromptLen - avgActualCharLen) / Math.max(12, avgActualCharLen);
    const lengthAdj = ratio <= 0.45 ? 0.12 : ratio >= 1.2 ? -0.1 : 0;
    score = Math.max(0, Math.min(1, score + lengthAdj));
  }
  return score;
}

function repeatPenalty(candidate: SuggestionCandidate, recent: SuggestionSnapshot['recentShownPrompts']): number {
  let consecutiveUnacceptedSameIntent = 0;
  for (const item of recent) {
    if (!item.accepted && item.intent === candidate.intent) consecutiveUnacceptedSameIntent++;
    else break;
  }
  if (consecutiveUnacceptedSameIntent >= 2) return 0.25;
  if (consecutiveUnacceptedSameIntent === 1) return 0.12;
  return 0;
}

function shouldExplore(snapshotKey: string): boolean {
  const digest = createHash('sha256').update(`explore:${snapshotKey}`).digest();
  return (digest[0]! % 100) < 15;
}

export function rankSuggestionCandidates(input: {
  candidates: SuggestionCandidate[];
  snapshot: SuggestionSnapshot;
  priors: AgentSuggestionPriors;
  snapshotKey: string;
  enableExploration?: boolean;
}): RankDecision {
  const { candidates, snapshot, priors, snapshotKey } = input;
  if (!candidates.length) return { selected: null, ranked: [], filtered: [] };

  const latestUserText = snapshot.messages.findLast(m => m.role === 'user')?.text ?? '';
  const disallowExecute = NO_EXECUTE_RE.test(latestUserText) || snapshot.interactionState.repairStatus === 'needed';
  const filtered: RankDecision['filtered'] = [];
  const eligible: Array<{ candidate: SuggestionCandidate; modelIndex: number }> = [];

  for (const [modelIndex, candidate] of candidates.entries()) {
    if (disallowExecute && candidate.intent === 'execute') {
      filtered.push({ prompt: candidate.prompt, intent: candidate.intent, reason: 'constraint_no_execute' });
      continue;
    }
    const repeatedPrompt = snapshot.recentShownPrompts.some(
      prev => promptLexicalOverlap(prev.prompt, candidate.prompt) >= 0.75,
    );
    if (repeatedPrompt) {
      filtered.push({ prompt: candidate.prompt, intent: candidate.intent, reason: 'recent_duplicate' });
      continue;
    }
    eligible.push({ candidate, modelIndex });
  }

  if (!eligible.length) return { selected: null, ranked: [], filtered };

  const exploreActive = input.enableExploration !== false && eligible.length >= 2 && shouldExplore(snapshotKey);
  const scored: RankedSuggestionCandidate[] = eligible.map(({ candidate, modelIndex }) => {
    const modelOrder = MODEL_ORDER_SCORES[modelIndex] ?? 0.4;
    const stateFit = stateFitScore(candidate, snapshot.interactionState);
    const intentPrior = shrunkIntentPrior(priors.intents.get(candidate.intent));
    const stylePrior = shrunkStylePrior(priors.styles.get(candidate.style), candidate.prompt.length, priors.avgActualCharLen);
    const repPenalty = repeatPenalty(candidate, snapshot.recentShownPrompts);
    const baseScore = 0.35 * modelOrder + 0.20 * stateFit + 0.30 * intentPrior + 0.15 * stylePrior - repPenalty;
    return {
      ...candidate,
      score: baseScore,
      breakdown: {
        modelOrder,
        stateFit,
        intentPrior,
        stylePrior,
        repeatPenalty: repPenalty,
        explorationBonus: 0,
      },
    };
  });

  if (exploreActive) {
    // Boost the strongest runner-up with a distinct intent if it has lower prior weight (prevents filter bubble).
    scored.sort((a, b) => b.score - a.score);
    const top = scored[0]!;
    const runnerUp = scored.slice(1).find(item => item.intent !== top.intent && item.score >= MIN_DISPLAY_SCORE);
    if (runnerUp && runnerUp.breakdown.intentPrior <= top.breakdown.intentPrior) {
      runnerUp.breakdown.explorationBonus = 0.12;
      runnerUp.score += 0.12;
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const winner = scored[0] && scored[0].score >= MIN_DISPLAY_SCORE ? scored[0] : null;
  return { selected: winner, ranked: scored, filtered };
}
