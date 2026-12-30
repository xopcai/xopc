import {
  ReplaceableMobileTabSchema,
  SpacesLayoutPatchSchema,
  SpaceVisibilityScheduleSchema,
  type ReplaceableMobileTab,
  type SpaceMobilePinEntry,
  type SpacesLayout,
  type SpacesLayoutPatch,
  type SpaceVisibilitySchedule,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/index.js';

const DEFAULT_SCOPE = 'default';
const DEFAULT_REPLACEMENT_ORDER: ReplaceableMobileTab[] = ['library', 'notes', 'automations', 'conversations'];

type PresentationRow = {
  extension_id: string;
  desktop_pin_order: number | null;
  mobile_pin_slot: number | null;
  mobile_pin_mode: string;
  schedule_json: string;
  updated_at_ms: number;
};

type SettingsRow = {
  scope: string;
  replaced_mobile_tabs_json: string;
  mobile_tab_order_json?: string;
  dynamic_slot_index: number | null;
  updated_at_ms: number;
};

function normalizeMobileTabOrder(items: readonly unknown[]): string[] {
  const unique: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed === 'ada') continue;
    const isNative = trimmed === 'more' || ReplaceableMobileTabSchema.safeParse(trimmed).success;
    const isPinned = trimmed.startsWith('pinnedSpace:') && trimmed.length > 'pinnedSpace:'.length;
    if (!isNative && !isPinned) continue;
    if (!unique.includes(trimmed)) unique.push(trimmed);
    if (unique.length >= 4) break;
  }
  return unique;
}

function parseMobileTabOrder(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return normalizeMobileTabOrder(parsed);
  } catch {
    return [];
  }
}

function parseSchedules(raw: string): SpaceVisibilitySchedule[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const items: SpaceVisibilitySchedule[] = [];
    for (const item of parsed) {
      const checked = SpaceVisibilityScheduleSchema.safeParse(item);
      if (checked.success) items.push(checked.data);
    }
    return items;
  } catch {
    return [];
  }
}

function parseReplacedTabs(raw: string): ReplaceableMobileTab[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const unique: ReplaceableMobileTab[] = [];
    for (const item of parsed) {
      const checked = ReplaceableMobileTabSchema.safeParse(item);
      if (checked.success && !unique.includes(checked.data)) unique.push(checked.data);
    }
    return unique.slice(0, 4);
  } catch {
    return [];
  }
}

