import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const haptics = readFileSync(new URL('../entry/src/main/ets/common/haptics.ets', import.meta.url), 'utf8');
const motion = readFileSync(new URL('../entry/src/main/ets/common/motionTokens.ets', import.meta.url), 'utf8');
const chatView = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
const chatComposerShared = readFileSync(new URL('../entry/src/main/ets/view/ChatComposerShared.ets', import.meta.url), 'utf8');
const chatSteps = readFileSync(new URL('../entry/src/main/ets/view/ChatStepsView.ets', import.meta.url), 'utf8');
const floatingTabBar = readFileSync(new URL('../entry/src/main/ets/view/FloatingTabBar.ets', import.meta.url), 'utf8');
const mobileComponents = readFileSync(new URL('../entry/src/main/ets/view/MobileComponents.ets', import.meta.url), 'utf8');
const browserWorkbench = readFileSync(new URL('../entry/src/main/ets/view/BrowserTakeoverWorkbench.ets', import.meta.url), 'utf8');
const browserBanner = readFileSync(new URL('../entry/src/main/ets/view/BrowserTakeoverBanner.ets', import.meta.url), 'utf8');
const baseStrings = JSON.parse(readFileSync(new URL('../entry/src/main/resources/base/element/string.json', import.meta.url), 'utf8')) as {
  string: Array<{ name: string; value: string }>;
};
const zhStrings = JSON.parse(readFileSync(new URL('../entry/src/main/resources/zh_CN/element/string.json', import.meta.url), 'utf8')) as {
  string: Array<{ name: string; value: string }>;
};

describe('mobile P0-P2 motion, haptics, composer, and browser polish contracts', () => {
  it('centralizes haptics safely without empty catch blocks', () => {
    expect(haptics).toContain('export function xopcHaptic(');
    expect(haptics).toContain('vibrator.isSupportEffectSync(effectId)');
    expect(haptics).not.toMatch(/catch\s*\{\s*\}/);
    expect(floatingTabBar).not.toContain('xopcHaptic(');
    expect(chatView).not.toContain("onSend: (): void => { xopcHaptic(");
    expect(chatSteps).not.toContain('xopcHaptic(');
    expect(browserWorkbench).not.toContain('xopcHaptic(');
    expect(browserBanner).not.toContain('xopcHaptic(');
  });

  it('exposes composer spring and pop transition motion primitives', () => {
    expect(motion).toContain('export function xopcComposerSpring()');
    expect(motion).toContain('export function xopcPopTransition(');
  });

  it('provides an inline stop button in the composer without a duplicate live-status stop pill', () => {
    expect(chatView).toContain("buttonId: 'chat-composer-stop'");
    expect(chatView).toContain('XopcChatComposerStopButton({');
    expect(chatComposerShared).toContain('.enabled(!this.stopping)');
    expect(chatSteps).not.toContain("chat-live-stop");
    expect(chatView).toContain('XopcAnimatedChatSkeleton({ topClearance: this.overlayHeaderHeight })');
    expect(mobileComponents).toContain('export struct XopcAnimatedChatSkeleton');
  });

  it('supports expandable live execution details and reduce-motion-safe animations in ChatStepsView and FloatingTabBar', () => {
    expect(chatSteps).toContain(".id('chat-live-details')");
    expect(chatSteps).toContain('this.layout.reduceMotion');
    expect(floatingTabBar).toContain('@Local layout: XopcLayoutState = layoutState;');
    expect(floatingTabBar).toContain('this.handleTabClick(tab)');
  });

  it('localizes browser takeover controls across base and zh_CN string tables', () => {
    const requiredKeys = [
      'browser_takeover_handback',
      'browser_takeover_handing_back',
      'browser_takeover_stop',
      'browser_takeover_view',
      'browser_takeover_continue',
      'browser_takeover_done',
    ];
    const baseSet = new Set(baseStrings.string.map((entry) => entry.name));
    const zhSet = new Set(zhStrings.string.map((entry) => entry.name));
    for (const key of requiredKeys) {
      expect(baseSet.has(key)).toBe(true);
      expect(zhSet.has(key)).toBe(true);
    }
    expect(browserWorkbench).toContain("$r('app.string.browser_takeover_handback')");
    expect(browserWorkbench).toContain("$r('app.string.browser_takeover_handing_back')");
    expect(browserBanner).toContain("$r('app.string.browser_takeover_handback')");
    expect(browserBanner).toContain("$r('app.string.browser_takeover_view')");
  });

  it('implements Wave 2-A search highlight, image lightbox dismiss, markdown syntax/table tools, and voice waveform contracts', async () => {
    const {
      markdownCodeHighlightTokens,
      markdownTableToCsv,
      markdownTableToTsv,
    } = await import('../entry/src/main/ets/common/markdownLayout');
    const searchSheet = readFileSync(new URL('../entry/src/main/ets/view/ChatMessageSearchSheet.ets', import.meta.url), 'utf8');
    const imagePager = readFileSync(new URL('../entry/src/main/ets/view/ChatImagePager.ets', import.meta.url), 'utf8');
    const markdownView = readFileSync(new URL('../entry/src/main/ets/view/MarkdownView.ets', import.meta.url), 'utf8');
    const browserLiveHost = readFileSync(new URL('../entry/src/main/ets/view/BrowserLiveHost.ets', import.meta.url), 'utf8');
    const chatMediaView = readFileSync(new URL('../entry/src/main/ets/view/ChatMediaView.ets', import.meta.url), 'utf8');

    const tokens = markdownCodeHighlightTokens('const count = 42; // hi');
    expect(tokens.some((t) => t.kind === 'keyword' && t.text === 'const')).toBe(true);
    expect(tokens.some((t) => t.kind === 'number' && t.text === '42')).toBe(true);
    expect(tokens.some((t) => t.kind === 'comment' && t.text === '// hi')).toBe(true);

    const rows = [
      { id: 'r0', header: true, cells: [{ id: 'c0', text: 'Name', align: 'left' }, { id: 'c1', text: 'Note', align: 'left' }] },
      { id: 'r1', header: false, cells: [{ id: 'c2', text: 'Alice', align: 'left' }, { id: 'c3', text: 'A, "B"', align: 'left' }] },
    ];
    expect(markdownTableToTsv(rows)).toBe('Name\tNote\nAlice\tA, "B"');
    expect(markdownTableToCsv(rows)).toBe('Name,Note\r\nAlice,"A, ""B"""');

    expect(searchSheet).toContain('chatSearchHighlightSegments(');
    expect(searchSheet).toContain("columnsTemplate('1fr 1fr 1fr')");
    expect(searchSheet).toContain('XopcChatImageThumbnail');
    expect(chatView).toContain('onSelectRow: (row: XopcChatRow): void => { this.jumpToQuotedMessage(row.id); }');
    expect(imagePager).toContain('onActionCancel(');
    expect(imagePager).toContain('export struct XopcChatImageThumbnail');
    expect(markdownView).toContain('markdownCodeHighlightTokens(');
    expect(markdownView).toContain("id('markdown-table-rotate')");
    expect(browserLiveHost).toContain('pulseWatchTakeover()');
    expect(chatMediaView).toContain('this.inlineVoiceBars()');
    expect(chatMediaView).toContain('fontFeature(\'"tnum" 1\')');
  });
});
