export type ProductDomainId = 'work' | 'space' | 'capabilities' | 'apps' | 'me';

export type ProductSectionId =
  'work-overview' | 'work-calendar' | 'work-tasks' | 'work-projects' | 'work-automations' | 'space-files' | 'space-notes' | 'capabilities-agents' | 'capabilities-skills' | 'capabilities-connectors' | 'capabilities-devices' | 'capabilities-channels' | 'capabilities-extensions' | 'apps-library' | 'me-overview';

export type ProductSectionDefinition = {
  id: ProductSectionId;
  domain: ProductDomainId;
  path: string;
};

export type ProductDomainDefinition = {
  id: ProductDomainId;
  path: string;
  sections: readonly ProductSectionDefinition[];
};

export type FlatNavGroupId = 'work' | 'space' | 'capabilities' | 'apps';
export type FlatNavSectionId = ProductSectionId;

export type FlatNavEntry = {
  id: `nav:${FlatNavSectionId}`;
  sectionId: FlatNavSectionId;
  group: FlatNavGroupId;
  path: string;
};

export const WORK_PATH = '/work';

const workSections = [
  { id: 'work-overview', domain: 'work', path: WORK_PATH },
  { id: 'work-tasks', domain: 'work', path: '/tasks' },
  { id: 'work-projects', domain: 'work', path: '/projects' },
  { id: 'work-calendar', domain: 'work', path: '/calendar' },
  { id: 'work-automations', domain: 'work', path: '/automations' },
] as const satisfies readonly ProductSectionDefinition[];

const spaceSections = [
  { id: 'space-files', domain: 'space', path: '/space' },
  { id: 'space-notes', domain: 'space', path: '/notes' },
] as const satisfies readonly ProductSectionDefinition[];

export const CAPABILITY_SECTIONS = ['extensions', 'skills', 'connectors', 'devices', 'agents', 'channels'] as const;
export type CapabilitySection = typeof CAPABILITY_SECTIONS[number];

const capabilitySections = CAPABILITY_SECTIONS.map((section) => ({
  id: `capabilities-${section}`,
  domain: 'capabilities' as const,
  path: `/capabilities/${section}`,
})) satisfies readonly ProductSectionDefinition[];

export function capabilityPath(section: CapabilitySection): string {
  return `/capabilities/${section}`;
}

const appSections = [
  { id: 'apps-library', domain: 'apps', path: '/apps' },
] as const satisfies readonly ProductSectionDefinition[];

const meSections = [
  { id: 'me-overview', domain: 'me', path: '/user-model' },
] as const satisfies readonly ProductSectionDefinition[];

export const PRODUCT_DOMAINS = [
  { id: 'work', path: WORK_PATH, sections: workSections },
  { id: 'space', path: spaceSections[0].path, sections: spaceSections },
  { id: 'capabilities', path: capabilityPath(CAPABILITY_SECTIONS[0]), sections: capabilitySections },
  { id: 'apps', path: '/apps', sections: appSections },
  { id: 'me', path: '/user-model', sections: meSections },
] as const satisfies readonly ProductDomainDefinition[];

function isPath(pathname: string, root: string): boolean {
  return pathname === root || pathname.startsWith(`${root}/`);
}

export function productDomainAtPath(pathname: string): ProductDomainId | null {
  if (
    isPath(pathname, '/chat') ||
    workSections.some(({ path }) => isPath(pathname, path))
  ) {
    return 'work';
  }

  if (spaceSections.some(({ path }) => isPath(pathname, path))) return 'space';
  if (isPath(pathname, '/capabilities')) {
    return 'capabilities';
  }
  if (isPath(pathname, '/apps') || isPath(pathname, '/spaces') || isPath(pathname, '/local-apps') || isPath(pathname, '/open')) {
    return 'apps';
  }
  if (isPath(pathname, '/user-model')) {
    return 'me';
  }
  return null;
}

