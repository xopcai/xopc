import type { ChannelConfigSurfaceAdapter } from '@xopcai/xopc/channels/plugins/types.adapters.js';
import type { Config } from '@xopcai/xopc/config/schema.js';

const SECRET_KEYS = ['botToken', 'appToken', 'signingSecret', 'userToken', 'credentialIdentity'] as const;

function stripSecrets(obj: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...obj };
  for (const key of SECRET_KEYS) {
    delete copy[key];
  }
  if (copy.accounts && typeof copy.accounts === 'object' && !Array.isArray(copy.accounts)) {
    const cleanAccounts: Record<string, unknown> = {};
    for (const [id, rawAcct] of Object.entries(copy.accounts as Record<string, unknown>)) {
      cleanAccounts[id] =
        rawAcct && typeof rawAcct === 'object' && !Array.isArray(rawAcct)
          ? stripSecrets(rawAcct as Record<string, unknown>)
          : rawAcct;
    }
    copy.accounts = cleanAccounts;
  }
  return copy;
}

export const slackConfigSurface: ChannelConfigSurfaceAdapter = {
  buildConfigSurface(cfg: Config): Record<string, unknown> {
    const raw = cfg.channels?.slack;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return stripSecrets(raw as Record<string, unknown>);
  },
};
