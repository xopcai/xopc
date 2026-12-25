import { performanceDiagnosticsEnabled } from '@/lib/performance/diagnostics';

export type StreamingRenderMetricsSnapshot = {
  key: string;
  deltaCount: number;
  commitCount: number;
  averageCommitIntervalMs: number;
  parseCount: number;
  averageParseMs: number;
  latestParseMs: number;
  longestParseMs: number;
  parseP95Ms: number;
  stableBlockCount: number;
  tailLength: number;
  latestContentLength: number;
  terminalBacklogChars: number;
  active: boolean;
};

type MutableStreamingRenderMetrics = {
  key: string;
  deltaCount: number;
  commitCount: number;
  firstCommitAt?: number;
  lastCommitAt?: number;
  parseCount: number;
  totalParseMs: number;
  latestParseMs: number;
  longestParseMs: number;
  parseSamples: number[];
  stableBlockCount: number;
  tailLength: number;
  latestContentLength: number;
  terminalBacklogChars: number;
  active: boolean;
};

const MAX_TRACKED_STREAMS = 40;
const metrics = new Map<string, MutableStreamingRenderMetrics>();
// Production pacing needs only one number per active response, even with diagnostics off.
const activeParseMs = new Map<string, number>();
const activeKeys = new Set<string>();
let performanceObserversStarted = false;

function now(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

function metricFor(key: string): MutableStreamingRenderMetrics | null {
  if (!performanceDiagnosticsEnabled || !key) return null;
  const existing = metrics.get(key);
  if (existing) return existing;
  if (metrics.size >= MAX_TRACKED_STREAMS) {
    const oldestKey = metrics.keys().next().value;
    if (oldestKey) {
      metrics.delete(oldestKey);
      activeKeys.delete(oldestKey);
    }
  }
  const created: MutableStreamingRenderMetrics = {
    key,
    deltaCount: 0,
    commitCount: 0,
    parseCount: 0,
    totalParseMs: 0,
    latestParseMs: 0,
    longestParseMs: 0,
    parseSamples: [],
    stableBlockCount: 0,
    tailLength: 0,
    latestContentLength: 0,
    terminalBacklogChars: 0,
    active: false,
  };
  metrics.set(key, created);
  return created;
}

export type PageRenderMetricsSnapshot = { layoutShiftScore: number; longTaskCount: number; longestTaskMs: number };
const pageMetrics: PageRenderMetricsSnapshot = { layoutShiftScore: 0, longTaskCount: 0, longestTaskMs: 0 };

export function getPageRenderMetrics(): PageRenderMetricsSnapshot { return { ...pageMetrics }; }

function startPerformanceObservers(): void {
  if (
    performanceObserversStarted ||
    !performanceDiagnosticsEnabled ||
    typeof PerformanceObserver === 'undefined'
  ) {
    return;
  }
  performanceObserversStarted = true;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & {
          value?: number;
          hadRecentInput?: boolean;
        };
        if (shift.hadRecentInput || !Number.isFinite(shift.value)) continue;
        if (activeKeys.size) pageMetrics.layoutShiftScore += shift.value ?? 0;
      }
    }).observe({ type: 'layout-shift' });
  } catch {
    // The browser does not expose layout-shift entries.
  }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (activeKeys.size) {
          pageMetrics.longTaskCount += 1;
          pageMetrics.longestTaskMs = Math.max(pageMetrics.longestTaskMs, entry.duration);
        }
      }
    }).observe({ type: 'longtask' });
  } catch {
    // The browser does not expose longtask entries.
  }
}

export function startStreamingRenderMetrics(key: string): void {
  activeParseMs.set(key, 0);
  const metric = metricFor(key);
  if (!metric) return;
  metric.active = true;
  activeKeys.add(key);
  startPerformanceObservers();
}