export function productSectionAtLocation(pathname: string, _search = ''): ProductSectionId | null {
  if (isPath(pathname, WORK_PATH)) return 'work-overview';
  if (isPath(pathname, '/calendar')) return 'work-calendar';
  if (isPath(pathname, '/tasks')) return 'work-tasks';
  if (isPath(pathname, '/projects')) return 'work-projects';
  if (isPath(pathname, '/automations')) return 'work-automations';

  const spaceSection = spaceSections.find(({ path }) => isPath(pathname, path));
  if (spaceSection) return spaceSection.id;
  if (isPath(pathname, '/apps') || isPath(pathname, '/spaces') || isPath(pathname, '/local-apps') || isPath(pathname, '/open')) return 'apps-library';
  if (isPath(pathname, '/user-model')) return 'me-overview';
  if (isPath(pathname, '/capabilities')) {
    const section = pathname.split('/')[2];
    const candidate = `capabilities-${section || CAPABILITY_SECTIONS[0]}` as ProductSectionId;
    return capabilitySections.some((item) => item.id === candidate)
      ? candidate
      : capabilitySections[0].id;
  }
  return null;
}

export const FLAT_NAV_GROUPS: readonly FlatNavGroupId[] = ['work', 'space', 'capabilities', 'apps'] as const;

export const FLAT_SIDEBAR_NAV_ENTRIES: readonly FlatNavEntry[] = [
  // Default visible items ordered by daily frequency
  { id: 'nav:work-overview', sectionId: 'work-overview', group: 'work', path: WORK_PATH },
  { id: 'nav:work-tasks', sectionId: 'work-tasks', group: 'work', path: '/tasks' },
  { id: 'nav:space-notes', sectionId: 'space-notes', group: 'space', path: '/notes' },
  { id: 'nav:space-files', sectionId: 'space-files', group: 'space', path: '/space' },
  { id: 'nav:me-overview', sectionId: 'me-overview', group: 'space', path: '/user-model' },
  // Default overflow items (grouped cleanly in "More")
  { id: 'nav:work-projects', sectionId: 'work-projects', group: 'work', path: '/projects' },
  { id: 'nav:work-calendar', sectionId: 'work-calendar', group: 'work', path: '/calendar' },
  { id: 'nav:work-automations', sectionId: 'work-automations', group: 'work', path: '/automations' },
  { id: 'nav:capabilities-extensions', sectionId: 'capabilities-extensions', group: 'capabilities', path: '/capabilities/extensions' },
  { id: 'nav:capabilities-skills', sectionId: 'capabilities-skills', group: 'capabilities', path: '/capabilities/skills' },
  { id: 'nav:capabilities-connectors', sectionId: 'capabilities-connectors', group: 'capabilities', path: '/capabilities/connectors' },
  { id: 'nav:capabilities-agents', sectionId: 'capabilities-agents', group: 'capabilities', path: '/capabilities/agents' },
  { id: 'nav:capabilities-devices', sectionId: 'capabilities-devices', group: 'capabilities', path: '/capabilities/devices' },
  { id: 'nav:capabilities-channels', sectionId: 'capabilities-channels', group: 'capabilities', path: '/capabilities/channels' },
  { id: 'nav:apps-library', sectionId: 'apps-library', group: 'apps', path: '/apps' },
] as const;

export const MOBILE_PRIMARY_SECTIONS: readonly ProductSectionId[] = [
  'work-overview',
  'work-tasks',
  'space-notes',
  'space-files',
  'me-overview',
] as const;

const PRODUCT_SECTIONS_BY_ID = new Map<ProductSectionId, ProductSectionDefinition>(
  PRODUCT_DOMAINS.flatMap((domain) => domain.sections.map((section) => [section.id, section] as const)),
);

export function productSectionDefinition(id: ProductSectionId): ProductSectionDefinition {
  return PRODUCT_SECTIONS_BY_ID.get(id)!;
}

export function productDomainDefinition(id: ProductDomainId): ProductDomainDefinition {
  return PRODUCT_DOMAINS.find((domain) => domain.id === id)!;
}

export function showsProductSectionHeader(pathname: string): boolean {
  if (isPath(pathname, '/chat') || pathname.startsWith('/tasks/')) return false;
  const domain = productDomainAtPath(pathname);
  return domain === 'work' || domain === 'space' || domain === 'capabilities';
}
