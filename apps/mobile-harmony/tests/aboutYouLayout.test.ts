import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractMemoryReceiptsFromToolCalls } from '../entry/src/main/ets/common/chatRichContent';
import { historyRows } from '../entry/src/main/ets/common/chatProtocol';

const aboutYou = readFileSync(new URL('../entry/src/main/ets/view/AboutYouView.ets', import.meta.url), 'utf8');
const vm = readFileSync(new URL('../entry/src/main/ets/viewmodel/userUnderstandingViewModel.ets', import.meta.url), 'utf8');
const chatView = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
const baseStrings = JSON.parse(readFileSync(new URL('../entry/src/main/resources/base/element/string.json', import.meta.url), 'utf8')) as {
  string: Array<{ name: string; value: string }>;
};
const zhStrings = JSON.parse(readFileSync(new URL('../entry/src/main/resources/zh_CN/element/string.json', import.meta.url), 'utf8')) as {
  string: Array<{ name: string; value: string }>;
};

describe('about you memory 2.0 layout', () => {
  it('uses a 3-tab pager with floating header, bottom search bar, overflow menu, and floating undo bar', () => {
    const buildStart = aboutYou.indexOf('  build()');
    const build = aboutYou.slice(buildStart);
    const pager = build.indexOf('Swiper(this.pager)');

    expect(aboutYou).toContain("titleMenuId: 'about-you-menu'");
    expect(aboutYou).not.toContain("searchId: 'about-you-search-open'");
    expect(aboutYou).toContain("openId: 'about-you-search-open'");
    expect(aboutYou).toContain("inputId: 'about-you-search'");
    expect(aboutYou).toContain("clearId: 'about-you-search-clear'");
    expect(aboutYou).toContain("closeId: 'about-you-search-close'");
    expect(aboutYou).toContain('xopcMoreIcon()');
    expect(aboutYou).toContain('XopcUndoBar(');
    expect(aboutYou).toContain('XopcPageBottomSearchBar(');
    expect(build).toContain('Stack({ alignContent: Alignment.Top })');
    expect(build.indexOf('this.mainHeader()')).toBeGreaterThan(-1);
    expect(pager).toBeGreaterThan(-1);
    expect(build.indexOf('this.mainHeader()')).toBeGreaterThan(pager);
    expect(build).toContain('this.sectionPage(section)');
  });

  it('includes AI portrait quick-correction, notebooks drill-down, diff timeline, interactive settings, and i18n keys', () => {
    expect(aboutYou).toContain("$r('app.string.memory_portrait_title')");
    expect(aboutYou).toContain("$r('app.string.memory_notebooks_title')");
    expect(aboutYou).toContain("$r('app.string.memory_consolidate_now')");
    expect(aboutYou).toContain('Toggle({ type: ToggleType.Switch');
    expect(aboutYou).toContain('XopcSheetHeader(');
    expect(aboutYou).toContain('XopcListSkeleton(');
    expect(aboutYou).toContain('XopcBrandLoading(');

    const enNames = new Set(baseStrings.string.map((entry) => entry.name));
    const zhNames = new Set(zhStrings.string.map((entry) => entry.name));
    const requiredKeys = [
      'memory_portrait_title',
      'memory_notebooks_title',
      'memory_consolidate_now',
      'chat_memory_references',
      'chat_memory_refs_title',
      'chat_memory_receipt_saved',
    ];
    for (const key of requiredKeys) {
      expect(enNames.has(key)).toBe(true);
      expect(zhNames.has(key)).toBe(true);
    }
  });

  it('calls Memory 2.0 endpoints without legacy assertion/work-memory endpoints', () => {
    expect(vm).toContain('/api/memory/tree');
    expect(vm).toContain('/api/memory/docs/');
    expect(vm).toContain('/api/memory/quick-correct');
    expect(vm).toContain("'instruction'");
    expect(vm).toContain('/api/memory/search');
    expect(vm).toContain('/api/memory/revisions');
    expect(vm).toContain('/api/memory/consolidate');
    expect(vm).toContain('/api/memory/settings');
    expect(vm).not.toContain('/api/user-model/settings');
    expect(vm).not.toContain('/api/user-model?view=about');
    expect(vm).not.toContain('/api/user-model/mobile-summary');
    expect(vm).not.toContain('/api/user-model/assertions');
    expect(vm).not.toContain('/api/knowledge-memory');

    expect(aboutYou).toContain("action: 'replace'");
    expect(aboutYou).toContain("action: 'remove'");
    expect(aboutYou).toContain("action: 'toggle_check'");
    expect(aboutYou).not.toContain("action: 'update'");
    expect(aboutYou).not.toContain("action: 'delete'");
    expect(aboutYou).not.toContain("action: 'toggle'");
  });

  it('supports chat memory references sheet and memory_write receipt extraction', () => {
    expect(chatView).toContain("id: 'memory-refs'");
    expect(chatView).toContain('/api/turns/');
    expect(chatView).toContain('/execution-context');
    expect(chatView).toContain('/api/memory/feedback');
    expect(chatView).toContain('this.memoryReceiptPills(item.item)');

    const receipts = extractMemoryReceiptsFromToolCalls([
      {
        id: 'tc-1',
        name: 'memory_write',
        result: JSON.stringify({
          receipt: {
            status: 'saved',
            revisionId: 'rev-1',
            docId: 'profile',
            docTitle: '关于你',
            summary: '记住了你的偏好',
            newContent: '回答先给结论',
          },
        }),
      },
    ]);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      revisionId: 'rev-1',
      docId: 'profile',
      summary: '记住了你的偏好',
      newContent: '回答先给结论',
    });

    const rows = historyRows({
      session: {
        key: 's1',
        messages: [
          {
            id: 'm1',
            role: 'assistant',
            turnId: 't1',
            content: [
              { type: 'toolCall', id: 'call-1', name: 'memory_write', args: { content: '偏好结论先行' } },
              { type: 'text', text: '好的，我记住了。' },
            ],
          },
          {
            id: 'm2',
            role: 'toolResult',
            toolCallId: 'call-1',
            content: JSON.stringify({
              status: 'saved',
              revisionId: 'rev-2',
              docId: 'profile',
              docTitle: '关于你',
              summary: '已更新核心画像',
            }),
          },
        ],
      },
      pagination: { hasMore: false },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].memoryReceipts).toHaveLength(1);
    expect(rows[0].memoryReceipts?.[0]?.revisionId).toBe('rev-2');
  });
});
