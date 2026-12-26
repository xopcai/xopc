import { redactBrowserUrl } from '@xopcai/browser-control-contract';

export interface CapturedBrowserDialog {
  type: string;
  message: string;
  action: 'dismissed' | 'accepted';
  timestamp: number;
}

export interface ActionDeltaBaseline {
  url: string;
  tabCount: number;
  networkLogLen: number;
  dialogCount: number;
}

export interface FailedRequestSummary {
  method: string;
  url: string;
  status?: number;
}

export interface BrowserActionDelta {
  urlChanged?: { from: string; to: string };
  tabCountChanged?: { from: number; to: number };
  failedRequests: FailedRequestSummary[];
  dialogs: CapturedBrowserDialog[];
  availablePlaybooks?: string[];
}

const IGNORED_DELTA_RESOURCE_TYPES = new Set(['image', 'font', 'media', 'stylesheet', 'other']);

export function computeBrowserActionDelta(params: {
  baseline: ActionDeltaBaseline;
  finalUrl: string;
  finalTabCount: number;
  recentNetworkEntries: ReadonlyArray<{
    url: string;
    method: string;
    status?: number;
    resourceType: string;
    failed?: boolean;
  }>;
  recentDialogs: readonly CapturedBrowserDialog[];
}): BrowserActionDelta {
  const fromUrl = redactBrowserUrl(params.baseline.url);
  const toUrl = redactBrowserUrl(params.finalUrl);
  const urlChanged = fromUrl !== toUrl ? { from: fromUrl, to: toUrl } : undefined;
  const tabCountChanged = params.baseline.tabCount !== params.finalTabCount
    ? { from: params.baseline.tabCount, to: params.finalTabCount }
    : undefined;

  const failedRequests: FailedRequestSummary[] = [];
  for (const entry of params.recentNetworkEntries) {
    if (!entry.failed) continue;
    if (IGNORED_DELTA_RESOURCE_TYPES.has(entry.resourceType)) continue;
    failedRequests.push({
      method: entry.method,
      url: entry.url,
      ...(entry.status !== undefined ? { status: entry.status } : {}),
    });
    if (failedRequests.length >= 3) break;
  }

  return {
    ...(urlChanged ? { urlChanged } : {}),
    ...(tabCountChanged ? { tabCountChanged } : {}),
    failedRequests,
    dialogs: params.recentDialogs.slice(-3),
  };
}

/** Format a compact `[Delta: ...]` line for `factsHeader`, or `undefined` when nothing notable changed. */
export function formatBrowserActionDeltaLine(delta: BrowserActionDelta): string | undefined {
  const parts: string[] = [];
  if (delta.urlChanged) {
    parts.push(`Navigated: ${delta.urlChanged.from} -> ${delta.urlChanged.to}`);
  }
  if (delta.tabCountChanged) {
    parts.push(`Tabs: ${delta.tabCountChanged.from} -> ${delta.tabCountChanged.to}`);
  }
  if (delta.dialogs.length > 0) {
    parts.push(`Dialogs: ${delta.dialogs.map((d) => `${d.type}(${JSON.stringify(d.message.slice(0, 80))})`).join(', ')}`);
  }
  if (delta.failedRequests.length > 0) {
    parts.push(`Failed requests: ${delta.failedRequests.map((r) => `${r.method} ${r.url}${r.status ? ` (${r.status})` : ' (failed)'}`).join(', ')}`);
  }
  if (delta.availablePlaybooks && delta.availablePlaybooks.length > 0) {
    parts.push(`Playbooks: ${delta.availablePlaybooks.join(', ')}`);
  }
  if (parts.length === 0) return undefined;
  return `[Delta: ${parts.join(' | ')}]`;
}
