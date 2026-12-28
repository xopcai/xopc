// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest';

import {
  clampSettingsRailWidthPx,
  hydrateFontScaleFromStorage,
  SETTINGS_RAIL_WIDTH_MAX,
  SETTINGS_RAIL_WIDTH_MIN,
  useUiPreferencesStore,
} from '../ui-preferences-store';

describe('ui-preferences-store', () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.fontScale;
    useUiPreferencesStore.setState({
      showRawToolData: false,
      fontScale: 'default',
      settingsMode: 'simple',
      settingsRailWidthPx: 228,
    });
  });

  it('persists UI preferences under a single localStorage key and updates fontScale on DOM', () => {
    useUiPreferencesStore.getState().setShowRawToolData(true);
    useUiPreferencesStore.getState().setFontScale('large');
    useUiPreferencesStore.getState().setShowAdvancedSettings(true);

    expect(document.documentElement.dataset.fontScale).toBe('large');
    expect(JSON.parse(localStorage.getItem('xopc-web-ui-preferences')!)).toEqual({
      showRawToolData: true,
      fontScale: 'large',
      settingsMode: 'advanced',
      settingsRailWidthPx: 228,
    });
  });

  it('hydrates font scale DOM attribute from localStorage', () => {
    localStorage.setItem('xopc-web-ui-preferences', JSON.stringify({ fontScale: 'compact' }));
    hydrateFontScaleFromStorage();
    expect(document.documentElement.dataset.fontScale).toBe('compact');
  });

  it('clamps settings rail width within bounds', async () => {
    expect(clampSettingsRailWidthPx(100)).toBe(SETTINGS_RAIL_WIDTH_MIN);
    expect(clampSettingsRailWidthPx(999)).toBe(SETTINGS_RAIL_WIDTH_MAX);

    useUiPreferencesStore.getState().setSettingsRailWidthPx(280);
    expect(useUiPreferencesStore.getState().settingsRailWidthPx).toBe(280);
    await Promise.resolve();
    expect(JSON.parse(localStorage.getItem('xopc-web-ui-preferences')!).settingsRailWidthPx).toBe(280);
  });
});
