import { createHash } from 'node:crypto';

import type { BrowserExtractedText } from '@xopcai/browser-control-contract';

import type { BrowserUseInput } from './schemas.js';
import { BATCH_TEXT_LIMIT } from './page-read-buffer.js';

/** Per delegated run. Count unique returned evidence, never store page contents. */
export class BrowserReadBudget {
  private readonly seen = new Set<string>();
  private chars = 0;

  record(result: { details?: unknown }) {
    const details = result.details as {
      ok?: boolean;
      kind?: string;
      pages?: BrowserExtractedText[];
      receipt?: { extracted?: BrowserExtractedText; domQuery?: { items: unknown[] } };
    } | undefined;
    if (!details?.ok) return;
    const { extracted, domQuery } = details.receipt ?? {};
    if (domQuery?.items?.length) this.add(JSON.stringify(domQuery.items));
    if (extracted) this.add(extracted.text);
    if (details.kind === 'browser_page_reads') {
      for (const page of details.pages ?? []) this.add(page.text);
    }
  }

  private add(body: string) {
    if (!body || this.chars >= BATCH_TEXT_LIMIT) return;
    const key = createHash('sha256').update(body).digest('hex');
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.chars += body.length;
  }

  plan(input: BrowserUseInput, budget: { usage: { totalTokens: number }; limits: { maxTotalTokens: number } }): BrowserUseInput {
    if (input.maxChars !== undefined || input.resume || input.offset || !this.chars
      || (input.action !== 'extract' && input.action !== 'read_pages')) return input;
    // Keep defaults through the first half of the allowance. As handoff approaches,
    // preserve more room for verification when the model already has substantial evidence.
    const used = budget.usage.totalTokens / budget.limits.maxTotalTokens;
    const pressure = Math.min(1, Math.max(0, (used - 0.5) / 0.3));
    const evidence = Math.min(1, this.chars / BATCH_TEXT_LIMIT);
    if (!pressure) return input;
    const pages = input.action === 'read_pages' ? Math.max(1, input.urls?.length ?? 1) : 1;
    const normal = input.action === 'read_pages' ? Math.min(1800, BATCH_TEXT_LIMIT / pages) : 10_000;
    const maxChars = Math.max(500, Math.floor(normal * (1 - 0.75 * pressure * evidence)));
    return { ...input, maxChars };
  }
}
