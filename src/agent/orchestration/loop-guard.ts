import { createHash } from 'node:crypto';

export interface RecentToolCall {
  name: string;
  params: unknown;
  resultPreview?: string;
  revision?: string;
}

function fingerprint(call: RecentToolCall): string {
  // Receipt paths and test timings change even when the command adds no evidence.
  const normalized = call.name === 'exec_command' ? { ...call, resultPreview: call.resultPreview
    ?.replace(/^Log: [^\n]*$/gm, 'Log: [recorded]')
    .replace(/^(\s*(?:# |ℹ )?duration_ms:? )\d+(?:\.\d+)?$/gm, '$1[timing]') } : call;
  const value = JSON.stringify(normalized, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
  return createHash('sha256').update(value).digest('hex');
}

export interface ToolLoopDetectionResult {
  injection: string | null;
  stalledStreak: number;
  alternating: boolean;
  escalateToClosing: boolean;
  toolName?: string;
}

const LOOP_ESCALATION_STREAK = 6;

/** Warn on a stalled tail, and signal escalation to closing after sustained no-progress loops. */
export function detectToolLoops(
  recentCalls: readonly RecentToolCall[],
  escalationThreshold = LOOP_ESCALATION_STREAK,
): ToolLoopDetectionResult {
  const calls = recentCalls.slice(-12);
  const last = calls.at(-1);
  if (!last) {
    return { injection: null, stalledStreak: 0, alternating: false, escalateToClosing: false };
  }
  const hashes = calls.map(fingerprint);
  let identicalCount = 0;
  for (let index = hashes.length - 1; index >= 0 && hashes[index] === hashes.at(-1); index--) {
    identicalCount += 1;
  }

  let alternatingStreak = 0;
  for (const period of [2, 3]) {
    if (hashes.length >= period * 2) {
      const cycle = hashes.slice(-period);
      let matched = period;
      for (let cursor = hashes.length - period - 1; cursor >= 0; cursor -= 1) {
        const expected = cycle[((cursor - (hashes.length - period)) % period + period) % period];
        if (hashes[cursor] === expected) {
          matched += 1;
        } else {
          break;
        }
      }
      if (matched >= period * 2) {
        alternatingStreak = Math.max(alternatingStreak, matched);
      }
    }
  }

  const alternating = alternatingStreak >= 4;
  const stalledStreak = Math.max(identicalCount >= 4 ? identicalCount : 0, alternatingStreak);
  if (stalledStreak < 4) {
    return { injection: null, stalledStreak: 0, alternating: false, escalateToClosing: false };
  }

  const escalateToClosing = stalledStreak >= escalationThreshold;
  const detail = identicalCount >= 4 ? `${identicalCount} identical calls` : 'repeated cycle';
  const injection = escalateToClosing
    ? `Sustained tool loop detected (${last.name}, ${detail}, streak ${stalledStreak}) with no new evidence. Stop exploratory retries immediately, publish any verified artifacts/findings you already have, and deliver a concise final handoff stating the remaining blocker.`
    : `Repeated tool calls are producing no new evidence (${last.name}, ${detail}). Change the query or fix the cause before retrying. For a running job use wait_async or exec_command(action="wait"). Tools remain available for a different argument or a changed workspace.`;

  return {
    injection,
    stalledStreak,
    alternating,
    escalateToClosing,
    toolName: last.name,
  };
}
