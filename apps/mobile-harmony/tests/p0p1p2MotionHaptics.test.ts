import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const haptics = readFileSync(new URL('../entry/src/main/ets/common/haptics.ets', import.meta.url), 'utf8');
const motion = readFileSync(new URL('../entry/src/main/ets/common/motionTokens.ets', import.meta.url), 'utf8');
const chatView = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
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
  });

  it('exposes composer spring and pop transition motion primitives', () => {
    expect(motion).toContain('export function xopcComposerSpring()');
    expect(motion).toContain('export function xopcPopTransition(');
  });

  it('provides an inline stop button in the composer while keeping voice input accessible', () => {
    expect(chatView).toContain(".id('chat-composer-stop')");
    expect(chatView).toContain('.enabled(!this.chat.stopping)');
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
});
