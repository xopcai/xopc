export type ProductDomainId = 'work' | 'space' | 'capabilities' | 'apps' | 'me';

export type ProductSectionId =
  'work-overview' | 'work-calendar' | 'work-tasks' | 'work-projects' | 'work-automations' | 'space-files' | 'space-notes' | 'capabilities-agents' | 'capabilities-skills' | 'capabilities-connectors' | 'capabilities-devices' | 'capabilities-channels' | 'capabilities-extensions' | 'apps-library' | 'me-overview';

type ProductSectionDefinition = {
  id: ProductSectionId;
  domain: ProductDomainId;
  path: string;
};

type ProductDomainDefinition = {
  id: ProductDomainId;
  path: string;
  sections: readonly ProductSectionDefinition[];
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
  if (pathname === '/tasks') return 'work-tasks';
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

export function productDomainDefinition(id: ProductDomainId): ProductDomainDefinition {
  return PRODUCT_DOMAINS.find((domain) => domain.id === id)!;
}

export function showsProductSectionHeader(pathname: string): boolean {
  if (isPath(pathname, '/chat') || pathname.startsWith('/tasks/')) return false;
  const domain = productDomainAtPath(pathname);
  return domain === 'work' || domain === 'space' || domain === 'capabilities';
}
