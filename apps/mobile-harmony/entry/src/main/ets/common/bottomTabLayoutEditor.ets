import { isPinnedSpaceTab, pinnedSpaceIdFromTab, XopcMobileTab } from './mobileTabNavigation';
import { resolveMobileTabLayout } from './spaceScheduleResolver';
import {
  XopcReplaceableMobileTab,
  XopcSpaceMobilePinEntry,
  XopcSpacesLayout,
  XopcSpaceSummary,
} from './spacesModels';

export const MAX_MOBILE_PINNED_SPACES: number = 2;

export const DEFAULT_MOBILE_REPLACEMENT_ORDER: XopcReplaceableMobileTab[] = [
  'library',
  'notes',
  'workbench',
  'conversations',
];

export type XopcBottomTabDropKind =
  | 'locked-ada'
  | 'same-slot'
  | 'pin-replacing-native'
  | 'replace-pinned'
  | 'swap-pinned'
  | 'slots-full'
  | 'unpin';

export interface XopcBottomTabDropOutcome {
  kind: XopcBottomTabDropKind;
  nativeTab?: XopcReplaceableMobileTab;
  slot?: number;
  existingExtensionId?: string;
}

export interface XopcBottomTabEditorRequest {
  token: number;
  initialSelectedTab?: XopcMobileTab;
  pendingExtensionId?: string;
}

const SPACE_BADGE_TONES: string[] = ['blue', 'mint', 'purple', 'coral', 'amber'];

export function toneForSpaceSeed(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 10000;
  }
  return SPACE_BADGE_TONES[Math.abs(hash) % SPACE_BADGE_TONES.length];
}

export function replaceableTabFromMobileTab(tab: XopcMobileTab): XopcReplaceableMobileTab | undefined {
  if (tab === 'conversations' || tab === 'workbench' || tab === 'notes' || tab === 'library') {
    return tab;
  }
  return undefined;
}

export function installedSpaceExtensionIds(spaces: XopcSpaceSummary[]): string[] {
  const ids: string[] = [];
  for (const space of spaces) {
    if (space.status === 'installed' && space.extensionId.length > 0 && !ids.includes(space.extensionId)) {
      ids.push(space.extensionId);
    }
  }
  return ids;
}

export function normalizedReplacedMobileTabs(
  existing: XopcReplaceableMobileTab[],
  requiredCount: number,
): XopcReplaceableMobileTab[] {
  const clamped = Math.max(0, Math.min(MAX_MOBILE_PINNED_SPACES, requiredCount));
  const result: XopcReplaceableMobileTab[] = [];
  for (const tab of existing) {
    if (result.length >= clamped) break;
    if (!result.includes(tab)) result.push(tab);
  }
  for (const tab of DEFAULT_MOBILE_REPLACEMENT_ORDER) {
    if (result.length >= clamped) break;
    if (!result.includes(tab)) result.push(tab);
  }
  return result;
}

function cloneLayoutWith(
  layout: XopcSpacesLayout,
  mobilePins: XopcSpaceMobilePinEntry[],
  replacedMobileTabs: XopcReplaceableMobileTab[],
): XopcSpacesLayout {
  return {
    desktopPins: layout.desktopPins.slice(),
    mobilePins,
    replacedMobileTabs,
    dynamicSlotIndex: layout.dynamicSlotIndex,
    schedules: layout.schedules,
    updatedAtMs: layout.updatedAtMs,
  };
}

