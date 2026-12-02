import type { Config } from '@xopcai/xopc/config/schema.js';
import {
  registerPairingChannelResolver,
  resolveStandardAllowFromPath,
  resolveStandardPairingPath,
} from '@xopcai/xopc/channels/pairing/index.js';

import {
  DEFAULT_SLACK_ACCOUNT_ID,
  listSlackAccountIds,
  resolveSlackAccount,
  resolveSlackPairingKey,
} from './accounts.js';

let currentConfigForPairing: Config | undefined;

export function setSlackPairingConfig(cfg: Config | undefined): void {
  currentConfigForPairing = cfg;
}

export function resolveSlackPairingPaths(cfg: Config | undefined, accountId = DEFAULT_SLACK_ACCOUNT_ID) {
  const account = resolveSlackAccount(cfg ?? currentConfigForPairing, accountId);
  const key = resolveSlackPairingKey(account);
  return {
    key,
    pairingPath: resolveStandardPairingPath('slack', key),
    allowPath: resolveStandardAllowFromPath('slack', key),
  };
}

registerPairingChannelResolver('slack', {
  resolvePaths(accountId) {
    const resolved = resolveSlackPairingPaths(currentConfigForPairing, accountId || DEFAULT_SLACK_ACCOUNT_ID);
    return {
      pairingPath: resolved.pairingPath,
      allowPath: resolved.allowPath,
    };
  },
  resolveAccountIds(config) {
    return listSlackAccountIds(config);
  },
});
