import { common, ConfigurationConstant } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { XopcSecureStore } from './secureStore';
import { i18n, resourceManager } from '@kit.LocalizationKit';
import { CustomTheme } from '@kit.ArkUI';
import { appThemeColors, normalizeXopcColorScheme, XopcColorScheme, xopcCustomTheme } from '../common/themePalette';

interface XopcPreferences { language: string; theme: string; colorScheme?: string; collapseLongMessages?: boolean; }
const PREFERENCES_STORE: string = 'xopc-display';
const PREFERENCES_KEY: string = 'preferences';

@ObservedV2
export class XopcSettings {
  @Trace language: string = '';
  @Trace theme: string = 'system';
  @Trace colorScheme: XopcColorScheme = 'default';
  @Trace collapseLongMessages: boolean = false;
  onColorModeChanged?: (dark: boolean) => void;
  private store: XopcSecureStore = new XopcSecureStore();
  private data?: preferences.Preferences;
  private navigationWrite: Promise<void> = Promise.resolve();

  effectiveLanguage(): string { return this.language || i18n.System.getSystemLanguage(); }
  customTheme(): CustomTheme { return xopcCustomTheme(this.colorScheme); }
  themeColorMode(): ThemeColorMode {
    return this.theme === 'dark' ? ThemeColorMode.DARK : this.theme === 'light' ? ThemeColorMode.LIGHT : ThemeColorMode.SYSTEM;
  }
  isDark(context: common.Context): boolean {
    return this.theme === 'dark' || (this.theme === 'system'
      && context.resourceManager.getConfigurationSync().colorMode === resourceManager.ColorMode.DARK);
  }

  async restore(context: common.Context): Promise<void> {
    const data = await preferences.getPreferences(context, PREFERENCES_STORE);
    this.data = data;
    let raw = await data.get(PREFERENCES_KEY, '') as string;
    if (!raw) {
      try { raw = await this.store.read(PREFERENCES_KEY) ?? ''; }
      catch (_error) { raw = ''; }
    }
    if (raw) {
      const saved = JSON.parse(raw) as XopcPreferences;
      this.language = ['zh-CN', 'en-US'].includes(saved.language) ? saved.language : '';
      this.theme = ['light', 'dark'].includes(saved.theme) ? saved.theme : 'system';
      this.colorScheme = normalizeXopcColorScheme(saved.colorScheme);
      this.collapseLongMessages = saved.collapseLongMessages === true;
    }
    this.apply(context);
  }

  pageSelection(key: string, options: string[], fallback: string): string {
    try {
      const value = this.data?.getSync('navigation.' + key, fallback);
      return typeof value === 'string' && options.includes(value) ? value : fallback;
    } catch (_) { return fallback; }
  }

  moreCardOrder(): string {
    try {
      const value = this.data?.getSync('navigation.more.card-order', '');
      return typeof value === 'string' ? value : '';
    } catch (_) { return ''; }
  }

  rememberPageSelection(key: string, value: string): void {
    const data = this.data;
    if (!data) return;
    try {
      data.putSync('navigation.' + key, value);
      this.navigationWrite = this.navigationWrite.then((): Promise<void> => data.flush())
        .catch((): void => {});
    } catch (_) {}
  }

  readPreference(key: string): string {
    try {
      const value = this.data?.getSync(key, '');
      return typeof value === 'string' ? value : '';
    } catch (_) {
      return '';
    }
  }

  writePreference(key: string, value: string): void {
    const data = this.data;
    if (!data) return;
    try {
      data.putSync(key, value);
      this.navigationWrite = this.navigationWrite.then((): Promise<void> => data.flush())
        .catch((): void => {});
    } catch (_) {}
  }

  private isProtectedPreferenceKey(key: string): boolean {
    return key === PREFERENCES_KEY
      || key.startsWith('navigation.')
      || key.startsWith('sidechat.client.')
      || key.startsWith('chat.starters.dismissed.');
  }

  async removePreferencesByPrefix(prefix: string): Promise<number> {
    const data = this.data;
    if (!prefix || !data) return 0;
    try {
      const all = await data.getAll();
      const record = all as Record<string, preferences.ValueType>;
      const keys = Object.keys(record);
      let removed = 0;
      for (const key of keys) {
        if (!key.startsWith(prefix) || this.isProtectedPreferenceKey(key)) continue;
        await data.delete(key);
        removed++;
      }
      if (removed > 0) {
        const flushTask = this.navigationWrite.then((): Promise<void> => data.flush());
        this.navigationWrite = flushTask.catch((): void => {});
        await flushTask;
      }
      return removed;
    } catch (_) {
      return 0;
    }
  }

  private sideChatClientIds: Map<string, string> = new Map<string, string>();

  sideChatClientInstanceId(gatewayId: string): string {
    const scope = gatewayId.trim() || 'default';
    const cached = this.sideChatClientIds.get(scope);
    if (cached) return cached;
    const prefKey = 'sidechat.client.' + scope;
    try {
      const saved = this.data?.getSync(prefKey, '');
      if (typeof saved === 'string' && saved.trim()) {
        this.sideChatClientIds.set(scope, saved.trim());
        return saved.trim();
      }
    } catch (_) {}
    const generated = 'mobile-harmony-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
      + '-' + Math.random().toString(36).slice(2, 10);
    this.sideChatClientIds.set(scope, generated);
    const data = this.data;
    if (data) {
      try {
        data.putSync(prefKey, generated);
        this.navigationWrite = this.navigationWrite.then((): Promise<void> => data.flush())
          .catch((): void => {});
      } catch (_) {}
    }
    return generated;
  }
  async update(context: common.Context, language: string, theme: string,
    colorScheme: string = this.colorScheme,
    collapseLongMessages: boolean = this.collapseLongMessages): Promise<void> {
    if (!['', 'zh-CN', 'en-US'].includes(language) || !['system', 'light', 'dark'].includes(theme)
      || !['default', 'porcelain', 'emerald', 'clay'].includes(colorScheme)) throw new Error('INVALID_PREFERENCE');
    const normalizedScheme = normalizeXopcColorScheme(colorScheme);
    const saved: XopcPreferences = { language, theme, colorScheme: normalizedScheme, collapseLongMessages };
    this.language = language; this.theme = theme; this.colorScheme = normalizedScheme;
    this.collapseLongMessages = collapseLongMessages;
    this.apply(context);
    const data = await preferences.getPreferences(context, PREFERENCES_STORE);
    await data.put(PREFERENCES_KEY, JSON.stringify(saved));
    await data.flush();
  }
  private apply(context: common.Context): void {
    const application = context.getApplicationContext();
    const dark = this.isDark(context);
    appThemeColors.apply(this.colorScheme, dark);
    this.onColorModeChanged?.(dark);
    application.setColorMode(this.theme === 'dark' ? ConfigurationConstant.ColorMode.COLOR_MODE_DARK
      : this.theme === 'light' ? ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT : ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET);
    application.setLanguage(this.language);
  }

  syncSystemColorMode(colorMode: ConfigurationConstant.ColorMode | undefined): void {
    if (this.theme === 'system') {
      const dark = colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
      appThemeColors.apply(this.colorScheme, dark);
      this.onColorModeChanged?.(dark);
    }
  }
}
export const appSettings: XopcSettings = new XopcSettings();
