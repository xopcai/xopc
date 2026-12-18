export type ProductDomainId = 'work' | 'space' | 'capabilities' | 'apps' | 'me';

export type ProductSectionId =
  | 'work-tasks'
  | 'space-library'
  | 'capabilities-agents'
  | 'capabilities-skills'
  | 'capabilities-connectors'
  | 'capabilities-devices'
  | 'capabilities-channels'
  | 'capabilities-extensions'
  | 'apps-library'
  | 'me-overview';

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
  id: `nav:${FlatNavSectionId}` | 'nav:capabilities';
  sectionId: FlatNavSectionId;
  group: FlatNavGroupId;
  path: string;
};

const workSections = [
  { id: 'work-tasks', domain: 'work', path: '/tasks' },
] as const satisfies readonly ProductSectionDefinition[];

const spaceSections = [
  { id: 'space-library', domain: 'space', path: '/notes' },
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
  { id: 'work', path: '/tasks', sections: workSections },
  { id: 'space', path: '/notes', sections: spaceSections },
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
    isPath(pathname, '/tasks') ||
    isPath(pathname, '/projects') ||
    isPath(pathname, '/automations') ||
    isPath(pathname, '/calendar')
  ) {
    return 'work';
  }

  if (isPath(pathname, '/notes') || isPath(pathname, '/space')) return 'space';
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
  if (
    isPath(pathname, '/tasks') ||
    isPath(pathname, '/projects') ||
    isPath(pathname, '/automations') ||
    isPath(pathname, '/calendar')
  ) {
    return 'work-tasks';
  }
  if (isPath(pathname, '/notes') || isPath(pathname, '/space')) {
    return 'space-library';
  }
  if (isPath(pathname, '/apps') || isPath(pathname, '/spaces') || isPath(pathname, '/local-apps') || isPath(pathname, '/open')) {
    return 'apps-library';
  }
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
  // Four clean top-level destinations ordered by daily frequency
  { id: 'nav:work-tasks', sectionId: 'work-tasks', group: 'work', path: '/tasks' },
  { id: 'nav:space-library', sectionId: 'space-library', group: 'space', path: '/notes' },
  { id: 'nav:apps-library', sectionId: 'apps-library', group: 'apps', path: '/apps' },
  { id: 'nav:capabilities', sectionId: 'capabilities-extensions', group: 'capabilities', path: '/capabilities/extensions' },
] as const;

export const MOBILE_PRIMARY_SECTIONS: readonly ProductSectionId[] = [
  'work-tasks',
  'space-library',
  'apps-library',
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
  const isTaskDetail = pathname.startsWith('/tasks/')
    && pathname !== '/tasks/automations'
    && pathname !== '/tasks/calendar';
  const isProjectDetail = pathname.startsWith('/projects/');
  if (isPath(pathname, '/chat') || isTaskDetail || isProjectDetail) return false;
  const domain = productDomainAtPath(pathname);
  return domain === 'work' || domain === 'space' || domain === 'capabilities';
}