export class SpacesLayoutStore {
  getLayout(): SpacesLayout {
    const db = getSqliteDatabase();
    const rows = db.prepare(`
      SELECT extension_id, desktop_pin_order, mobile_pin_slot, mobile_pin_mode,
             schedule_json, updated_at_ms
      FROM local_app_presentation
    `).all() as PresentationRow[];

    const settings = db.prepare(`
      SELECT scope, replaced_mobile_tabs_json, mobile_tab_order_json, dynamic_slot_index, updated_at_ms
      FROM space_layout_settings
      WHERE scope = ?
    `).get(DEFAULT_SCOPE) as SettingsRow | undefined;

    const desktopPins = rows
      .filter((row) => row.desktop_pin_order !== null)
      .sort((a, b) => (a.desktop_pin_order ?? 0) - (b.desktop_pin_order ?? 0))
      .map((row) => row.extension_id);

    const mobilePins: SpaceMobilePinEntry[] = rows
      .filter((row) => row.mobile_pin_slot === 0 || row.mobile_pin_slot === 1)
      .sort((a, b) => (a.mobile_pin_slot ?? 0) - (b.mobile_pin_slot ?? 0))
      .map((row) => ({
        slot: (row.mobile_pin_slot === 1 ? 1 : 0) as 0 | 1,
        extensionId: row.extension_id,
        mode: row.mobile_pin_mode === 'scheduled' ? 'scheduled' : 'fixed',
      }));

    const schedules: Record<string, SpaceVisibilitySchedule[]> = {};
    let updatedAtMs = settings?.updated_at_ms ?? 0;
    for (const row of rows) {
      updatedAtMs = Math.max(updatedAtMs, row.updated_at_ms);
      const parsed = parseSchedules(row.schedule_json);
      if (parsed.length > 0) schedules[row.extension_id] = parsed;
    }

    const rawReplacedMobileTabs = settings ? parseReplacedTabs(settings.replaced_mobile_tabs_json) : [];
    const replacedMobileTabs = [...rawReplacedMobileTabs];
    const minReplacedCount = mobilePins.length;
    const maxReplacedCount = Math.min(4, 3 + mobilePins.length);
    if (replacedMobileTabs.length < minReplacedCount) {
      for (const candidate of DEFAULT_REPLACEMENT_ORDER) {
        if (replacedMobileTabs.length >= minReplacedCount) break;
        if (!replacedMobileTabs.includes(candidate)) replacedMobileTabs.push(candidate);
      }
    } else if (replacedMobileTabs.length > maxReplacedCount) {
      replacedMobileTabs.splice(maxReplacedCount);
    }
    const mobileTabOrder = settings ? parseMobileTabOrder(settings.mobile_tab_order_json) : [];
    const dynamicSlotIndex =
      settings?.dynamic_slot_index === 0 || settings?.dynamic_slot_index === 1
        ? (settings.dynamic_slot_index as 0 | 1)
        : null;

    return {
      desktopPins,
      mobilePins,
      replacedMobileTabs,
      mobileTabOrder,
      dynamicSlotIndex,
      schedules,
      updatedAtMs,
    };
  }

