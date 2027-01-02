import { XopcCapabilityItem } from '../repository/capabilitiesRepository';
import { SkillCategory } from '../repository/skillLibrary';
import { StoreAgentCatalogItem, StoreAgentCategory } from '../repository/agentStore';

export const ELEVATOR_SECTION_INSTALLED = 'mine';
export const ELEVATOR_SECTION_DEVICE = 'device';
export const ELEVATOR_SECTION_AVAILABLE = 'available';
export const ELEVATOR_FALLBACK_CATEGORY = 'custom';

export interface ElevatorTab {
  id: string;
  label: ResourceStr;
  elementId: string;
  showIndicatorDot?: boolean;
}

export interface CapabilityCategorySection {
  id: string;
  title: string;
  items: XopcCapabilityItem[];
}

export interface AgentStoreCategorySection {
  id: string;
  title: string;
  items: StoreAgentCatalogItem[];
}

const INSTALLED_GROUP_PRIORITY: Map<string, number> = new Map<string, number>([
  ['attention', 0],
  ['connected', 1],
  ['installed', 2],
  ['configured', 3],
  ['disabled', 4],
]);

export function buildConnectionElevatorSections(
  items: XopcCapabilityItem[],
  includeInstalledSection: boolean,
  installedTitle: string,
  fallbackCategoryTitle: string,
): CapabilityCategorySection[] {
  const hasStoreCategories = items.some((item: XopcCapabilityItem): boolean =>
    (item.storeCategory ?? '').trim().length > 0);
  if (!hasStoreCategories) return [];

  const sections: CapabilityCategorySection[] = [];
  if (includeInstalledSection) {
    const installed = items.filter((item: XopcCapabilityItem): boolean => item.group !== 'available')
      .sort((a: XopcCapabilityItem, b: XopcCapabilityItem): number =>
        (INSTALLED_GROUP_PRIORITY.get(a.group) ?? 99) - (INSTALLED_GROUP_PRIORITY.get(b.group) ?? 99));
    if (installed.length > 0) {
      sections.push({ id: ELEVATOR_SECTION_INSTALLED, title: installedTitle, items: installed });
    }
  }
  const available = includeInstalledSection
    ? items.filter((item: XopcCapabilityItem): boolean => item.group === 'available')
    : items;
  return sections.concat(groupStoreCategories(available, fallbackCategoryTitle));
}

export function groupStoreCategories(
  items: XopcCapabilityItem[],
  fallbackCategoryTitle: string,
): CapabilityCategorySection[] {
  const order: string[] = [];
  const labels: Map<string, string> = new Map<string, string>();
  const grouped: Map<string, XopcCapabilityItem[]> = new Map<string, XopcCapabilityItem[]>();

  for (const item of items) {
    const rawId = (item.storeCategory ?? '').trim();
    const id = rawId.length > 0 ? rawId : ELEVATOR_FALLBACK_CATEGORY;
    if (!grouped.has(id)) {
      order.push(id);
      const rawLabel = (item.storeCategoryLabel ?? '').trim();
      labels.set(id, rawId.length === 0 ? fallbackCategoryTitle : (rawLabel.length > 0 ? rawLabel : id));
      grouped.set(id, []);
    }
    const bucket = grouped.get(id);
    if (bucket) bucket.push(item);
  }

  const fallbackIdx = order.indexOf(ELEVATOR_FALLBACK_CATEGORY);
  if (fallbackIdx >= 0 && order.length > 1) {
    order.splice(fallbackIdx, 1);
    order.push(ELEVATOR_FALLBACK_CATEGORY);
  }

  const sections: CapabilityCategorySection[] = [];
  for (const id of order) {
    const rows = grouped.get(id) ?? [];
    if (rows.length > 0) {
      sections.push({ id, title: labels.get(id) ?? id, items: rows });
    }
  }
  return sections;
}

