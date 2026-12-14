// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { copyTextToClipboard } from '@/lib/copy-to-clipboard';

import { ChatMarkdownRenderer } from '../markdown/chat-markdown-renderer';
import { splitIdentifierWithBreakOpportunities } from '../markdown/chat-table-utils';

vi.mock('@/lib/copy-to-clipboard', () => ({
  copyTextToClipboard: vi.fn(async () => true),
}));

const COMPARISON_TABLE_MD = [
  '| 服务 / Linear | 目标编号 & SQL SHA | US `prod` (`us-west-2`) | CN `prod-cn` (`cn-north-1`) |',
  '| :--- | :--- | :--- | :--- |',
  '| `agent-orchestrator` / [TOD-6310](https://linear.app/issue/TOD-6310) | `00036_runtime_domain_browser_mode.sql` <br> `0acf4ab2...` | `today-cloud-prod-agent-runtime-pg` / `today_agent_orchestrator`；24 条活跃 ledger（1-14，23-25，29-35），Goose `max=35`，`browser_mode` 不存在，`runtime_domains` ~316k 行 | `today-cloud-cn-nx-prod-agent-runtime-pg` / `today_agent_orchestrator`；24 条活跃 ledger（1-14，23-25，29-35），Goose `max=35`，`browser_mode` 不存在，`runtime_domains` ~2.58M 行 |',
  '| `agent-service` / [TOD-6311](https://linear.app/issue/TOD-6311) | `0150_browser_tool_waits.sql` <br/> `8068ca06...` | `today-cloud-prod-app-pg` / `today_app`；evaluator `allow-standard`，`browser_tool_waits` 不存在；建表后将核验/对齐 `appsvc` 权限 | `today-cloud-cn-nx-prod-app-pg` / `today_app`；evaluator `allow-standard`，`browser_tool_waits` 不存在；建表后将核验/对齐 `appsvc` + `today_app_admin` 权限 |',
  '| `backend-service` / [TOD-6312](https://linear.app/issue/TOD-6312) | `0186_vault_form_direct_browser.sql` <br /> `50799b58...` | `today-cloud-prod-backend-pg` / `today_backend`；evaluator `allow-standard` (`frontier=185`)，`direct_browser` 不存在 | `today-cloud-cn-nx-prod-backend-pg` / `today_backend`；evaluator `allow-standard` (`frontier=185`)，`direct_browser` 不存在 |',
].join('\n');