  patchLayout(rawPatch: SpacesLayoutPatch): SpacesLayout {
    const patch = SpacesLayoutPatchSchema.parse(rawPatch);
    const current = this.getLayout();
    const now = Date.now();

    const nextDesktopPins = patch.desktopPins
      ? [...new Set(patch.desktopPins)]
      : current.desktopPins;

    let nextMobilePins = current.mobilePins;
    if (patch.mobilePins !== undefined) {
      const seenSlots = new Set<number>();
      const seenExtensions = new Set<string>();
      const deduped: SpaceMobilePinEntry[] = [];
      for (const entry of patch.mobilePins) {
        if (seenSlots.has(entry.slot) || seenExtensions.has(entry.extensionId)) continue;
        seenSlots.add(entry.slot);
        seenExtensions.add(entry.extensionId);
        deduped.push(entry);
      }
      nextMobilePins = deduped.sort((a, b) => a.slot - b.slot).slice(0, 2);
    }

    const nextSchedules: Record<string, SpaceVisibilitySchedule[]> =
      patch.schedules !== undefined ? patch.schedules : current.schedules;

    let nextReplacedTabs =
      patch.replacedMobileTabs !== undefined
        ? [...new Set(patch.replacedMobileTabs)].slice(0, 4)
        : [...current.replacedMobileTabs];

    // Keep total visible bottom tabs within [2..5]:
    // visible = 1 (Ada) + (4 - replaced) + pins => pins <= replaced <= min(4, 3 + pins).
    const minReplacedCount = nextMobilePins.length;
    const maxReplacedCount = Math.min(4, 3 + nextMobilePins.length);
    if (nextReplacedTabs.length < minReplacedCount) {
      for (const candidate of DEFAULT_REPLACEMENT_ORDER) {
        if (nextReplacedTabs.length >= minReplacedCount) break;
        if (!nextReplacedTabs.includes(candidate)) nextReplacedTabs.push(candidate);
      }
    } else if (nextReplacedTabs.length > maxReplacedCount) {
      nextReplacedTabs = nextReplacedTabs.slice(0, maxReplacedCount);
    }

    const nextDynamicSlot =
      patch.dynamicSlotIndex !== undefined ? patch.dynamicSlotIndex : current.dynamicSlotIndex;

    const pinnedExtSet = new Set(nextMobilePins.map((item) => item.extensionId));
    const replacedSet = new Set<string>(nextReplacedTabs);
    const rawOrder = patch.mobileTabOrder !== undefined
      ? normalizeMobileTabOrder(patch.mobileTabOrder)
      : [...current.mobileTabOrder];
    const nextMobileTabOrder = rawOrder.filter((entry) => {
      if (entry.startsWith('pinnedSpace:')) {
        return pinnedExtSet.has(entry.slice('pinnedSpace:'.length));
      }
      return !replacedSet.has(entry);
    });

    runSqliteWriteTransaction(() => {
      const db = getSqliteDatabase();
      const allExtensionIds = new Set<string>([
        ...nextDesktopPins,
        ...nextMobilePins.map((item) => item.extensionId),
        ...Object.keys(nextSchedules),
      ]);

      const existingRows = db.prepare('SELECT extension_id FROM local_app_presentation').all() as Array<{
        extension_id: string;
      }>;
      for (const row of existingRows) allExtensionIds.add(row.extension_id);

      const desktopRank = new Map(nextDesktopPins.map((id, idx) => [id, idx]));
      const mobileByExt = new Map(nextMobilePins.map((entry) => [entry.extensionId, entry]));

      for (const extensionId of allExtensionIds) {
        const desktopOrder = desktopRank.has(extensionId) ? desktopRank.get(extensionId)! : null;
        const mobileEntry = mobileByExt.get(extensionId) ?? null;
        const scheduleList = nextSchedules[extensionId] ?? [];

        if (desktopOrder === null && !mobileEntry && scheduleList.length === 0) {
          db.prepare('DELETE FROM local_app_presentation WHERE extension_id = ?').run(extensionId);
          continue;
        }

        db.prepare(`
          INSERT INTO local_app_presentation (
            extension_id, desktop_pin_order, mobile_pin_slot, mobile_pin_mode,
            schedule_json, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(extension_id) DO UPDATE SET
            desktop_pin_order = excluded.desktop_pin_order,
            mobile_pin_slot = excluded.mobile_pin_slot,
            mobile_pin_mode = excluded.mobile_pin_mode,
            schedule_json = excluded.schedule_json,
            updated_at_ms = excluded.updated_at_ms
        `).run(
          extensionId,
          desktopOrder,
          mobileEntry ? mobileEntry.slot : null,
          mobileEntry ? mobileEntry.mode : 'fixed',
          JSON.stringify(scheduleList),
          now,
        );
      }

      db.prepare(`
        INSERT INTO space_layout_settings (
          scope, replaced_mobile_tabs_json, mobile_tab_order_json, dynamic_slot_index, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(scope) DO UPDATE SET
          replaced_mobile_tabs_json = excluded.replaced_mobile_tabs_json,
          mobile_tab_order_json = excluded.mobile_tab_order_json,
          dynamic_slot_index = excluded.dynamic_slot_index,
          updated_at_ms = excluded.updated_at_ms
      `).run(DEFAULT_SCOPE, JSON.stringify(nextReplacedTabs), JSON.stringify(nextMobileTabOrder), nextDynamicSlot, now);
    });

    return this.getLayout();
  }

  removeExtension(extensionId: string): SpacesLayout {
    const current = this.getLayout();
    const nextDesktopPins = current.desktopPins.filter((id) => id !== extensionId);
    const nextMobilePins = current.mobilePins
      .filter((entry) => entry.extensionId !== extensionId)
      .map((entry, idx) => ({ ...entry, slot: (idx === 0 ? 0 : 1) as 0 | 1 }));
    const nextSchedules = { ...current.schedules };
    delete nextSchedules[extensionId];
    const nextMobileTabOrder = current.mobileTabOrder.filter(
      (entry) => entry !== `pinnedSpace:${extensionId}`,
    );
    return this.patchLayout({
      desktopPins: nextDesktopPins,
      mobilePins: nextMobilePins,
      mobileTabOrder: nextMobileTabOrder,
      schedules: nextSchedules,
    });
  }
}
