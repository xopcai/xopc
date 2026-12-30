import {
  CORE_MOBILE_TABS,
  PRIMARY_MOBILE_TABS,
  isPinnedSpaceTab,
  pinnedSpaceIdFromTab,
  pinnedSpaceTabId,
  XopcMobileTab,
} from './mobileTabNavigation';
import {
  isReplaceableMobileTab,
  XopcReplaceableMobileTab,
  XopcResolvedMobileTabLayout,
  XopcSpacesLayout,
  XopcSpaceVisibilitySchedule,
} from './spacesModels';

const FALLBACK_REPLACEMENT_ORDER: XopcReplaceableMobileTab[] = [
  'library',
  'notes',
  'automations',
  'conversations',
];

const scheduleClock = new Date(0);

interface ClockSample {
  weekday: number;
  minuteOfDay: number;
}

function weekdayNumberFromShort(shortName: string): number | undefined {
  if (shortName === 'Sun') return 0;
  if (shortName === 'Mon') return 1;
  if (shortName === 'Tue') return 2;
  if (shortName === 'Wed') return 3;
  if (shortName === 'Thu') return 4;
  if (shortName === 'Fri') return 5;
  if (shortName === 'Sat') return 6;
  return undefined;
}

function weekdayAndMinutes(nowMs: number, timezone?: string): ClockSample {
  scheduleClock.setTime(nowMs);
  if (timezone && timezone.trim().length > 0) {
    try {
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      const parts = formatter.formatToParts(scheduleClock);
      let weekdayStr = 'Sun';
      let hour = 0;
      let minute = 0;
      for (const part of parts) {
        if (part.type === 'weekday') weekdayStr = part.value;
        else if (part.type === 'hour') hour = parseInt(part.value, 10) % 24;
        else if (part.type === 'minute') minute = parseInt(part.value, 10);
      }
      const weekday = weekdayNumberFromShort(weekdayStr) ?? scheduleClock.getDay();
      const sample: ClockSample = { weekday, minuteOfDay: hour * 60 + minute };
      return sample;
    } catch (_err) {
      // Fallback to local clock when Intl timezone is unavailable.
    }
  }
  const localSample: ClockSample = {
    weekday: scheduleClock.getDay(),
    minuteOfDay: scheduleClock.getHours() * 60 + scheduleClock.getMinutes(),
  };
  return localSample;
}

export function isSpaceRuleActive(
  rule: XopcSpaceVisibilitySchedule,
  nowMs: number = Date.now(),
): boolean {
  if (!rule.enabled) return false;
  const clock = weekdayAndMinutes(nowMs, rule.timezone);
  if (rule.startMinute <= rule.endMinute) {
    if (!rule.weekdays.includes(clock.weekday)) return false;
    return clock.minuteOfDay >= rule.startMinute && clock.minuteOfDay < rule.endMinute;
  }
  // Cross-midnight schedule window (e.g., 22:30 -> 01:30).
  if (clock.minuteOfDay >= rule.startMinute) {
    return rule.weekdays.includes(clock.weekday);
  }
  const previousWeekday = (clock.weekday + 6) % 7;
  return clock.minuteOfDay < rule.endMinute && rule.weekdays.includes(previousWeekday);
}

export function activeScheduledSpaces(
  layout: XopcSpacesLayout,
  nowMs: number = Date.now(),
): string[] {
  const extIds = Object.keys(layout.schedules).sort();
  const active: string[] = [];
  for (const extId of extIds) {
    const rules = layout.schedules[extId] ?? [];
    if (rules.some((rule: XopcSpaceVisibilitySchedule): boolean => isSpaceRuleActive(rule, nowMs))) {
      active.push(extId);
    }
  }
  return active;
}