export function pinSpaceToLayout(
  layout: XopcSpacesLayout,
  extensionId: string,
  targetSlot?: number,
  displacedNativeTab?: XopcReplaceableMobileTab,
): XopcSpacesLayout {
  const sortedPins = layout.mobilePins.slice().sort(
    (a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot,
  );
  const existingIndex = sortedPins.findIndex(
    (entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId === extensionId,
  );
  if (existingIndex >= 0) {
    if (targetSlot !== undefined && sortedPins.length === 2 && sortedPins[existingIndex].slot !== targetSlot) {
      return swapPinnedSpacesInLayout(layout);
    }
    return layout;
  }

  if (sortedPins.length < MAX_MOBILE_PINNED_SPACES) {
    const slot = targetSlot !== undefined
      ? targetSlot
      : (sortedPins.some((entry: XopcSpaceMobilePinEntry): boolean => entry.slot === 0) ? 1 : 0);
    const filtered = sortedPins.filter((entry: XopcSpaceMobilePinEntry): boolean => entry.slot !== slot);
    filtered.push({ slot, extensionId, mode: 'fixed' });
    filtered.sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot);
    const reindexed: XopcSpaceMobilePinEntry[] = filtered.map(
      (entry: XopcSpaceMobilePinEntry, idx: number): XopcSpaceMobilePinEntry => ({
        slot: idx,
        extensionId: entry.extensionId,
        mode: entry.mode,
      }),
    );
    const nextReplaced: XopcReplaceableMobileTab[] = layout.replacedMobileTabs.filter(
      (tab: XopcReplaceableMobileTab): boolean => tab !== displacedNativeTab,
    );
    if (displacedNativeTab !== undefined) {
      nextReplaced.push(displacedNativeTab);
    }
    return cloneLayoutWith(layout, reindexed, normalizedReplacedMobileTabs(nextReplaced, reindexed.length));
  }

  const replaceSlot = targetSlot === 0 || targetSlot === 1 ? targetSlot : 1;
  const filtered = sortedPins.filter((entry: XopcSpaceMobilePinEntry): boolean => entry.slot !== replaceSlot);
  filtered.push({ slot: replaceSlot, extensionId, mode: 'fixed' });
  filtered.sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot);
  const reindexed: XopcSpaceMobilePinEntry[] = filtered.map(
    (entry: XopcSpaceMobilePinEntry, idx: number): XopcSpaceMobilePinEntry => ({
      slot: idx,
      extensionId: entry.extensionId,
      mode: entry.mode,
    }),
  );
  return cloneLayoutWith(layout, reindexed, normalizedReplacedMobileTabs(layout.replacedMobileTabs, reindexed.length));
}

export function unpinSpaceFromLayout(layout: XopcSpacesLayout, extensionId: string): XopcSpacesLayout {
  const remaining: XopcSpaceMobilePinEntry[] = layout.mobilePins
    .slice()
    .sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot)
    .filter((entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId !== extensionId)
    .map((entry: XopcSpaceMobilePinEntry, idx: number): XopcSpaceMobilePinEntry => ({
      slot: idx,
      extensionId: entry.extensionId,
      mode: entry.mode,
    }));
  return cloneLayoutWith(layout, remaining, normalizedReplacedMobileTabs(layout.replacedMobileTabs, remaining.length));
}

