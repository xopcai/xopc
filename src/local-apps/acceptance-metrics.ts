import type { LocalAppAcceptanceCheck } from '@xopcai/gateway-contract';

import type { LocalAppAcceptanceRun } from './types.js';

export type LocalAppFailureCode =
  | 'focus_unfocusable_control'
  | 'focus_rejected'
  | 'missing_accessible_name'
  | 'mobile_overflow'
  | 'mobile_touch_target'
  | 'empty_content'
  | 'missing_document'
  | 'criteria_target_not_ready'
  | 'criteria_assertion_failed'
  | 'unknown_failure';

export interface LocalAppFailureCount {
  code: LocalAppFailureCode;
  count: number;
  sampleMessage: string;
}

export interface LocalAppQualitySummary {
  totalApps: number;
  totalRuns: number;
  passAt1Count: number;
  passAt1Rate: number;
  recoveredCount: number;
  finalPassCount: number;
  finalPassRate: number;
  topFailures: LocalAppFailureCount[];
}

export function classifyAcceptanceCheckFailure(check: LocalAppAcceptanceCheck): LocalAppFailureCode {
  const message = check.message;
  if (check.id === 'document') return 'missing_document';
  if (check.id === 'content') return 'empty_content';
  if (check.id === 'mobile_viewport') {
    if (/overflows horizontally/i.test(message)) return 'mobile_overflow';
    if (/36px minimum mobile touch target/i.test(message)) return 'mobile_touch_target';
    return 'unknown_failure';
  }
  if (check.id === 'interaction') {
    if (/need an accessible name/i.test(message)) return 'missing_accessible_name';
    if (/not keyboard-focusable/i.test(message)) return 'focus_unfocusable_control';
    if (/could not receive focus/i.test(message)) return 'focus_rejected';
    return 'unknown_failure';
  }
  if (check.id === 'criteria') {
    if (/Target ".*" was not (ready|found)/i.test(message)) return 'criteria_target_not_ready';
    return 'criteria_assertion_failed';
  }
  return 'unknown_failure';
}

export function summarizeLocalAppAcceptanceQuality(
  runs: readonly LocalAppAcceptanceRun[],
): LocalAppQualitySummary {
  const byApp = new Map<string, LocalAppAcceptanceRun[]>();
  const failureCounts = new Map<LocalAppFailureCode, { count: number; sampleMessage: string }>();

  for (const run of runs) {
    const list = byApp.get(run.appId) ?? [];
    list.push(run);
    byApp.set(run.appId, list);

    for (const check of run.checks) {
      if (check.status !== 'failed') continue;
      const code = classifyAcceptanceCheckFailure(check);
      const existing = failureCounts.get(code);
      if (existing) {
        existing.count += 1;
      } else {
        failureCounts.set(code, { count: 1, sampleMessage: check.message });
      }
    }
  }

  let passAt1Count = 0;
  let recoveredCount = 0;
  let finalPassCount = 0;

  for (const appRuns of byApp.values()) {
    const ordered = [...appRuns].toSorted((a, b) => a.createdAt - b.createdAt);
    const first = ordered[0];
    const latest = ordered[ordered.length - 1];
    if (first?.status === 'passed') {
      passAt1Count += 1;
    } else if (ordered.some((run) => run.status === 'passed')) {
      recoveredCount += 1;
    }
    if (latest?.status === 'passed') {
      finalPassCount += 1;
    }
  }

  const totalApps = byApp.size;
  const topFailures: LocalAppFailureCount[] = [...failureCounts.entries()]
    .map(([code, data]) => ({ code, count: data.count, sampleMessage: data.sampleMessage }))
    .toSorted((a, b) => b.count - a.count || a.code.localeCompare(b.code));

  return {
    totalApps,
    totalRuns: runs.length,
    passAt1Count,
    passAt1Rate: totalApps > 0 ? passAt1Count / totalApps : 0,
    recoveredCount,
    finalPassCount,
    finalPassRate: totalApps > 0 ? finalPassCount / totalApps : 0,
    topFailures,
  };
}