export function resolveMobileTabLayout(
  layout: XopcSpacesLayout,
  installedExtensionIds: string[],
  attentionSpaceIds: string[] = [],
  nowMs: number = Date.now(),
  preferFourCoreTabs: boolean = false,
): XopcResolvedMobileTabLayout {
  const installedSet = new Set<string>(installedExtensionIds);
  const scheduledNow = activeScheduledSpaces(layout, nowMs);
  const sortedAttention = attentionSpaceIds.slice().sort();

  const sortedPins = layout.mobilePins.slice().sort((a, b) => a.slot - b.slot);
  const resolvedPinIds: string[] = [];
  const pinOriginMap = new Map<string, string>();

  for (const pin of sortedPins) {
    if (resolvedPinIds.length >= 2) break;
    let candidateId = pin.extensionId;
    if (pin.mode === 'scheduled' || layout.dynamicSlotIndex === pin.slot) {
      const attentionMatch = sortedAttention.find(
        (id: string): boolean => installedSet.has(id) && !resolvedPinIds.includes(id),
      );
      const scheduledMatch = scheduledNow.find(
        (id: string): boolean => installedSet.has(id) && !resolvedPinIds.includes(id),
      );
      candidateId = attentionMatch ?? scheduledMatch ?? candidateId;
    }
    if (installedSet.has(candidateId) && !resolvedPinIds.includes(candidateId)) {
      resolvedPinIds.push(candidateId);
      pinOriginMap.set(pin.extensionId, candidateId);
    }
  }

  const customOrder = layout.mobileTabOrder ?? [];
  const hasModernOrder = customOrder.includes('more');
  // Legacy native order alone still represented the old dock.
  if (preferFourCoreTabs && !hasModernOrder && layout.replacedMobileTabs.length === 0 && resolvedPinIds.length === 0) {
    return {
      visibleBottomTabs: PRIMARY_MOBILE_TABS.slice(),
      relocatedCoreTabs: ['library'],
      activeScheduledSpaceIds: scheduledNow,
    };
  }
  const replaced: XopcReplaceableMobileTab[] = [];
  const replaceableCoreCount = CORE_MOBILE_TABS.length - 1;
  const minReplaced = Math.max(0, replaceableCoreCount + resolvedPinIds.length - 4);
  const maxReplaced = Math.min(replaceableCoreCount, (replaceableCoreCount - 1) + resolvedPinIds.length);
  for (const tab of layout.replacedMobileTabs) {
    if (replaced.length >= maxReplaced) break;
    if (isReplaceableMobileTab(tab) && !replaced.includes(tab)) replaced.push(tab);
  }
  for (const tab of FALLBACK_REPLACEMENT_ORDER) {
    if (replaced.length >= minReplaced) break;
    if (!replaced.includes(tab)) replaced.push(tab);
  }

  const allowedCoreTabs: XopcMobileTab[] = [];
  for (const coreTab of CORE_MOBILE_TABS) {
    if (coreTab !== 'ada' && !replaced.includes(coreTab as XopcReplaceableMobileTab)) {
      allowedCoreTabs.push(coreTab);
    }
  }
  const defaultNonAda: XopcMobileTab[] = [];
  for (const coreTab of allowedCoreTabs) {
    defaultNonAda.push(coreTab);
  }
  for (const spaceId of resolvedPinIds) {
    defaultNonAda.push(pinnedSpaceTabId(spaceId));
  }

  if (preferFourCoreTabs && hasModernOrder) {
    const shortcuts: XopcMobileTab[] = [];
    for (const token of customOrder) {
      if (shortcuts.length >= 3) break;
      const rawId = pinnedSpaceIdFromTab(token);
      const mappedId = pinOriginMap.get(rawId) ?? rawId;
      const tab = isPinnedSpaceTab(token) ? pinnedSpaceTabId(mappedId) : token;
      if (defaultNonAda.includes(tab) && !shortcuts.includes(tab)) shortcuts.push(tab);
    }
    for (const tab of defaultNonAda) {
      if (shortcuts.length >= 3) break;
      if (!shortcuts.includes(tab)) shortcuts.push(tab);
    }
    shortcuts.splice(Math.min(1, shortcuts.length), 0, 'ada');
    shortcuts.push('more');
    const mobilePinOrigins: Record<string, string> = {};
    pinOriginMap.forEach((effectiveId: string, configuredId: string): void => {
      mobilePinOrigins[effectiveId] = configuredId;
    });
    return {
      visibleBottomTabs: shortcuts,
      relocatedCoreTabs: replaced,
      activeScheduledSpaceIds: scheduledNow,
      mobilePinOrigins,
    };
  }

  const orderedNonAda: XopcMobileTab[] = [];
  if (customOrder.length > 0) {
    for (const rawEntry of customOrder) {
      if (orderedNonAda.length >= 4) break;
      if (isPinnedSpaceTab(rawEntry)) {
        const rawExtId = pinnedSpaceIdFromTab(rawEntry);
        const mappedId = pinOriginMap.get(rawExtId) ?? rawExtId;
        const tabId = pinnedSpaceTabId(mappedId);
        if (resolvedPinIds.includes(mappedId) && !orderedNonAda.includes(tabId)) {
          orderedNonAda.push(tabId);
        }
      } else if (allowedCoreTabs.includes(rawEntry) && !orderedNonAda.includes(rawEntry)) {
        orderedNonAda.push(rawEntry);
      }
    }
  }
  for (const fallbackTab of defaultNonAda) {
    if (orderedNonAda.length >= 4) break;
    if (!orderedNonAda.includes(fallbackTab)) {
      orderedNonAda.push(fallbackTab);
    }
  }

  const visible: XopcMobileTab[] = ['ada'];
  for (const tab of orderedNonAda) {
    if (visible.length < 5) visible.push(tab);
  }

  return {
    visibleBottomTabs: visible.slice(0, 5),
    relocatedCoreTabs: replaced,
    activeScheduledSpaceIds: scheduledNow,
  };
}
