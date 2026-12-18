import { queryLogs, type LogEntry } from '../../../utils/logger/log-store.js';
import { collectDoctorResults } from './flow.js';
import type { CheckResult, DoctorContext } from './types.js';

export interface IncidentGroup {
  fingerprint: string;
  level: string;
  module: string;
  status: 'new' | 'ongoing';
  recentCount: number;
  baselineCount: number;
  sampleMessage: string;
  latestTimestamp: string;
  nextCommand: string;
}

export interface DoctorInvestigationReport {
  ok: boolean;
  windowHours: number;
  baselineDays: number;
  healthSummary: {
    pass: number;
    warn: number;
    fail: number;
    skip: number;
  };
  failingChecks: Array<{
    id: string;
    label: string;
    status: CheckResult['status'];
    message: string;
    hints: string[];
  }>;
  incidentGroups: IncidentGroup[];
  baselineTruncated?: boolean;
  nextCommands: string[];
}

/**
 * Strip volatile IDs, UUIDs, hex digests, timestamps, and numbers so repeated
 * failures across runs collapse into a single deduplicated incident group.
 */
export function normalizeErrorFingerprint(moduleName: string | undefined, message: string): string {
  const normalized = message
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<hash>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '<ts>')
    .replace(/\b\d+(?:\.\d+)?(ms|s|m|h|kb|mb|gb)?\b/gi, (_, unit?: string) => (unit ? `<n>${unit.toLowerCase()}` : '<n>'))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  return `${moduleName || 'core'}:${normalized}`;
}

export function groupLogIncidents(
  recentEntries: readonly LogEntry[],
  baselineEntries: readonly LogEntry[],
): IncidentGroup[] {
  const baselineCounts = new Map<string, number>();
  for (const entry of baselineEntries) {
    const fp = normalizeErrorFingerprint(entry.module, entry.message);
    baselineCounts.set(fp, (baselineCounts.get(fp) ?? 0) + 1);
  }

  const grouped = new Map<string, IncidentGroup>();
  for (const entry of recentEntries) {
    const fp = normalizeErrorFingerprint(entry.module, entry.message);
    const existing = grouped.get(fp);
    if (existing) {
      existing.recentCount += 1;
      if (entry.timestamp > existing.latestTimestamp) {
        existing.latestTimestamp = entry.timestamp;
      }
      continue;
    }
    const baseCount = baselineCounts.get(fp) ?? 0;
    const mod = entry.module || 'core';
    const nextCommand = entry.module
      ? `xopc logs query --module ${entry.module} --level ${entry.level} --limit 20 --json`
      : `xopc logs query --level ${entry.level} --limit 20 --json`;
    grouped.set(fp, {
      fingerprint: fp,
      level: entry.level,
      module: mod,
      status: baseCount === 0 ? 'new' : 'ongoing',
      recentCount: 1,
      baselineCount: baseCount,
      sampleMessage: entry.message.slice(0, 220),
      latestTimestamp: entry.timestamp,
      nextCommand,
    });
  }

  return [...grouped.values()].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'new' ? -1 : 1;
    return b.recentCount - a.recentCount;
  });
}

export async function runDoctorInvestigation(
  ctx: DoctorContext,
  options: { windowHours?: number; baselineDays?: number } = {},
): Promise<DoctorInvestigationReport> {
  const rawWindow = typeof options.windowHours === 'number' && Number.isFinite(options.windowHours)
    ? Math.trunc(options.windowHours)
    : 24;
  const rawBaseline = typeof options.baselineDays === 'number' && Number.isFinite(options.baselineDays)
    ? Math.trunc(options.baselineDays)
    : 7;
  const windowHours = Math.max(1, Math.min(168, rawWindow));
  const baselineDays = Math.max(1, Math.min(30, rawBaseline));
  const baselineLimit = 2000;

  const now = Date.now();
  const recentFrom = new Date(now - windowHours * 3_600_000).toISOString();
  const baselineFrom = new Date(now - (windowHours * 3_600_000 + baselineDays * 86_400_000)).toISOString();

  const [checks, recentLogs, baselineLogs] = await Promise.all([
    collectDoctorResults(ctx),
    queryLogs({ levels: ['error', 'fatal'], from: recentFrom, limit: 200, order: 'desc' }).catch(() => []),
    queryLogs({ levels: ['error', 'fatal'], from: baselineFrom, to: recentFrom, limit: baselineLimit, order: 'desc' }).catch(() => []),
  ]);
  const baselineTruncated = baselineLogs.length >= baselineLimit;

  const healthSummary = {
    pass: checks.filter((c) => c.status === 'pass').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    fail: checks.filter((c) => c.status === 'fail').length,
    skip: checks.filter((c) => c.status === 'skip').length,
  };

  const failingChecks = checks
    .filter((c) => c.status === 'fail' || c.status === 'warn')
    .map((c) => ({
      id: c.id,
      label: c.label,
      status: c.status,
      message: c.message,
      hints: c.hints,
    }));

  const incidentGroups = groupLogIncidents(recentLogs, baselineLogs);

  const nextCommands: string[] = [];
  if (healthSummary.fail > 0) {
    nextCommands.push('xopc doctor --fix');
  }
  for (const group of incidentGroups.slice(0, 3)) {
    if (!nextCommands.includes(group.nextCommand)) {
      nextCommands.push(group.nextCommand);
    }
  }
  if (nextCommands.length === 0) {
    nextCommands.push('xopc gateway status --json');
  }

  return {
    ok: healthSummary.fail === 0 && incidentGroups.length === 0,
    windowHours,
    baselineDays,
    healthSummary,
    failingChecks,
    incidentGroups: incidentGroups.slice(0, 20),
    ...(baselineTruncated ? { baselineTruncated: true } : {}),
    nextCommands,
  };
}

export function printInvestigationReport(report: DoctorInvestigationReport): void {
  console.log(
    `\nxopc Investigation (last ${report.windowHours}h vs prior ${report.baselineDays}d baseline): ${report.ok ? 'HEALTHY' : 'ISSUES FOUND'}\n`,
  );
  console.log(
    `Checks: ${report.healthSummary.pass} pass, ${report.healthSummary.warn} warn, ${report.healthSummary.fail} fail`,
  );

  if (report.failingChecks.length > 0) {
    console.log('\nFailing / Warning Checks:');
    for (const check of report.failingChecks) {
      console.log(`  [${check.status.toUpperCase()}] ${check.label}: ${check.message}`);
      for (const hint of check.hints) {
        console.log(`    -> ${hint}`);
      }
    }
  }

  if (report.incidentGroups.length > 0) {
    console.log(`\nError Log Groups (${report.incidentGroups.length}):`);
    for (const group of report.incidentGroups) {
      console.log(
        `  [${group.status.toUpperCase()}] ${group.module} (${group.recentCount} recent, ${group.baselineCount} baseline): ${group.sampleMessage}`,
      );
      console.log(`    Next: ${group.nextCommand}`);
    }
  } else {
    console.log('\nNo error/fatal log incidents in the recent window.');
  }

  console.log('\nRecommended Next Commands:');
  for (const cmd of report.nextCommands) {
    console.log(`  $ ${cmd}`);
  }
  console.log();
}
