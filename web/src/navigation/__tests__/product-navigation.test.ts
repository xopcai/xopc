import { describe, expect, it } from 'vitest';

import {
  PRODUCT_DOMAINS,
  productDomainAtPath,
  productSectionAtLocation,
} from '@/navigation/product-navigation';

describe('product navigation', () => {
  it('keeps five fixed product domains in the intended order', () => {
    expect(PRODUCT_DOMAINS.map((domain) => domain.id)).toEqual([
      'work',
      'space',
      'capabilities',
      'apps',
      'me',
    ]);
  });

  it('consolidates Tasks, Projects, Automations, and Calendar under Work and Library under Notes/Files', () => {
    const work = PRODUCT_DOMAINS.find((domain) => domain.id === 'work');
    expect(work?.sections.map((section) => section.path)).toEqual(['/tasks']);
    const space = PRODUCT_DOMAINS.find((domain) => domain.id === 'space');
    expect(space?.path).toBe('/notes');
    expect(space?.sections.map((section) => section.path)).toEqual(['/notes']);
  });

  it('puts extensions first and uses it as the default capability destination', () => {
    expect(PRODUCT_DOMAINS.find((domain) => domain.id === 'capabilities')?.sections.map((section) => section.id)).toEqual([
      'capabilities-extensions',
      'capabilities-skills',
      'capabilities-connectors',
      'capabilities-devices',
      'capabilities-agents',
      'capabilities-channels',
    ]);
    expect(PRODUCT_DOMAINS.find(domain => domain.id === 'capabilities')?.path).toBe('/capabilities/extensions');
    expect(productSectionAtLocation('/capabilities')).toBe('capabilities-extensions');
    expect(productSectionAtLocation('/capabilities/discover')).toBe('capabilities-extensions');
  });

  it.each([
    ['/', null],
    ['/work', null],
    ['/calendar', 'work'],
    ['/tasks/calendar', 'work'],
    ['/chat/abc', 'work'],
    ['/tasks/task-1', 'work'],
    ['/tasks/automations', 'work'],
    ['/projects', 'work'],
    ['/projects/p1', 'work'],
    ['/space', 'space'],
    ['/notes', 'space'],
    ['/notes/note-1', 'space'],
    ['/automations', 'work'],
    ['/automations/example', 'work'],
    ['/scenes/inbox', null],
    ['/capabilities/connectors', 'capabilities'],
    ['/extensions/example/page', null],
    ['/apps', 'apps'],
    ['/apps/example', 'apps'],
    ['/apps/run/local-example', 'apps'],
    ['/local-apps/example', 'apps'],
    ['/spaces/example', 'apps'],
    ['/open', 'apps'],
    ['/user-model', 'me'],
    ['/settings/overview', null],
  ] as const)('maps %s to %s', (pathname, domain) => {
    expect(productDomainAtPath(pathname)).toBe(domain);
  });

  it('maps Automations and Calendar routes under Tasks', () => {
    expect(productSectionAtLocation('/tasks/automations', '?view=activity')).toBe('work-tasks');
    expect(productSectionAtLocation('/automations', '?view=activity&status=running')).toBe('work-tasks');
    expect(productSectionAtLocation('/tasks/calendar')).toBe('work-tasks');
    expect(productSectionAtLocation('/calendar')).toBe('work-tasks');
  });

  it('keeps detail routes associated with their unified parent section', () => {
    expect(productSectionAtLocation('/work')).toBeNull();
    expect(productSectionAtLocation('/tasks')).toBe('work-tasks');
    expect(productSectionAtLocation('/projects')).toBe('work-tasks');
    expect(productSectionAtLocation('/projects/p1/settings')).toBe('work-tasks');
    expect(productSectionAtLocation('/notes/note-1')).toBe('space-library');
    expect(productSectionAtLocation('/space', '?view=favorites')).toBe('space-library');
    expect(productSectionAtLocation('/extensions/example/settings')).toBeNull();
    expect(productSectionAtLocation('/capabilities/extensions')).toBe('capabilities-extensions');
  });

  it('keeps extension app pages outside the built-in product domains', () => {
    expect(productDomainAtPath('/extensions/example/dashboard')).toBeNull();
  });
});
