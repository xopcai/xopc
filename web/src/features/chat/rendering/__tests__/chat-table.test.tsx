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
  '| 模块 / 工单 | 脚本 & 校验码 | 样例库 A | 样例库 B |',
  '| :--- | :--- | :--- | :--- |',
  '| `catalog-indexer` / [DEMO-101](https://example.org/issues/101) | `001_create_library_catalog_index.sql` <br> `1a2b3c4d...` | 在示例目录中按书名建立索引，保留原始顺序以便读者切换排序方式。 | 在示例目录中按作者建立索引，遇到同名作者时同时显示出版年份和出版社。 |',
  '| `reading-list` / [DEMO-102](https://example.org/issues/102) | `002_add_reading_list_notes.sql` <br/> `2b3c4d5e...` | 书单允许读者为每本书添加简短笔记，空白笔记在列表中默认折叠。 | 将新笔记放在书单顶部，并在详情页显示完整内容，方便读者回顾。 |',
  '| `shelf-browser` / [DEMO-103](https://example.org/issues/103) | `003_group_books_by_genre.sql` <br /> `3c4d5e6f...` | 按题材对书架分组，尚未分类的书籍统一放在列表末尾，便于稍后整理。 | 读者可以展开任意分组查看书名和作者，并将喜欢的书加入阅读清单。 |',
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
    expect(splitIdentifierWithBreakOpportunities('001_create_library_catalog_index.sql')).toContain('wbr');

    render(COMPARISON_TABLE_MD);
    const filenameCode = Array.from(container.querySelectorAll('td code')).find(
      (el) => el.textContent === '001_create_library_catalog_index.sql',
    );
    expect(filenameCode).toBeDefined();
    expect(filenameCode?.querySelectorAll('wbr').length).toBeGreaterThan(0);
    expect(filenameCode?.textContent).toBe('001_create_library_catalog_index.sql');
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
    expect(copiedMd).toContain('| 模块 / 工单 | 脚本 & 校验码 |');
    expect(copiedMd).toContain('| :--- | :--- | :--- | :--- |');
    expect(copiedMd).toContain('001_create_library_catalog_index.sql<br>1a2b3c4d...');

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
