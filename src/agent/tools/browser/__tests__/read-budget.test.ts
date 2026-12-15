import { describe, expect, it } from 'vitest';

import { BrowserReadBudget } from '../tool/read-budget.js';
import type { BrowserUseInput } from '../tool/schemas.js';

function usage(percent: number) {
  return { limits: { maxTotalTokens: 100_000 }, usage: { totalTokens: 1000 * percent } };
}

describe('browser read allowance', () => {
  const batch: BrowserUseInput = { action: 'read_pages', urls: ['/one', '/two'] };
  const extract: BrowserUseInput = { action: 'extract' };

  it('accounts for distinct evidence and remaining budget only within the current run', () => {
    const reads = new BrowserReadBudget();
    const receipt = { extracted: { text: 'x'.repeat(5200) } };
    reads.record({ details: { ok: false, receipt } });
    expect(reads.plan(extract, usage(79))).toBe(extract);
    reads.record({ details: { ok: true, receipt } });
    expect(reads.plan(batch, usage(50))).toBe(batch);
    const partial = reads.plan(batch, usage(70)).maxChars!;
    expect(partial).toBeLessThan(1800);
    reads.record({ details: { ok: true, kind: 'browser_page_reads', pages: [receipt.extracted] } });
    expect(reads.plan(batch, usage(70)).maxChars).toBe(partial);
    reads.record({ details: { ok: true, receipt: { domQuery: { items: [{ label: 'y'.repeat(5200) }] } } } });
    expect(reads.plan(batch, usage(70)).maxChars).toBeLessThan(partial);
    expect(reads.plan(batch, usage(80)).maxChars).toBe(500);
    expect(reads.plan(extract, usage(79)).maxChars).toBeLessThan(3000);
    expect(new BrowserReadBudget().plan(batch, usage(79))).toBe(batch);
  });

  it('preserves explicit lengths, continuations and non-read actions', () => {
    const reads = new BrowserReadBudget();
    reads.record({ details: { ok: true, kind: 'browser_page_reads', pages: [{ text: 'x'.repeat(12000) }] } });
    const inputs: BrowserUseInput[] = [
      { ...batch, maxChars: 8000 }, { action: 'read_pages', resume: true },
      { ...extract, offset: 800 }, { ...extract, maxChars: 16000 },
      { action: 'navigate', url: 'https://example.org' }, { action: 'click', ref: 'e1', revision: 2 },
    ];
    for (const input of inputs) expect(reads.plan(input, usage(79))).toBe(input);
  });
});
