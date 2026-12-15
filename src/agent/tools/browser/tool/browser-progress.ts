import { createHash } from 'node:crypto';

import type { BrowserActionReceipt, BrowserControlError, BrowserExtractedText } from '@xopcai/browser-control-contract';

type Details = {
  ok?: boolean;
  kind?: string;
  receipt?: BrowserActionReceipt;
  pages?: BrowserExtractedText[];
  error?: BrowserControlError;
};

function page({ tabId, url, title, offset, text, hasMore, totalChars }: BrowserExtractedText) {
  return [tabId, url, title, offset, text, hasMore, totalChars];
}

function evidence(details?: Details) {
  if (details?.kind === 'browser_page_reads' && details.ok) return details.pages?.map(page);
  const r = details?.receipt;
  const error = details?.error;
  if (error && !['EXPECTATION_FAILED', 'TARGET_NOT_FOUND', 'STALE_OBSERVATION'].includes(error.code)) return;
  if (r && (r.writeEvidence || r.risk === 'destructive' || r.risk === 'external_effect' || r.risk === 'sensitive')) return;
  if (r?.extracted) return page(r.extracted);
  if (r?.domQuery) return [r.domQuery.tabId, r.domQuery.url, r.domQuery.totalMatched, r.domQuery.items];
  if (r?.network) return [r.network.url, r.network.entries];
  if (r?.tabs) return r.tabs;
  if (r?.scriptResult) {
    if (r.risk !== 'read' || (r.scriptResult.value === undefined && !r.scriptResult.logs.length)) return;
    return [r.observation?.url, r.observation?.textExcerpt, r.scriptResult.value, r.scriptResult.logs, r.scriptResult.stateKeys];
  }
  const obs = r?.observation ?? error?.observation;
  if (!obs) return error && [error.code, error.message];
  if (r && !['observe', 'navigate', 'history', 'wait', 'click', 'resolve'].includes(r.action)) return;
  return [error?.code, error?.message, obs.tabId, obs.url, obs.title, obs.textExcerpt, obs.dialogs,
    obs.nodes.map(n => [n.role, n.name, n.href, n.value, n.description, n.states])];
}

/** Detect short cycles in returned evidence, independent of call arguments and revision churn. */
export class BrowserProgress {
  private readonly recent: string[] = [];
  private repeats = 0;
  private reads = 0;
  private reviewed = false;

  record(
    result: { details?: unknown; content?: readonly { type: string }[] },
    fractionUsed = 0,
  ): 'review' | 'recover' | 'handoff' | undefined {
    const details = result.details as Details | undefined;
    const r = details?.receipt;
    const data = result.content?.some(p => p.type === 'image') ? undefined : evidence(details);
    const reading = details?.ok && (details.kind === 'browser_page_reads' || r?.extracted
      || r?.domQuery || r?.network || r?.scriptResult || r?.action === 'observe');
    this.reads = reading && data !== undefined ? this.reads + 1 : 0;
    if (data === undefined) {
      this.recent.length = this.repeats = 0;
      return;
    }
    const key = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    this.repeats = this.recent.includes(key) ? this.repeats + 1 : 0;
    this.recent.push(key);
    if (this.recent.length > 2) this.recent.shift();
    if (this.repeats === 2) {
      this.reviewed = true;
      return 'recover';
    }
    if (this.repeats >= 4) return 'handoff';
    // Different tools may return different projections of an already answered question.
    // Prompt a review once, but never treat a read count alone as a reason to stop.
    if (!this.reviewed && this.reads >= 3 && fractionUsed >= 0.2 && fractionUsed < 0.45) {
      this.reviewed = true;
      return 'review';
    }
  }
}