export function buildSkillStoreElevatorSections(
  items: XopcCapabilityItem[],
  categories: SkillCategory[],
  fallbackCategoryTitle: string,
): CapabilityCategorySection[] {
  const hasStoreCategories = items.some((item: XopcCapabilityItem): boolean =>
    (item.storeCategory ?? '').trim().length > 0);
  if (!hasStoreCategories) return [];

  const knownIds: Set<string> = new Set<string>(categories.map((cat: SkillCategory): string => cat.id));
  const grouped: Map<string, XopcCapabilityItem[]> = new Map<string, XopcCapabilityItem[]>();
  const extraOrder: string[] = [];
  const extraLabels: Map<string, string> = new Map<string, string>();

  for (const item of items) {
    const rawId = (item.storeCategory ?? '').trim();
    const id = rawId.length > 0 ? rawId : ELEVATOR_FALLBACK_CATEGORY;
    if (!knownIds.has(id) && id !== ELEVATOR_FALLBACK_CATEGORY && !grouped.has(id)) {
      extraOrder.push(id);
      const rawLabel = (item.storeCategoryLabel ?? '').trim();
      extraLabels.set(id, rawLabel.length > 0 ? rawLabel : id);
    }
    let bucket = grouped.get(id);
    if (!bucket) {
      bucket = [];
      grouped.set(id, bucket);
    }
    bucket.push(item);
  }

  const sections: CapabilityCategorySection[] = [];
  for (const category of categories) {
    const rows = grouped.get(category.id) ?? [];
    if (rows.length > 0) {
      sections.push({ id: category.id, title: category.label, items: rows });
    }
  }
  for (const id of extraOrder) {
    const rows = grouped.get(id) ?? [];
    if (rows.length > 0) {
      sections.push({ id, title: extraLabels.get(id) ?? id, items: rows });
    }
  }
  const fallbackRows = grouped.get(ELEVATOR_FALLBACK_CATEGORY) ?? [];
  if (fallbackRows.length > 0 && !knownIds.has(ELEVATOR_FALLBACK_CATEGORY)) {
    sections.push({ id: ELEVATOR_FALLBACK_CATEGORY, title: fallbackCategoryTitle, items: fallbackRows });
  }
  return sections;
}

export function buildAgentStoreElevatorSections(
  items: StoreAgentCatalogItem[],
  categories: StoreAgentCategory[],
  fallbackCategoryTitle: string,
): AgentStoreCategorySection[] {
  const hasStoreCategories = items.some((item: StoreAgentCatalogItem): boolean =>
    item.categoryId.trim().length > 0);
  if (!hasStoreCategories) return [];

  const knownIds: Set<string> = new Set<string>(categories.map((cat: StoreAgentCategory): string => cat.id));
  const grouped: Map<string, StoreAgentCatalogItem[]> = new Map<string, StoreAgentCatalogItem[]>();
  const extraOrder: string[] = [];

  for (const item of items) {
    const rawId = item.categoryId.trim();
    const id = rawId.length > 0 ? rawId : ELEVATOR_FALLBACK_CATEGORY;
    if (!knownIds.has(id) && id !== ELEVATOR_FALLBACK_CATEGORY && !grouped.has(id)) {
      extraOrder.push(id);
    }
    let bucket = grouped.get(id);
    if (!bucket) {
      bucket = [];
      grouped.set(id, bucket);
    }
    bucket.push(item);
  }

  const sections: AgentStoreCategorySection[] = [];
  for (const category of categories) {
    const rows = grouped.get(category.id) ?? [];
    if (rows.length > 0) {
      sections.push({ id: category.id, title: category.label, items: rows });
    }
  }
  for (const id of extraOrder) {
    const rows = grouped.get(id) ?? [];
    if (rows.length > 0) {
      sections.push({ id, title: id, items: rows });
    }
  }
  const fallbackRows = grouped.get(ELEVATOR_FALLBACK_CATEGORY) ?? [];
  if (fallbackRows.length > 0 && !knownIds.has(ELEVATOR_FALLBACK_CATEGORY)) {
    sections.push({ id: ELEVATOR_FALLBACK_CATEGORY, title: fallbackCategoryTitle, items: fallbackRows });
  }
  return sections;
}

export function resolveElevatorActiveSection(
  orderedSectionIds: string[],
  sectionStartIndices: Map<string, number>,
  firstVisibleIndex: number,
  lastVisibleIndex: number,
  totalItemCount: number,
): string {
  if (orderedSectionIds.length === 0) return '';
  if (totalItemCount > 0 && lastVisibleIndex >= totalItemCount - 1 && firstVisibleIndex > 0) {
    return orderedSectionIds[orderedSectionIds.length - 1];
  }
  let active = '';
  for (const id of orderedSectionIds) {
    const start = sectionStartIndices.get(id);
    if (start === undefined) continue;
    if (start <= firstVisibleIndex) {
      active = id;
    } else {
      break;
    }
  }
  return active.length > 0 ? active : orderedSectionIds[0];
}
