import { create } from 'zustand';

/** Settings shell navigation density — simple hides power-user rail items. */
export type SettingsMode = 'simple' | 'advanced';

export type FontScalePreference = 'compact' | 'default' | 'large';

const STORAGE_KEY = 'xopc-web-ui-preferences';
const VALID_FONT_SCALES: readonly FontScalePreference[] = ['compact', 'default', 'large'];

/** Settings shell left rail: narrower range than main app sidebar (no full traffic-light chrome row). */
export const SETTINGS_RAIL_WIDTH_MIN = 192;
export const SETTINGS_RAIL_WIDTH_MAX = 360;
export const SETTINGS_RAIL_WIDTH_DEFAULT = 228;

export function clampSettingsRailWidthPx(px: number): number {
  return Math.min(
    SETTINGS_RAIL_WIDTH_MAX,
    Math.max(SETTINGS_RAIL_WIDTH_MIN, Math.round(px)),
  );
}

type PersistedUiPreferences = {
  showRawToolData: boolean;
  fontScale: FontScalePreference;
  settingsMode: SettingsMode;
  settingsRailWidthPx: number;
};

const DEFAULTS: PersistedUiPreferences = {
  showRawToolData: false,
  fontScale: 'default',
  settingsMode: 'simple',
  settingsRailWidthPx: SETTINGS_RAIL_WIDTH_DEFAULT,
};

function applyDomFontScale(pref: FontScalePreference) {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.fontScale = pref;
  }
}

function readPreferences(): PersistedUiPreferences {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<Record<keyof PersistedUiPreferences, unknown>>;
    const fontScale = typeof parsed.fontScale === 'string' && (VALID_FONT_SCALES as readonly string[]).includes(parsed.fontScale)
      ? (parsed.fontScale as FontScalePreference)
      : DEFAULTS.fontScale;
    const railWidth = typeof parsed.settingsRailWidthPx === 'number' && Number.isFinite(parsed.settingsRailWidthPx)
      ? clampSettingsRailWidthPx(parsed.settingsRailWidthPx)
      : DEFAULTS.settingsRailWidthPx;
    return {
      showRawToolData: parsed.showRawToolData === true,
      fontScale,
      settingsMode: parsed.settingsMode === 'advanced' ? 'advanced' : 'simple',
      settingsRailWidthPx: railWidth,
    };
  } catch {
    return DEFAULTS;
  }
}

function writePreferences(prefs: PersistedUiPreferences) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore quota / private mode */
  }
}

/** Sync DOM font scale attribute from localStorage before React paint. */
export function hydrateFontScaleFromStorage() {
  applyDomFontScale(readPreferences().fontScale);
}

/** Local browser-only UI preferences (never crosses the gateway boundary). */
type UiPreferencesState = PersistedUiPreferences & {
  setShowRawToolData: (value: boolean) => void;
  setFontScale: (preference: FontScalePreference) => void;
  setSettingsMode: (mode: SettingsMode) => void;
  setShowAdvancedSettings: (show: boolean) => void;
  setSettingsRailWidthPx: (px: number) => void;
};

export const useUiPreferencesStore = create<UiPreferencesState>((set, get) => {
  const persistCurrent = () => {
    const { showRawToolData, fontScale, settingsMode, settingsRailWidthPx } = get();
    writePreferences({ showRawToolData, fontScale, settingsMode, settingsRailWidthPx });
  };

  return {
    ...readPreferences(),
    setShowRawToolData: (showRawToolData) => {
      set({ showRawToolData });
      persistCurrent();
    },
    setFontScale: (fontScale) => {
      applyDomFontScale(fontScale);
      set({ fontScale });
      persistCurrent();
    },
    setSettingsMode: (settingsMode) => {
      set({ settingsMode });
      persistCurrent();
    },
    setShowAdvancedSettings: (show) => {
      get().setSettingsMode(show ? 'advanced' : 'simple');
    },
    setSettingsRailWidthPx: (px) => {
      const settingsRailWidthPx = clampSettingsRailWidthPx(px);
      if (get().settingsRailWidthPx === settingsRailWidthPx) return;
      set({ settingsRailWidthPx });
      queueMicrotask(persistCurrent);
    },
  };
});

export function useShowAdvancedSettings(): boolean {
  return useUiPreferencesStore((s) => s.settingsMode === 'advanced');
}
