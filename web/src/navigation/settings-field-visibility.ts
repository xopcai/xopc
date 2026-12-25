import type { SettingsMode } from '@/stores/settings-mode-store';

export type GatewaySettingsTabId =
  | 'network'
  | 'security';

/** Gateway settings tabs hidden in simple mode (both core tabs stay visible; advanced controls disclose inline). */
export const SIMPLE_MODE_HIDDEN_GATEWAY_TABS = new Set<GatewaySettingsTabId>([]);

export function isGatewaySettingsTabVisibleInMode(
  tab: GatewaySettingsTabId,
  mode: SettingsMode,
): boolean {
  if (mode === 'advanced') {
    return true;
  }
  return !SIMPLE_MODE_HIDDEN_GATEWAY_TABS.has(tab);
}

export function visibleGatewaySettingsTabs(
  tabs: readonly GatewaySettingsTabId[],
  mode: SettingsMode,
): GatewaySettingsTabId[] {
  return tabs.filter((tab) => isGatewaySettingsTabVisibleInMode(tab, mode));
}

export function fallbackGatewaySettingsTab(): GatewaySettingsTabId {
  return 'network';
}
