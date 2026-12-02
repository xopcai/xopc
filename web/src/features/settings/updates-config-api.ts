import { revalidateGatewayConfig } from '@/features/gateway/gateway-config-swr';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

import type { UpdatePackageChannel } from './gateway-settings.types';

export type { UpdatePackageChannel };

export interface UpdateSettingsState {
  channel: UpdatePackageChannel;
  checkOnStart: boolean;
  autoEnabled: boolean;
  stableDelayHours: number;
  stableJitterHours: number;
  betaCheckIntervalHours: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeUpdateSettingsFromConfig(config: unknown): UpdateSettingsState {
  const c = isRecord(config) ? config : {};
  const upd = isRecord(c.update) ? c.update : {};
  const auto = isRecord(upd.auto) ? upd.auto : {};
  const ch = upd.channel;
  const channel: UpdatePackageChannel =
    ch === 'beta' || ch === 'dev' || ch === 'stable' ? ch : 'stable';

  return {
    channel,
    checkOnStart: upd.checkOnStart !== false,
    autoEnabled: auto.enabled === true,
    stableDelayHours:
      typeof auto.stableDelayHours === 'number' && Number.isFinite(auto.stableDelayHours)
        ? Math.max(0, Math.floor(auto.stableDelayHours))
        : 6,
    stableJitterHours:
      typeof auto.stableJitterHours === 'number' && Number.isFinite(auto.stableJitterHours)
        ? Math.max(0, Math.floor(auto.stableJitterHours))
        : 12,
    betaCheckIntervalHours:
      typeof auto.betaCheckIntervalHours === 'number' && Number.isFinite(auto.betaCheckIntervalHours)
        ? Math.max(0.25, auto.betaCheckIntervalHours)
        : 1,
  };
}

export async function patchUpdateSettings(state: UpdateSettingsState): Promise<void> {
  await fetchJson(apiUrl('/api/config'), {
    method: 'PATCH',
    body: JSON.stringify({
      update: {
        channel: state.channel,
        checkOnStart: state.checkOnStart,
        auto: {
          enabled: state.autoEnabled,
          stableDelayHours: state.stableDelayHours,
          stableJitterHours: state.stableJitterHours,
          betaCheckIntervalHours: state.betaCheckIntervalHours,
        },
      },
    }),
  });
  void revalidateGatewayConfig();
}