export function finishStreamingRenderMetrics(key: string): void {
  activeParseMs.delete(key);
  const metric = metrics.get(key);
  if (!metric) return;
  metric.active = false;
  activeKeys.delete(key);
}

export function recordStreamingDelta(key: string, contentLength: number): void {
  const metric = metricFor(key);
  if (!metric) return;
  metric.deltaCount += 1;
  metric.latestContentLength = contentLength;
}

export function recordStreamingCommit(key: string, contentLength: number): void {
  const metric = metricFor(key);
  if (!metric) return;
  const timestamp = now();
  metric.commitCount += 1;
  metric.firstCommitAt ??= timestamp;
  metric.lastCommitAt = timestamp;
  metric.latestContentLength = contentLength;
}

export function recordStreamingTerminalFlush(key: string, backlogChars: number): void {
  const metric = metricFor(key);
  if (!metric) return;
  metric.terminalBacklogChars = Math.max(0, backlogChars);
}

export function recordStreamingParse(key: string, durationMs: number): void {
  if (activeParseMs.has(key)) activeParseMs.set(key, durationMs);
  const metric = metricFor(key);
  if (!metric) return;
  metric.parseCount += 1;
  metric.totalParseMs += durationMs;
  metric.latestParseMs = durationMs;
  metric.longestParseMs = Math.max(metric.longestParseMs, durationMs);
  metric.parseSamples.push(durationMs);
  if (metric.parseSamples.length > 200) metric.parseSamples.shift();
}

export function recordStreamingShape(
  key: string,
  stableBlockCount: number,
  tailLength: number,
): void {
  const metric = metricFor(key);
  if (!metric) return;
  metric.stableBlockCount = stableBlockCount;
  metric.tailLength = tailLength;
}

function snapshot(metric: MutableStreamingRenderMetrics): StreamingRenderMetricsSnapshot {
  const commitWindow =
    metric.firstCommitAt != null && metric.lastCommitAt != null
      ? metric.lastCommitAt - metric.firstCommitAt
      : 0;
  return {
    key: metric.key,
    deltaCount: metric.deltaCount,
    commitCount: metric.commitCount,
    averageCommitIntervalMs:
      metric.commitCount > 1 ? commitWindow / (metric.commitCount - 1) : 0,
    parseCount: metric.parseCount,
    averageParseMs: metric.parseCount > 0 ? metric.totalParseMs / metric.parseCount : 0,
    latestParseMs: metric.latestParseMs,
    longestParseMs: metric.longestParseMs,
    parseP95Ms: [...metric.parseSamples].sort((a, b) => a - b)[Math.max(0, Math.ceil(metric.parseSamples.length * .95) - 1)] ?? 0,
    stableBlockCount: metric.stableBlockCount,
    tailLength: metric.tailLength,
    latestContentLength: metric.latestContentLength,
    terminalBacklogChars: metric.terminalBacklogChars,
    active: metric.active,
  };
}

export function getStreamingRenderMetrics(): StreamingRenderMetricsSnapshot[] {
  return Array.from(metrics.values(), snapshot);
}

export function getLatestStreamingParseMs(key: string): number {
  return activeParseMs.get(key) ?? metrics.get(key)?.latestParseMs ?? 0;
}

export function resetStreamingRenderMetrics(): void {
  metrics.clear();
  activeKeys.clear();
  activeParseMs.clear();
  Object.assign(pageMetrics, { layoutShiftScore: 0, longTaskCount: 0, longestTaskMs: 0 });
}

declare global {
  interface Window {
    __xopcStreamingRenderMetrics?: () => StreamingRenderMetricsSnapshot[];
    __xopcPageRenderMetrics?: () => PageRenderMetricsSnapshot;
  }
}

if (performanceDiagnosticsEnabled && typeof window !== 'undefined') {
  window.__xopcStreamingRenderMetrics = getStreamingRenderMetrics;
  window.__xopcPageRenderMetrics = getPageRenderMetrics;
}
