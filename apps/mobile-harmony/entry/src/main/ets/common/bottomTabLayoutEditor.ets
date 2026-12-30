import {
  isPinnedSpaceTab,
  pinnedSpaceIdFromTab,
  pinnedSpaceTabId,
  XopcMobileTab,
} from './mobileTabNavigation';
import { resolveMobileTabLayout } from './spaceScheduleResolver';
import {
  XopcReplaceableMobileTab,
  XopcSpaceMobilePinEntry,
  XopcSpacesLayout,
  XopcSpaceSummary,
} from './spacesModels';

export const MIN_MOBILE_BOTTOM_TABS: number = 2;
export const MAX_MOBILE_BOTTOM_TABS: number = 5;
export const MAX_MOBILE_PINNED_SPACES: number = 2;

export const DEFAULT_MOBILE_REPLACEMENT_ORDER: XopcReplaceableMobileTab[] = [
  'library',
  'notes',
  'automations',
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

export function tabDisplayLabel(raw: string | undefined, fallback: string = 'App'): string {
  const normalized = (raw ?? '').trim().replace(/\s+/g, ' ');
  if (normalized.length > 0) return normalized;
  const fallbackNormalized = fallback.trim().replace(/\s+/g, ' ');
  return fallbackNormalized.length > 0 ? fallbackNormalized : 'App';
}

export function toneForSpaceSeed(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 10000;
  }
  return SPACE_BADGE_TONES[Math.abs(hash) % SPACE_BADGE_TONES.length];
}

export function replaceableTabFromMobileTab(tab: XopcMobileTab): XopcReplaceableMobileTab | undefined {
  if (tab === 'conversations' || tab === 'notes' || tab === 'automations' || tab === 'library') {
    return tab;
  }
  return undefined;
}

export function shortcutReplacementTargets(
  visibleTabs: XopcMobileTab[],
  incoming: XopcReplaceableMobileTab,
): XopcReplaceableMobileTab[] {
  if (!visibleTabs.includes('more') || visibleTabs.includes(incoming)) return [];
  const targets: XopcReplaceableMobileTab[] = [];
  for (const tab of visibleTabs) {
    const nativeTab = replaceableTabFromMobileTab(tab);
    if (nativeTab !== undefined && nativeTab !== 'conversations') targets.push(nativeTab);
  }
  return targets;
}

