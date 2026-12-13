import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canStartChatSidebarPan,
  CHAT_MESSAGE_TAP_SLOP_VP,
  CHAT_SIDEBAR_PAN_DISTANCE_VP,
  chatSidebarDragProgress,
  isSidebarGestureSuppressed,
  SEGMENTED_PAGE_RIGHT_PAN_TAG,
  SEGMENTED_PAGER_ID_PREFIX,
  shouldOpenChatSidebar,
  shouldYieldSidebarPanToPager,
  shouldYieldSidebarPanToTag,
} from '../entry/src/main/ets/common/chatSidebarGesture.ets';

describe('chat sidebar swipe', () => {
  it('reserves both system back edges and requires a horizontal rightward movement', () => {
    expect(canStartChatSidebarPan(8, 375, 48, 0)).toBe(false);
    expect(canStartChatSidebarPan(368, 375, 48, 0)).toBe(false);
    expect(canStartChatSidebarPan(110, 375, 12, 70)).toBe(false);
    expect(canStartChatSidebarPan(110, 375, 36, 35)).toBe(false);
    expect(canStartChatSidebarPan(110, 375, -48, 0)).toBe(false);
    expect(canStartChatSidebarPan(110, 375, 48, 20)).toBe(true);
  });

  it('follows the finger within the drawer width', () => {
    expect(chatSidebarDragProgress(75, 300)).toBe(0.25);
    expect(chatSidebarDragProgress(-5, 300)).toBe(0);
    expect(chatSidebarDragProgress(400, 300)).toBe(1);
    expect(chatSidebarDragProgress(30, 0)).toBe(0);
  });

  it('settles open after a deliberate drag or quick flick', () => {
    expect(shouldOpenChatSidebar(100, 0, 300)).toBe(true);
    expect(shouldOpenChatSidebar(25, 600, 300)).toBe(true);
    expect(shouldOpenChatSidebar(18, 600, 300)).toBe(false);
    expect(shouldOpenChatSidebar(65, 200, 300)).toBe(false);
    expect(shouldOpenChatSidebar(0, -800, 300)).toBe(false);
  });

  it('yields sidebar pan to right-swipeable segmented tabs and suppresses clicks during drag settle', () => {
    expect(CHAT_MESSAGE_TAP_SLOP_VP).toBeLessThan(CHAT_SIDEBAR_PAN_DISTANCE_VP);
    expect(shouldYieldSidebarPanToTag(SEGMENTED_PAGE_RIGHT_PAN_TAG)).toBe(true);
    expect(shouldYieldSidebarPanToTag('other-gesture')).toBe(false);
    expect(shouldYieldSidebarPanToPager(`${SEGMENTED_PAGER_ID_PREFIX}tasks`, false)).toBe(true);
    expect(shouldYieldSidebarPanToPager(`${SEGMENTED_PAGER_ID_PREFIX}tasks`, true)).toBe(false);
    expect(shouldYieldSidebarPanToPager('other-list', false)).toBe(false);

    expect(isSidebarGestureSuppressed(true, 0, 1000)).toBe(true);
    expect(isSidebarGestureSuppressed(false, 1180, 1100)).toBe(true);
    expect(isSidebarGestureSuppressed(false, 1180, 1180)).toBe(false);
  });

  it('guards Workbench, Library, Notes, and Sessions rows against parallel sidebar swipe clicks', () => {
    const components = readFileSync(new URL('../entry/src/main/ets/view/MobileComponents.ets', import.meta.url), 'utf8');
    const hubs = readFileSync(new URL('../entry/src/main/ets/view/HomeHubs.ets', import.meta.url), 'utf8');
    const sessions = readFileSync(new URL('../entry/src/main/ets/view/SessionsView.ets', import.meta.url), 'utf8');
    const notes = readFileSync(new URL('../entry/src/main/ets/view/NotesTabView.ets', import.meta.url), 'utf8');
    const library = readFileSync(new URL('../entry/src/main/ets/view/SpaceLibraryView.ets', import.meta.url), 'utf8');
    const segmented = readFileSync(new URL('../entry/src/main/ets/view/SegmentedTabs.ets', import.meta.url), 'utf8');
    const home = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');

    expect(components).toContain('.onClick((): void => { if (this.navigable) this.onOpen(); }, CHAT_MESSAGE_TAP_SLOP_VP)');
    expect(hubs).toContain('.onClick((): void => { if (item.openAction) this.runAction(item.openAction); }, CHAT_MESSAGE_TAP_SLOP_VP)');
    expect(hubs).toContain('}, CHAT_MESSAGE_TAP_SLOP_VP)');
    expect(sessions).toContain('if (this.entry.task) this.onOpenTask(this.entry.task.taskId);\n        }, SEGMENTED_PAGE_TAP_SLOP_VP)');
    expect(sessions).toContain('.onClick((): void => { if (this.entry.session) this.onOpen(this.entry.session); }, SEGMENTED_PAGE_TAP_SLOP_VP)');
    expect(sessions).toContain('onOpen: (): void => { this.chooseGroup(group); }');
    expect(notes).toContain('else this.openNote(item.id);\n              }, SEGMENTED_PAGE_TAP_SLOP_VP)');
    expect(library).toContain('.onClick((): void => { void this.open(item.id, item); }, SEGMENTED_PAGE_TAP_SLOP_VP)');
    expect(segmented).toContain('handler.tag(SEGMENTED_PAGE_RIGHT_PAN_TAG)');
    expect(home).toContain('shouldYieldSidebarPanToTag(recognizer.getTag())');
    expect(home).toContain('shouldYieldSidebarPanToPager(target.getId(), target.isBegin())');
    expect(home).toContain('isRootTabClickSuppressed()');
  });

  it('guards More card destinations and context menus during sidebar drags', () => {
    const home = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');
    const more = home.slice(home.indexOf('  moreCard(card:'), home.indexOf('  pinnedSpaceTabStack()'));
    const guardedTap = /\.onClick\(\(\): void => \{\s+if \(this\.isRootTabClickSuppressed\(\)\) return;[\s\S]*?this\.openSidebarRoute\(\{ page: card\.page, itemId: card\.itemId \}\);\s+\}, CHAT_MESSAGE_TAP_SLOP_VP\)/;

    expect(more).toMatch(guardedTap);
    expect(more).toMatch(/LongPressGesture\([\s\S]*?if \(this\.isRootTabClickSuppressed\(\)\) return;/);
  });
});
