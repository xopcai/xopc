import { describe, expect, it } from 'vitest';
import {
  applyBottomTabDrop,
  dropRelocatedNativeTabIntoBottomBar,
  dropSpaceIntoBottomBar,
  editModernBottomTabs,
  evaluateBottomTabDrop,
  hasBottomTabCustomization,
  insertRelocatedNativeTabIntoBottomBar,
  insertSpaceIntoBottomBar,
  pinSpaceToLayout,
  removeVisibleTabFromBottomBar,
  reorderVisibleTabInLayout,
  replaceShortcut,
  shortcutReplacementTargets,
  resetBottomTabsLayout,
  restoreRelocatedNativeTabInLayout,
  tabDisplayLabel,
  unpinSpaceFromLayout,
} from '../entry/src/main/ets/common/bottomTabLayoutEditor.ets';
import { pinnedSpaceTabId } from '../entry/src/main/ets/common/mobileTabNavigation.ets';
import { resolveMobileTabLayout } from '../entry/src/main/ets/common/spaceScheduleResolver.ets';
import { createEmptySpacesLayout } from '../entry/src/main/ets/common/spacesModels.ets';

describe('HarmonyOS bottom tab layout editor', () => {
  const installed = ['brief', 'bills', 'habits'];

  it('previews edits to the current four-tab dock without mutating the saved layout', () => {
    const saved = createEmptySpacesLayout();
    const visible = (layout: typeof saved) => resolveMobileTabLayout(layout, installed, [], 0, true).visibleBottomTabs;
    const draft = editModernBottomTabs(saved, visible(saved), 'notes', 3, 'insert')!;

    expect(visible(saved)).toEqual(['conversations', 'ada', 'workbench', 'more']);
    expect(visible(draft)).toEqual(['conversations', 'ada', 'workbench', 'notes', 'more']);
    expect(editModernBottomTabs(draft, visible(draft), 'more', -1, 'remove')).toBeNull();

    const pinned = editModernBottomTabs(draft, visible(draft), pinnedSpaceTabId('brief'), 2, 'replace')!;
    const removed = editModernBottomTabs(pinned, visible(pinned), pinnedSpaceTabId('brief'), -1, 'remove')!;
    expect(visible(pinned)).toEqual(['conversations', 'ada', pinnedSpaceTabId('brief'), 'notes', 'more']);
    expect(visible(removed)).toEqual(['conversations', 'ada', 'notes', 'more']);
    expect(removed.mobilePins).toEqual([]);
  });

  it('keeps the configured pin and schedule slot when an active replacement is being displayed', () => {
    const layout = createEmptySpacesLayout();
    layout.mobilePins = [{ slot: 1, extensionId: 'brief', mode: 'scheduled' }];
    layout.dynamicSlotIndex = 1;
    const visible = ['conversations', 'ada', pinnedSpaceTabId('bills'), 'more'];
    const edited = editModernBottomTabs(layout, visible, 'notes', 3, 'insert', { bills: 'brief' })!;
    expect(edited.mobilePins).toEqual(layout.mobilePins);
    expect(edited.dynamicSlotIndex).toBe(1);
    expect(edited.mobileTabOrder).toEqual(['conversations', pinnedSpaceTabId('brief'), 'notes', 'more']);
  });

  it('defaults the phone shell to four tabs and honors smaller saved layouts', () => {
    const defaults = createEmptySpacesLayout();
    expect(resolveMobileTabLayout(defaults, [], [], 0, true).visibleBottomTabs)
      .toEqual(['conversations', 'ada', 'workbench', 'more']);
    expect(resolveMobileTabLayout({ ...defaults, replacedMobileTabs: ['notes', 'library'] }, [], [], 0, true)
      .visibleBottomTabs).toEqual(['ada', 'conversations', 'workbench']);
    expect(resolveMobileTabLayout({ ...defaults, replacedMobileTabs: ['notes', 'library', 'workbench'] }, [], [], 0, true)
      .visibleBottomTabs).toEqual(['ada', 'conversations']);
  });

  it('replaces the More shortcut in place and can put Progress back', () => {
    const layout = createEmptySpacesLayout();
    const visible = resolveMobileTabLayout(layout, [], [], 0, true).visibleBottomTabs;
    expect(shortcutReplacementTargets(visible, 'notes')).toEqual(['workbench']);
    expect(replaceShortcut(layout, visible, 'notes', 'conversations')).toBeNull();
    const updated = replaceShortcut(layout, visible, 'notes', 'workbench')!;
    expect(updated.mobileTabOrder).toEqual(['conversations', 'notes', 'more']);
    const pinned = resolveMobileTabLayout(updated, [], [], 0, true).visibleBottomTabs;
    expect(pinned).toEqual(['conversations', 'ada', 'notes', 'more']);
    expect(shortcutReplacementTargets(pinned, 'notes')).toEqual([]);
    expect(resolveMobileTabLayout(replaceShortcut(updated, pinned, 'workbench', 'notes')!, [], [], 0, true)
      .visibleBottomTabs).toEqual(visible);
  });

  it('pins replacing a specific native tab and relocates only that tab', () => {
    const updated = pinSpaceToLayout(createEmptySpacesLayout(), 'brief', undefined, 'workbench');
    expect(updated.mobilePins.map((p) => p.extensionId)).toEqual(['brief']);
    expect(updated.replacedMobileTabs).toEqual(['workbench']);

    const resolved = resolveMobileTabLayout(updated, installed);
    expect(resolved.visibleBottomTabs).toEqual([
      'ada',
      'conversations',
      'notes',
      'library',
      pinnedSpaceTabId('brief'),
    ]);
    expect(resolved.relocatedCoreTabs).toEqual(['workbench']);
  });

  it('evaluates drops on Ada, full native slots, pinned replacement, and pinned swap', () => {
    const onePin = pinSpaceToLayout(createEmptySpacesLayout(), 'brief', undefined, 'library');
    const twoPins = pinSpaceToLayout(onePin, 'bills', undefined, 'notes');

    expect(evaluateBottomTabDrop(twoPins, 'habits', 'ada', installed).kind).toBe('locked-ada');
    expect(evaluateBottomTabDrop(twoPins, 'habits', 'workbench', installed).kind).toBe('slots-full');
    expect(evaluateBottomTabDrop(twoPins, 'habits', pinnedSpaceTabId('brief'), installed)).toEqual({
      kind: 'replace-pinned',
      slot: 0,
      existingExtensionId: 'brief',
    });
    expect(evaluateBottomTabDrop(twoPins, 'brief', pinnedSpaceTabId('bills'), installed).kind).toBe('swap-pinned');

    const replaced = applyBottomTabDrop(twoPins, 'habits', pinnedSpaceTabId('brief'), installed);
    expect(replaced?.mobilePins.map((p) => p.extensionId)).toEqual(['habits', 'bills']);
    expect(replaced?.replacedMobileTabs).toEqual(['library', 'notes']);

    const swapped = applyBottomTabDrop(twoPins, 'brief', pinnedSpaceTabId('bills'), installed);
    expect(swapped?.mobilePins.map((p) => p.extensionId)).toEqual(['bills', 'brief']);
  });

  it('restores relocated native tab by swapping or unpinning cleanly', () => {
    const onePin = pinSpaceToLayout(createEmptySpacesLayout(), 'brief', undefined, 'library');
    const twoPins = pinSpaceToLayout(onePin, 'bills', undefined, 'notes');

    const swappedNative = restoreRelocatedNativeTabInLayout(twoPins, 'library', 'workbench');
    expect(swappedNative.mobilePins.map((p) => p.extensionId)).toEqual(['brief', 'bills']);
    expect(swappedNative.replacedMobileTabs).toEqual(['workbench', 'notes']);

    const restored = restoreRelocatedNativeTabInLayout(twoPins, 'library');
    expect(restored.mobilePins.map((p) => p.extensionId)).toEqual(['brief']);
    expect(restored.replacedMobileTabs).toEqual(['notes']);
  });

  it('unpins and resets to default layout', () => {
    const onePin = pinSpaceToLayout(createEmptySpacesLayout(), 'brief', undefined, 'library');
    const twoPins = pinSpaceToLayout(onePin, 'bills', undefined, 'notes');

    const afterUnpin = unpinSpaceFromLayout(twoPins, 'brief');
    expect(afterUnpin.mobilePins.map((p) => p.extensionId)).toEqual(['bills']);
    expect(afterUnpin.mobilePins.map((p) => p.slot)).toEqual([0]);
    expect(afterUnpin.replacedMobileTabs).toEqual(['library']);

    const reset = resetBottomTabsLayout(twoPins);
    expect(reset.mobilePins).toEqual([]);
    expect(reset.replacedMobileTabs).toEqual([]);
    expect(reset.mobileTabOrder).toEqual([]);
  });

  it('reorders native and pinned tabs while keeping Ada locked in slot 0', () => {
    const empty = createEmptySpacesLayout();
    expect(hasBottomTabCustomization(empty)).toBe(false);

    const movedNotesFirst = reorderVisibleTabInLayout(empty, 'notes', 1, installed);
    expect(hasBottomTabCustomization(movedNotesFirst)).toBe(true);
    expect(resolveMobileTabLayout(movedNotesFirst, installed).visibleBottomTabs).toEqual([
      'ada',
      'notes',
      'conversations',
      'workbench',
      'library',
    ]);

    // Attempting to move Ada or drop onto index 0 is a no-op
    expect(reorderVisibleTabInLayout(movedNotesFirst, 'ada', 2, installed)).toEqual(movedNotesFirst);
    expect(reorderVisibleTabInLayout(movedNotesFirst, 'library', 0, installed)).toEqual(movedNotesFirst);

    // Dragging back to default order collapses mobileTabOrder cleanly
    const restoredOrder = reorderVisibleTabInLayout(movedNotesFirst, 'notes', 3, installed);
    expect(restoredOrder.mobileTabOrder).toEqual([]);
    expect(hasBottomTabCustomization(restoredOrder)).toBe(false);
  });

  it('supports 2-5 variable tabs: drag-out shrinks, drag-in adds when <5, replaces when full at 5', () => {
    // 5 -> 4 -> 3 -> 2 by dragging native tabs out (no forced replacement)
    const fourTabs = removeVisibleTabFromBottomBar(createEmptySpacesLayout(), 'library', installed);
    expect(fourTabs).not.toBeNull();
    expect(resolveMobileTabLayout(fourTabs!, installed).visibleBottomTabs).toEqual([
      'ada',
      'conversations',
      'workbench',
      'notes',
    ]);
    expect(resolveMobileTabLayout(fourTabs!, installed).relocatedCoreTabs).toEqual(['library']);

    const threeTabs = removeVisibleTabFromBottomBar(fourTabs!, 'notes', installed);
    const twoTabs = removeVisibleTabFromBottomBar(threeTabs!, 'workbench', installed);
    expect(resolveMobileTabLayout(twoTabs!, installed).visibleBottomTabs).toEqual(['ada', 'conversations']);
    // Cannot shrink below 2 tabs
    expect(removeVisibleTabFromBottomBar(twoTabs!, 'conversations', installed)).toBeNull();

    // Drag-in when <5 ADDS a new slot at exact insertion index (2 -> 3 -> 4 -> 5)
    const addedSpace = insertSpaceIntoBottomBar(twoTabs!, 'brief', 1, installed);
    expect(addedSpace).not.toBeNull();
    expect(resolveMobileTabLayout(addedSpace!, installed).visibleBottomTabs).toEqual([
      'ada',
      pinnedSpaceTabId('brief'),
      'conversations',
    ]);

    const addedNative = insertRelocatedNativeTabIntoBottomBar(addedSpace!, 'workbench', 3, installed);
    expect(addedNative).not.toBeNull();
    expect(resolveMobileTabLayout(addedNative!, installed).visibleBottomTabs).toEqual([
      'ada',
      pinnedSpaceTabId('brief'),
      'conversations',
      'workbench',
    ]);

    // Dragging a second app onto a slot when at 4/5 also ADDS instead of replacing (4 -> 5)
    const fiveTabs = dropSpaceIntoBottomBar(addedNative!, 'bills', 'conversations', installed);
    expect(fiveTabs).not.toBeNull();
    expect(resolveMobileTabLayout(fiveTabs!, installed).visibleBottomTabs).toEqual([
      'ada',
      pinnedSpaceTabId('brief'),
      pinnedSpaceTabId('bills'),
      'conversations',
      'workbench',
    ]);
    expect(fiveTabs!.mobilePins.map((p) => p.extensionId)).toEqual(['brief', 'bills']);

    // Now FULL at 5/5: dragging relocated native tab onto pinned 'brief' REPLACES it in place
    const replacedAtFull = dropRelocatedNativeTabIntoBottomBar(
      fiveTabs!,
      'notes',
      pinnedSpaceTabId('brief'),
      installed,
    );
    expect(replacedAtFull).not.toBeNull();
    expect(resolveMobileTabLayout(replacedAtFull!, installed).visibleBottomTabs).toEqual([
      'ada',
      'notes',
      pinnedSpaceTabId('bills'),
      'conversations',
      'workbench',
    ]);

    // Dragging pinned 'bills' out shrinks 5 -> 4 (does not force-restore 'library')
    const shrunkAfterUnpin = removeVisibleTabFromBottomBar(
      replacedAtFull!,
      pinnedSpaceTabId('bills'),
      installed,
    );
    expect(shrunkAfterUnpin).not.toBeNull();
    expect(resolveMobileTabLayout(shrunkAfterUnpin!, installed).visibleBottomTabs).toEqual([
      'ada',
      'notes',
      'conversations',
      'workbench',
    ]);
    expect(shrunkAfterUnpin!.mobilePins).toEqual([]);
    expect(resolveMobileTabLayout(shrunkAfterUnpin!, installed).relocatedCoreTabs).toEqual(['library']);
  });

  it('normalizes whitespace and fallbacks for bottom tab display labels', () => {
    expect(tabDisplayLabel('  晨间\n  简报  ', 'brief')).toBe('晨间 简报');
    expect(tabDisplayLabel('   ', '  my-app  ')).toBe('my-app');
    expect(tabDisplayLabel(undefined, '   ')).toBe('App');
  });
});