export function replaceShortcut(
  layout: XopcSpacesLayout,
  visibleTabs: XopcMobileTab[],
  incoming: XopcReplaceableMobileTab,
  target: XopcReplaceableMobileTab,
): XopcSpacesLayout | null {
  if (!shortcutReplacementTargets(visibleTabs, incoming).includes(target)) return null;
  const order: string[] = visibleTabs.filter((tab: XopcMobileTab): boolean => tab !== 'ada')
    .map((tab: XopcMobileTab): string => tab === target ? incoming : tab);
  const replaced = DEFAULT_MOBILE_REPLACEMENT_ORDER.filter((tab: XopcReplaceableMobileTab): boolean => !order.includes(tab));
  return cloneLayoutWith(layout, layout.mobilePins, replaced, order);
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

const DEFAULT_NON_ADA_CORE_ORDER: XopcMobileTab[] = [
  'conversations',
  'notes',
  'automations',
  'library',
];

function isDefaultCoreOrder(order: string[]): boolean {
  if (order.length !== DEFAULT_NON_ADA_CORE_ORDER.length) return false;
  for (let i = 0; i < order.length; i++) {
    if (order[i] !== DEFAULT_NON_ADA_CORE_ORDER[i]) return false;
  }
  return true;
}

function normalizeCustomTabOrder(
  order: string[],
  mobilePins: XopcSpaceMobilePinEntry[],
): string[] {
  if (order.length === 0) return [];
  if (mobilePins.length === 0 && isDefaultCoreOrder(order)) return [];
  return order.slice(0, 4);
}

function syncPinSlotsToOrder(
  pins: XopcSpaceMobilePinEntry[],
  order: string[],
): XopcSpaceMobilePinEntry[] {
  if (pins.length <= 1) {
    return pins.map((entry: XopcSpaceMobilePinEntry, idx: number): XopcSpaceMobilePinEntry => ({
      slot: idx,
      extensionId: entry.extensionId,
      mode: entry.mode,
    }));
  }
  const orderedPins: XopcSpaceMobilePinEntry[] = [];
  for (const token of order) {
    if (!isPinnedSpaceTab(token)) continue;
    const extId = pinnedSpaceIdFromTab(token);
    const match = pins.find((p: XopcSpaceMobilePinEntry): boolean => p.extensionId === extId);
    if (match && !orderedPins.some((p: XopcSpaceMobilePinEntry): boolean => p.extensionId === match.extensionId)) {
      orderedPins.push(match);
    }
  }
  for (const entry of pins) {
    if (!orderedPins.some((p: XopcSpaceMobilePinEntry): boolean => p.extensionId === entry.extensionId)) {
      orderedPins.push(entry);
    }
  }
  return orderedPins.map((entry: XopcSpaceMobilePinEntry, idx: number): XopcSpaceMobilePinEntry => ({
    slot: idx,
    extensionId: entry.extensionId,
    mode: entry.mode,
  }));
}

export function hasBottomTabCustomization(layout: XopcSpacesLayout): boolean {
  const customOrder = layout.mobileTabOrder ?? [];
  return layout.mobilePins.length > 0
    || layout.replacedMobileTabs.length > 0
    || (customOrder.length > 0 && !isDefaultCoreOrder(customOrder));
}

function cloneLayoutWith(
  layout: XopcSpacesLayout,
  mobilePins: XopcSpaceMobilePinEntry[],
  replacedMobileTabs: XopcReplaceableMobileTab[],
  mobileTabOrder?: string[],
): XopcSpacesLayout {
  const nextOrder = mobileTabOrder !== undefined
    ? normalizeCustomTabOrder(mobileTabOrder, mobilePins)
    : normalizeCustomTabOrder((layout.mobileTabOrder ?? []).slice(), mobilePins);
  return {
    desktopPins: layout.desktopPins.slice(),
    mobilePins,
    replacedMobileTabs,
    mobileTabOrder: nextOrder,
    dynamicSlotIndex: layout.dynamicSlotIndex,
    schedules: layout.schedules,
    updatedAt: layout.updatedAt,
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
    const normalizedReplaced = normalizedReplacedMobileTabs(nextReplaced, reindexed.length);
    const existingOrder = (layout.mobileTabOrder ?? []).slice();
    if (existingOrder.length > 0) {
      const displaced = displacedNativeTab
        ?? normalizedReplaced.find((tab: XopcReplaceableMobileTab): boolean => existingOrder.includes(tab));
      const newToken = pinnedSpaceTabId(extensionId);
      if (displaced) {
        const idx = existingOrder.indexOf(displaced);
        if (idx >= 0) existingOrder[idx] = newToken;
        else existingOrder.push(newToken);
      } else {
        existingOrder.push(newToken);
      }
    }
    return cloneLayoutWith(layout, reindexed, normalizedReplaced, existingOrder);
  }

  const replaceSlot = targetSlot === 0 || targetSlot === 1 ? targetSlot : 1;
  const replacedPin = sortedPins.find((entry: XopcSpaceMobilePinEntry): boolean => entry.slot === replaceSlot);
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
  const existingOrder = (layout.mobileTabOrder ?? []).slice();
  if (existingOrder.length > 0 && replacedPin) {
    const oldToken = pinnedSpaceTabId(replacedPin.extensionId);
    const idx = existingOrder.indexOf(oldToken);
    if (idx >= 0) existingOrder[idx] = pinnedSpaceTabId(extensionId);
  }
  return cloneLayoutWith(
    layout,
    reindexed,
    normalizedReplacedMobileTabs(layout.replacedMobileTabs, reindexed.length),
    existingOrder,
  );
}

export function unpinSpaceFromLayout(layout: XopcSpacesLayout, extensionId: string): XopcSpacesLayout {
  const previousReplaced = normalizedReplacedMobileTabs(layout.replacedMobileTabs, layout.mobilePins.length);
  const remaining: XopcSpaceMobilePinEntry[] = layout.mobilePins
    .slice()
    .sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot)
    .filter((entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId !== extensionId)
    .map((entry: XopcSpaceMobilePinEntry, idx: number): XopcSpaceMobilePinEntry => ({
      slot: idx,
      extensionId: entry.extensionId,
      mode: entry.mode,
    }));
  const nextReplaced = normalizedReplacedMobileTabs(layout.replacedMobileTabs, remaining.length);
  const existingOrder = layout.mobileTabOrder ?? [];
  let nextOrder: string[] = [];
  if (existingOrder.length > 0) {
    const restoredNative = previousReplaced.find((tab: XopcReplaceableMobileTab): boolean => !nextReplaced.includes(tab));
    const removedToken = pinnedSpaceTabId(extensionId);
    for (const token of existingOrder) {
      if (token === removedToken) {
        if (restoredNative && !existingOrder.includes(restoredNative)) {
          nextOrder.push(restoredNative);
        }
      } else {
        nextOrder.push(token);
      }
    }
  }
  return cloneLayoutWith(layout, remaining, nextReplaced, nextOrder);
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
  const existingOrder = (layout.mobileTabOrder ?? []).slice();
  if (existingOrder.length > 0) {
    const firstToken = pinnedSpaceTabId(sortedPins[0].extensionId);
    const secondToken = pinnedSpaceTabId(sortedPins[1].extensionId);
    const i0 = existingOrder.indexOf(firstToken);
    const i1 = existingOrder.indexOf(secondToken);
    if (i0 >= 0 && i1 >= 0) {
      existingOrder[i0] = secondToken;
      existingOrder[i1] = firstToken;
    }
  }
  return cloneLayoutWith(layout, swapped, layout.replacedMobileTabs.slice(), existingOrder);
}

export function restoreRelocatedNativeTabInLayout(
  layout: XopcSpacesLayout,
  nativeTab: XopcReplaceableMobileTab,
  replaceVisibleNativeTab?: XopcReplaceableMobileTab,
): XopcSpacesLayout {
  const resolvedReplaced = normalizedReplacedMobileTabs(layout.replacedMobileTabs, layout.mobilePins.length);
  const relocatedIdx = resolvedReplaced.indexOf(nativeTab);
  if (relocatedIdx < 0) return layout;

  const existingOrder = (layout.mobileTabOrder ?? []).slice();

  if (
    replaceVisibleNativeTab !== undefined &&
    replaceVisibleNativeTab !== nativeTab &&
    !resolvedReplaced.includes(replaceVisibleNativeTab)
  ) {
    const updatedReplaced = resolvedReplaced.slice();
    updatedReplaced[relocatedIdx] = replaceVisibleNativeTab;
    if (existingOrder.length > 0) {
      const idx = existingOrder.indexOf(replaceVisibleNativeTab);
      if (idx >= 0) existingOrder[idx] = nativeTab;
    }
    return cloneLayoutWith(layout, layout.mobilePins.slice(), updatedReplaced, existingOrder);
  }

  const sortedPins = layout.mobilePins.slice().sort(
    (a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot,
  );
  if (sortedPins.length === 0) return layout;
  const removedPin = sortedPins[sortedPins.length - 1];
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
  if (existingOrder.length > 0 && removedPin) {
    const removedToken = pinnedSpaceTabId(removedPin.extensionId);
    const idx = existingOrder.indexOf(removedToken);
    if (idx >= 0) existingOrder[idx] = nativeTab;
  }
  return cloneLayoutWith(
    layout,
    trimmedPins,
    normalizedReplacedMobileTabs(remainingReplaced, trimmedPins.length),
    existingOrder,
  );
}

export function resetBottomTabsLayout(layout: XopcSpacesLayout): XopcSpacesLayout {
  return cloneLayoutWith(layout, [], [], []);
}

export type XopcModernBottomTabEdit = 'insert' | 'replace' | 'move' | 'remove';

function configuredPinId(tab: XopcMobileTab, pinOrigins: Record<string, string>): string {
  const id = pinnedSpaceIdFromTab(tab);
  return id ? pinOrigins[id] ?? id : '';
}

export function editModernBottomTabs(
  layout: XopcSpacesLayout,
  visibleTabs: XopcMobileTab[],
  tab: XopcMobileTab,
  targetIndex: number,
  edit: XopcModernBottomTabEdit,
  pinOrigins: Record<string, string> = {},
): XopcSpacesLayout | null {
  if (!visibleTabs.includes('more') || tab === 'ada' || tab === 'more') return null;
  const shortcuts = visibleTabs.filter((item: XopcMobileTab): boolean => item !== 'ada' && item !== 'more');
  const from = shortcuts.indexOf(tab);
  const target = shortcuts.indexOf(visibleTabs[targetIndex]);
  const inserting = edit === 'insert';
  const replacing = edit === 'replace';
  if (inserting ? visibleTabs.length >= MAX_MOBILE_BOTTOM_TABS || from >= 0
    : replacing ? from >= 0 || target < 0
    : from < 0 || (edit === 'move' && (target < 0 || target === from))) return null;

  const omitted = edit === 'remove' ? tab : replacing ? shortcuts[target] : '';
  const added = inserting || replacing ? tab : '';
  if (inserting) {
    const insertion = visibleTabs.slice(0, targetIndex)
      .filter((item: XopcMobileTab): boolean => item !== 'ada' && item !== 'more').length;
    shortcuts.splice(insertion, 0, tab);
  } else if (replacing) {
    shortcuts[target] = tab;
  } else {
    shortcuts.splice(from, 1);
    if (edit === 'move') shortcuts.splice(target, 0, tab);
  }

  const removedPinId = configuredPinId(omitted, pinOrigins);
  const addedPinId = configuredPinId(added, pinOrigins);
  const removedPin = layout.mobilePins.find((entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId === removedPinId);
  const pins = layout.mobilePins.filter(
    (entry: XopcSpaceMobilePinEntry): boolean => !removedPinId || entry.extensionId !== removedPinId,
  );
  if (addedPinId && !pins.some((entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId === addedPinId)) {
    if (pins.length >= MAX_MOBILE_PINNED_SPACES) return null;
    const slot = removedPin?.slot ?? (pins.some((entry: XopcSpaceMobilePinEntry): boolean => entry.slot === 0) ? 1 : 0);
    pins.push({ slot, extensionId: addedPinId, mode: 'fixed' });
  }

  const order: string[] = shortcuts.map((item: XopcMobileTab): string => {
    const id = configuredPinId(item, pinOrigins);
    return id ? pinnedSpaceTabId(id) : item;
  });
  order.push('more');
  const replaced = DEFAULT_MOBILE_REPLACEMENT_ORDER.filter(
    (native: XopcReplaceableMobileTab): boolean => !shortcuts.includes(native),
  );
  return cloneLayoutWith(layout, pins, replaced, order);
}

export function reorderVisibleTabInLayout(
  layout: XopcSpacesLayout,
  draggedTab: XopcMobileTab,
  targetIndex: number,
  installedExtensionIds: string[],
): XopcSpacesLayout {
  if (draggedTab === 'ada' || targetIndex < 1) return layout;
  const resolved = resolveMobileTabLayout(layout, installedExtensionIds);
  const nonAda: XopcMobileTab[] = resolved.visibleBottomTabs.slice(1);
  const fromIdx = nonAda.indexOf(draggedTab);
  if (fromIdx < 0) return layout;
  const toIdx = Math.max(0, Math.min(nonAda.length - 1, targetIndex - 1));
  if (fromIdx === toIdx) return layout;

  const nextOrder: string[] = nonAda.slice();
  const moved = nextOrder.splice(fromIdx, 1)[0];
  nextOrder.splice(toIdx, 0, moved);

  const syncedPins = syncPinSlotsToOrder(layout.mobilePins, nextOrder);
  return cloneLayoutWith(layout, syncedPins, layout.replacedMobileTabs.slice(), nextOrder);
}

export function insertSpaceIntoBottomBar(
  layout: XopcSpacesLayout,
  extensionId: string,
  insertIndex: number,
  installedExtensionIds: string[],
): XopcSpacesLayout | null {
  if (insertIndex < 1) return null;
  const resolved = resolveMobileTabLayout(layout, installedExtensionIds);
  if (resolved.visibleBottomTabs.length >= MAX_MOBILE_BOTTOM_TABS) return null;
  const installedSet = new Set<string>(installedExtensionIds);
  if (!installedSet.has(extensionId)) return null;

  const activePins = layout.mobilePins
    .slice()
    .sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot)
    .filter((entry: XopcSpaceMobilePinEntry): boolean => installedSet.has(entry.extensionId));
  if (activePins.length >= MAX_MOBILE_PINNED_SPACES) return null;
  if (activePins.some((entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId === extensionId)) return null;

  const nonAda: XopcMobileTab[] = resolved.visibleBottomTabs.slice(1);
  const clampedIdx = Math.max(0, Math.min(nonAda.length, insertIndex - 1));
  const nextOrder: string[] = nonAda.slice();
  nextOrder.splice(clampedIdx, 0, pinnedSpaceTabId(extensionId));

  const combinedPins: XopcSpaceMobilePinEntry[] = activePins.slice();
  combinedPins.push({ slot: combinedPins.length, extensionId, mode: 'fixed' });
  const syncedPins = syncPinSlotsToOrder(combinedPins, nextOrder);
  return cloneLayoutWith(layout, syncedPins, resolved.relocatedCoreTabs.slice(), nextOrder);
}

export function insertRelocatedNativeTabIntoBottomBar(
  layout: XopcSpacesLayout,
  nativeTab: XopcReplaceableMobileTab,
  insertIndex: number,
  installedExtensionIds: string[],
): XopcSpacesLayout | null {
  if (insertIndex < 1) return null;
  const resolved = resolveMobileTabLayout(layout, installedExtensionIds);
  if (resolved.visibleBottomTabs.length >= MAX_MOBILE_BOTTOM_TABS) return null;
  if (!resolved.relocatedCoreTabs.includes(nativeTab)) return null;

  const nonAda: XopcMobileTab[] = resolved.visibleBottomTabs.slice(1);
  const clampedIdx = Math.max(0, Math.min(nonAda.length, insertIndex - 1));
  const nextOrder: string[] = nonAda.slice();
  nextOrder.splice(clampedIdx, 0, nativeTab);

  const remainingReplaced = resolved.relocatedCoreTabs.filter(
    (tab: XopcReplaceableMobileTab): boolean => tab !== nativeTab,
  );
  const syncedPins = syncPinSlotsToOrder(layout.mobilePins, nextOrder);
  return cloneLayoutWith(layout, syncedPins, remainingReplaced, nextOrder);
}

export function dropSpaceIntoBottomBar(
  layout: XopcSpacesLayout,
  extensionId: string,
  targetTab: XopcMobileTab,
  installedExtensionIds: string[],
): XopcSpacesLayout | null {
  if (targetTab === 'ada') return null;
  const resolved = resolveMobileTabLayout(layout, installedExtensionIds);
  const nonAda: XopcMobileTab[] = resolved.visibleBottomTabs.slice(1);
  const targetIdx = nonAda.indexOf(targetTab);
  if (targetIdx < 0) return null;

  const installedSet = new Set<string>(installedExtensionIds);
  const activePins = layout.mobilePins
    .slice()
    .sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot)
    .filter((entry: XopcSpaceMobilePinEntry): boolean => installedSet.has(entry.extensionId));
  const isAlreadyPinned = activePins.some(
    (entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId === extensionId,
  );

  if (isAlreadyPinned) {
    const draggedTab = pinnedSpaceTabId(extensionId);
    if (draggedTab === targetTab) return null;
    return reorderVisibleTabInLayout(layout, draggedTab, targetIdx + 1, installedExtensionIds);
  }

  // Below max capacity (2..4 tabs): drag-in inserts a new slot instead of replacing.
  if (resolved.visibleBottomTabs.length < MAX_MOBILE_BOTTOM_TABS) {
    if (activePins.length < MAX_MOBILE_PINNED_SPACES) {
      return insertSpaceIntoBottomBar(layout, extensionId, targetIdx + 1, installedExtensionIds);
    }
    if (!isPinnedSpaceTab(targetTab)) return null;
  }

  if (isPinnedSpaceTab(targetTab)) {
    const existingId = pinnedSpaceIdFromTab(targetTab);
    const existingPin = activePins.find(
      (entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId === existingId,
    );
    const replaceSlot = existingPin ? existingPin.slot : 0;
    const nextOrder: string[] = nonAda.slice();
    nextOrder[targetIdx] = pinnedSpaceTabId(extensionId);
    const nextPins: XopcSpaceMobilePinEntry[] = activePins
      .filter((entry: XopcSpaceMobilePinEntry): boolean => entry.slot !== replaceSlot)
      .concat([{ slot: replaceSlot, extensionId, mode: 'fixed' }]);
    const syncedPins = syncPinSlotsToOrder(nextPins, nextOrder);
    return cloneLayoutWith(layout, syncedPins, resolved.relocatedCoreTabs.slice(), nextOrder);
  }

  const replaceable = replaceableTabFromMobileTab(targetTab);
  if (!replaceable) return null;
  if (activePins.length >= MAX_MOBILE_PINNED_SPACES) return null;

  const nextOrder: string[] = nonAda.slice();
  nextOrder[targetIdx] = pinnedSpaceTabId(extensionId);
  const nextPins: XopcSpaceMobilePinEntry[] = activePins.concat([
    { slot: activePins.length, extensionId, mode: 'fixed' },
  ]);
  const syncedPins = syncPinSlotsToOrder(nextPins, nextOrder);
  const nextReplaced: XopcReplaceableMobileTab[] = resolved.relocatedCoreTabs.filter(
    (tab: XopcReplaceableMobileTab): boolean => tab !== replaceable,
  );
  nextReplaced.push(replaceable);
  return cloneLayoutWith(layout, syncedPins, nextReplaced, nextOrder);
}

export function dropRelocatedNativeTabIntoBottomBar(
  layout: XopcSpacesLayout,
  nativeTab: XopcReplaceableMobileTab,
  targetTab: XopcMobileTab,
  installedExtensionIds: string[],
): XopcSpacesLayout | null {
  if (targetTab === 'ada') return null;
  const resolved = resolveMobileTabLayout(layout, installedExtensionIds);
  if (!resolved.relocatedCoreTabs.includes(nativeTab)) return null;

  const nonAda: XopcMobileTab[] = resolved.visibleBottomTabs.slice(1);
  const targetIdx = nonAda.indexOf(targetTab);
  if (targetIdx < 0) return null;

  // Below max capacity (2..4 tabs): drag-in inserts a new slot instead of replacing.
  if (resolved.visibleBottomTabs.length < MAX_MOBILE_BOTTOM_TABS) {
    return insertRelocatedNativeTabIntoBottomBar(layout, nativeTab, targetIdx + 1, installedExtensionIds);
  }

  const nextOrder: string[] = nonAda.slice();
  nextOrder[targetIdx] = nativeTab;

  if (isPinnedSpaceTab(targetTab)) {
    const extId = pinnedSpaceIdFromTab(targetTab);
    const remainingPins: XopcSpaceMobilePinEntry[] = layout.mobilePins
      .slice()
      .sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot)
      .filter((entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId !== extId);
    const syncedPins = syncPinSlotsToOrder(remainingPins, nextOrder);
    const remainingReplaced = resolved.relocatedCoreTabs.filter(
      (tab: XopcReplaceableMobileTab): boolean => tab !== nativeTab,
    );
    return cloneLayoutWith(layout, syncedPins, remainingReplaced, nextOrder);
  }

  const targetNative = replaceableTabFromMobileTab(targetTab);
  if (!targetNative || targetNative === nativeTab) return null;
  const updatedReplaced = resolved.relocatedCoreTabs.slice();
  const relocatedIdx = updatedReplaced.indexOf(nativeTab);
  if (relocatedIdx < 0) return null;
  updatedReplaced[relocatedIdx] = targetNative;
  const syncedPins = syncPinSlotsToOrder(layout.mobilePins, nextOrder);
  return cloneLayoutWith(layout, syncedPins, updatedReplaced, nextOrder);
}

export function removeVisibleTabFromBottomBar(
  layout: XopcSpacesLayout,
  draggedTab: XopcMobileTab,
  installedExtensionIds: string[],
): XopcSpacesLayout | null {
  if (draggedTab === 'ada') return null;
  const resolved = resolveMobileTabLayout(layout, installedExtensionIds);
  if (resolved.visibleBottomTabs.length <= MIN_MOBILE_BOTTOM_TABS) return null;

  const nonAda: XopcMobileTab[] = resolved.visibleBottomTabs.slice(1);
  const fromIdx = nonAda.indexOf(draggedTab);
  if (fromIdx < 0) return null;

  const nextOrder: string[] = nonAda.slice();
  nextOrder.splice(fromIdx, 1);

  if (isPinnedSpaceTab(draggedTab)) {
    const extId = pinnedSpaceIdFromTab(draggedTab);
    const remainingPins: XopcSpaceMobilePinEntry[] = layout.mobilePins
      .slice()
      .sort((a: XopcSpaceMobilePinEntry, b: XopcSpaceMobilePinEntry): number => a.slot - b.slot)
      .filter((entry: XopcSpaceMobilePinEntry): boolean => entry.extensionId !== extId);
    const syncedPins = syncPinSlotsToOrder(remainingPins, nextOrder);
    return cloneLayoutWith(layout, syncedPins, resolved.relocatedCoreTabs.slice(), nextOrder);
  }

  const targetNative = replaceableTabFromMobileTab(draggedTab);
  if (!targetNative) return null;
  const nextReplaced: XopcReplaceableMobileTab[] = resolved.relocatedCoreTabs.slice();
  if (!nextReplaced.includes(targetNative)) {
    nextReplaced.push(targetNative);
  }
  const syncedPins = syncPinSlotsToOrder(layout.mobilePins, nextOrder);
  return cloneLayoutWith(layout, syncedPins, nextReplaced, nextOrder);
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
  if (tab === 'notes') return '笔记';
  if (tab === 'automations') return '自动化';
  return '资料库';
}
