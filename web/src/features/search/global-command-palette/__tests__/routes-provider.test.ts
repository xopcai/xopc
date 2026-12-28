// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildRouteSeeds } from '@/features/search/global-command-palette/routes-provider';
import { useUiPreferencesStore } from '@/stores/ui-preferences-store';

const previousApi = window.electronAPI;
const previousMode = useUiPreferencesStore.getState().settingsMode;
beforeEach(() => { useUiPreferencesStore.getState().setSettingsMode('advanced'); });
afterEach(() => {
  window.electronAPI = previousApi;
  useUiPreferencesStore.getState().setSettingsMode(previousMode);
});

describe('buildRouteSeeds', () => {
  it('maps browser settings to the standalone browser route', () => {
    const seeds = buildRouteSeeds('en');
    const browser = seeds.find((s) => s.id === 'route:settings:agent:settingsAgentBrowser');
    expect(browser?.path).toBe('/settings/agent-browser');
    expect(browser?.keywords).toContain('browser');
  });

  it('offers the app workshop as a searchable route', () => {
    const seeds = buildRouteSeeds('en');
    const workshop = seeds.find((s) => s.id === 'route:local-apps');
    expect(workshop?.path).toBe('/apps');
    expect(workshop?.keywords).toContain('workshop');
  });

  it('uses capability-center routes for capability entries', () => {
    const seeds = buildRouteSeeds('en');
    expect(seeds.find((seed) => seed.id === 'route:extensions')?.path).toBe('/capabilities/extensions');
    expect(seeds.find((seed) => seed.id === 'route:skills')?.path).toBe('/capabilities/skills');
    expect(seeds.find((seed) => seed.id === 'route:connectors')?.path).toBe('/capabilities/connectors');
    expect(seeds.find((seed) => seed.id === 'route:devices')?.path).toBe('/capabilities/devices');
    expect(seeds.find((seed) => seed.id === 'route:projects')?.path).toBe('/projects');
    expect(seeds.find((seed) => seed.id === 'route:memory')?.path).toBe('/user-model');
  });

  it('links every capability result to its dedicated route', () => {
    const seeds = buildRouteSeeds('en');
    expect(seeds.find((s) => s.id === 'route:settings:capabilities')).toBeUndefined();
    expect(seeds.find((s) => s.id === 'route:settings:capabilities:models')?.path).toBe(
      '/settings/capabilities/models',
    );
    expect(seeds.find(s => s.id === 'route:settings:capabilities:image')).toBeUndefined();
    expect(seeds.find(s => s.id === 'route:settings:capabilities:voice')).toBeUndefined();
    expect(seeds.find((s) => s.id === 'route:settings:capabilities:search')?.path).toBe(
      '/settings/capabilities/search',
    );
    expect(
      seeds
        .filter((s) => s.id.startsWith('route:settings:capabilities'))
        .every((s) => s.path.startsWith('/settings/capabilities/')),
    ).toBe(true);
  });
});