export function swapPinnedSpacesInLayout(layout: XopcSpacesLayout): XopcSpacesLayout {
  const sortedPins = layout.mobilePins.slice().sort(
    (a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot,
  );
  if (sortedPins.length !== 2) return layout;
  const swapped: XopcSpaceMobilePinEntry[] = [
    { slot: 0, extensionId: sortedPins[1].extensionId, mode: sortedPins[1].mode },
    { slot: 1, extensionId: sortedPins[0].extensionId, mode: sortedPins[0].mode },
  ];
  return cloneLayoutWith(layout, swapped, layout.replacedMobileTabs.slice());
}

export function restoreRelocatedNativeTabInLayout(
  layout: XopcSpacesLayout,
  nativeTab: XopcReplaceableMobileTab,
  replaceVisibleNativeTab?: XopcReplaceableMobileTab,
): XopcSpacesLayout {
  const resolvedReplaced = normalizedReplacedMobileTabs(layout.replacedMobileTabs, layout.mobilePins.length);
  const relocatedIdx = resolvedReplaced.indexOf(nativeTab);
  if (relocatedIdx < 0) return layout;

  if (
    replaceVisibleNativeTab !== undefined &&
    replaceVisibleNativeTab !== nativeTab &&
    !resolvedReplaced.includes(replaceVisibleNativeTab)
  ) {
    const updatedReplaced = resolvedReplaced.slice();
    updatedReplaced[relocatedIdx] = replaceVisibleNativeTab;
    return cloneLayoutWith(layout, layout.mobilePins.slice(), updatedReplaced);
  }

  const sortedPins = layout.mobilePins.slice().sort(
    (a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot,
  );
  if (sortedPins.length === 0) return layout;
  const trimmedPins: XopcSpaceMobilePinEntry[] = sortedPins.slice(0, sortedPins.length - 1).map(
    (entry: XopcSpaceMobilePinEntry, idx: number): XopcSpaceMobilePinEntry => ({
      slot: idx,
      extensionId: entry.extensionId,
      mode: entry.mode,
    }),
  );
  const remainingReplaced = resolvedReplaced.filter(
    (tab: XopcReplaceableMobileTab): boolean => tab !== nativeTab,
  );
  return cloneLayoutWith(layout, trimmedPins, normalizedReplacedMobileTabs(remainingReplaced, trimmedPins.length));
}

export function resetBottomTabsLayout(layout: XopcSpacesLayout): XopcSpacesLayout {
  return cloneLayoutWith(layout, [], []);
}

export function evaluateBottomTabDrop(
  layout: XopcSpacesLayout,
  draggedExtensionId: string,
  hoveredTab: XopcMobileTab,
  installedExtensionIds: string[],
): XopcBottomTabDropOutcome {
  const installedSet = new Set<string>(installedExtensionIds);
  const resolved = resolveMobileTabLayout(layout, installedExtensionIds);
  const activePins = layout.mobilePins
    .slice()
    .sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot)
    .filter((entry: XopcSpaceMobilePinEntry): boolean => installedSet.has(entry.extensionId));
  const isDraggedPinned = activePins.some(
    (entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId === draggedExtensionId,
  );

  if (hoveredTab === 'ada') {
    return { kind: 'locked-ada' };
  }
  if (isPinnedSpaceTab(hoveredTab)) {
    const existingId = pinnedSpaceIdFromTab(hoveredTab);
    if (existingId === draggedExtensionId) {
      return { kind: 'same-slot' };
    }
    if (isDraggedPinned) {
      return { kind: 'swap-pinned' };
    }
    const existingPin = activePins.find(
      (entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId === existingId,
    );
    return { kind: 'replace-pinned', slot: existingPin ? existingPin.slot : 0, existingExtensionId: existingId };
  }

  const replaceable = replaceableTabFromMobileTab(hoveredTab);
  if (!replaceable) {
    return { kind: 'locked-ada' };
  }
  if (isDraggedPinned) {
    return { kind: 'same-slot' };
  }
  let pinnedCount = 0;
  for (const tab of resolved.visibleBottomTabs) {
    if (isPinnedSpaceTab(tab)) pinnedCount++;
  }
  if (pinnedCount >= MAX_MOBILE_PINNED_SPACES) {
    return { kind: 'slots-full' };
  }
  return { kind: 'pin-replacing-native', nativeTab: replaceable };
}

export function applyBottomTabDrop(
  layout: XopcSpacesLayout,
  draggedExtensionId: string,
  hoveredTab: XopcMobileTab,
  installedExtensionIds: string[],
): XopcSpacesLayout | null {
  const outcome = evaluateBottomTabDrop(layout, draggedExtensionId, hoveredTab, installedExtensionIds);
  if (outcome.kind === 'pin-replacing-native' && outcome.nativeTab) {
    return pinSpaceToLayout(layout, draggedExtensionId, undefined, outcome.nativeTab);
  }
  if (outcome.kind === 'replace-pinned') {
    return pinSpaceToLayout(layout, draggedExtensionId, outcome.slot);
  }
  if (outcome.kind === 'swap-pinned') {
    return swapPinnedSpacesInLayout(layout);
  }
  if (outcome.kind === 'unpin') {
    return unpinSpaceFromLayout(layout, draggedExtensionId);
  }
  return null;
}

export function nativeTabChineseLabel(tab: XopcReplaceableMobileTab): string {
  if (tab === 'conversations') return '对话';
  if (tab === 'workbench') return '工作台';
  if (tab === 'notes') return '笔记';
  return '资料库';
}
