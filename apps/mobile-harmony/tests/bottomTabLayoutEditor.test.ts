import { describe, expect, it } from 'vitest';
import {
  applyBottomTabDrop,
  evaluateBottomTabDrop,
  pinSpaceToLayout,
  resetBottomTabsLayout,
  restoreRelocatedNativeTabInLayout,
  unpinSpaceFromLayout,
} from '../entry/src/main/ets/common/bottomTabLayoutEditor.ets';
import { pinnedSpaceTabId } from '../entry/src/main/ets/common/mobileTabNavigation.ets';
import { resolveMobileTabLayout } from '../entry/src/main/ets/common/spaceScheduleResolver.ets';
import { createEmptySpacesLayout } from '../entry/src/main/ets/common/spacesModels.ets';

describe('HarmonyOS bottom tab layout editor', () => {
  const installed = ['brief', 'bills', 'habits'];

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
  });
});