describe('Chat Markdown tables (P0-P2)', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    vi.mocked(copyTextToClipboard).mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const render = (content: string) =>
    act(() => {
      root.render(
        <StrictMode>
          <MemoryRouter>
            <ChatMarkdownRenderer content={content} />
          </MemoryRouter>
        </StrictMode>,
      );
    });

  it('renders safe <br> tags inside table cells as real line breaks while keeping unsafe HTML literal', () => {
    render(COMPARISON_TABLE_MD + '\n\n| Col | Safety |\n| --- | --- |\n| A | <img src=x onerror=alert(1)> |');
    const firstTable = container.querySelectorAll('table')[0];
    expect(firstTable.querySelectorAll('br')).toHaveLength(3);
    expect(firstTable.textContent).not.toContain('<br>');
    expect(firstTable.textContent).not.toContain('<br/>');

    const secondTable = container.querySelectorAll('table')[1];
    expect(secondTable.querySelector('img')).toBeNull();
    expect(secondTable.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('inserts <wbr> break opportunities into long technical identifiers in table cells without altering textContent', () => {
    expect(splitIdentifierWithBreakOpportunities('short_id')).toEqual(['short_id']);
    expect(splitIdentifierWithBreakOpportunities('00036_runtime_domain_browser_mode.sql')).toContain('wbr');

    render(COMPARISON_TABLE_MD);
    const filenameCode = Array.from(container.querySelectorAll('td code')).find(
      (el) => el.textContent === '00036_runtime_domain_browser_mode.sql',
    );
    expect(filenameCode).toBeDefined();
    expect(filenameCode?.querySelectorAll('wbr').length).toBeGreaterThan(0);
    expect(filenameCode?.textContent).toBe('00036_runtime_domain_browser_mode.sql');
  });

  it('classifies columns into adaptive sizing tiers and marks compact, identifier, and prose columns', () => {
    render(COMPARISON_TABLE_MD);
    const headers = Array.from(container.querySelectorAll('thead th')).map((th) => th.getAttribute('data-col-kind'));
    expect(headers).toEqual(['identifier', 'identifier', 'prose', 'prose']);
    expect(container.querySelector('table')?.getAttribute('data-table-cols')).toBe('4');

    render([
      '| Metric | Value | Notes |',
      '| --- | ---: | --- |',
      '| Latency | 42 ms | P95 latency measured across all edge regions over 24 hours with steady traffic |',
      '| Error rate | 0.12% | Errors remained below the SLO threshold throughout the deployment window |',
    ].join('\n'));
    const metricHeaders = Array.from(container.querySelectorAll('thead th')).map((th) => th.getAttribute('data-col-kind'));
    expect(metricHeaders).toEqual(['compact', 'compact', 'prose']);
  });

  it('tracks horizontal scroll overflow and enables sticky first column + edge indicators', () => {
    render(COMPARISON_TABLE_MD);
    const block = container.querySelector<HTMLElement>('.markdown-table-block')!;
    const scroll = container.querySelector<HTMLElement>('.markdown-table-scroll')!;

    Object.defineProperty(scroll, 'clientWidth', { configurable: true, value: 640 });
    Object.defineProperty(scroll, 'scrollWidth', { configurable: true, value: 980 });
    Object.defineProperty(scroll, 'scrollLeft', { configurable: true, writable: true, value: 0 });

    act(() => {
      scroll.dispatchEvent(new Event('scroll'));
    });

    expect(block.getAttribute('data-scroll-overflow')).toBe('true');
    expect(block.getAttribute('data-sticky-first-col')).toBe('true');
    expect(block.getAttribute('data-scroll-right')).toBe('true');
    expect(block.getAttribute('data-scroll-left')).toBeNull();

    act(() => {
      scroll.scrollLeft = 120;
      scroll.dispatchEvent(new Event('scroll'));
    });

    expect(block.getAttribute('data-scroll-left')).toBe('true');
    expect(block.getAttribute('data-scroll-right')).toBe('true');

    act(() => {
      scroll.scrollLeft = 340;
      scroll.dispatchEvent(new Event('scroll'));
    });

    expect(block.getAttribute('data-scroll-left')).toBe('true');
    expect(block.getAttribute('data-scroll-right')).toBeNull();
  });

  it('copies Markdown from the inline toolbar and supports wide preview dialog with Markdown + TSV copy', async () => {
    render(COMPARISON_TABLE_MD);

    const inlineCopyBtn = container.querySelector<HTMLButtonElement>('[data-table-action="copy-markdown"]')!;
    await act(async () => {
      inlineCopyBtn.click();
    });

    expect(copyTextToClipboard).toHaveBeenCalledTimes(1);
    const copiedMd = vi.mocked(copyTextToClipboard).mock.calls[0][0];
    expect(copiedMd).toContain('| 服务 / Linear | 目标编号 & SQL SHA |');
    expect(copiedMd).toContain('| :--- | :--- | :--- | :--- |');
    expect(copiedMd).toContain('00036_runtime_domain_browser_mode.sql<br>0acf4ab2...');

    const previewBtn = container.querySelector<HTMLButtonElement>('[data-table-action="preview"]')!;
    await act(async () => {
      previewBtn.click();
    });

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('4');
    expect(dialog?.textContent).toContain('3');
    expect(dialog?.querySelector('table')?.getAttribute('data-table-cols')).toBe('4');

    const copyTsvBtn = dialog?.querySelector<HTMLButtonElement>('[data-table-preview-action="copy-tsv"]');
    expect(copyTsvBtn).not.toBeNull();
    await act(async () => {
      copyTsvBtn?.click();
    });

    expect(copyTextToClipboard).toHaveBeenCalledTimes(2);
    const copiedTsv = vi.mocked(copyTextToClipboard).mock.calls[1][0];
    expect(copiedTsv.split('\n')).toHaveLength(4);
    expect(copiedTsv.split('\n')[0].split('\t')).toHaveLength(4);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
