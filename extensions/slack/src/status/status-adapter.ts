import type {
  ChannelAccountSnapshot,
  ChannelStatusAdapter,
} from '@xopcai/xopc/channels/plugin-types.js';

import type { ResolvedSlackAccount } from '../state/accounts.js';
import type { SlackAuthIdentity } from '../transport/client.js';
import { probeSlackAccount } from './probe.js';

export interface SlackAccountRuntimeInfo {
  online: boolean;
  connecting: boolean;
  identity?: SlackAuthIdentity;
  lastError?: string;
}

export function createSlackStatusAdapter(
  getRuntime: (accountId: string) => SlackAccountRuntimeInfo | undefined,
): ChannelStatusAdapter<ResolvedSlackAccount> {
  return {
    async probeAccount({ account, timeoutMs, cfg }) {
      return probeSlackAccount({ cfg, accountId: account.accountId, timeoutMs });
    },
    buildAccountSnapshot({ account }): ChannelAccountSnapshot {
      const rt = getRuntime(account.accountId);
      return {
        accountId: account.accountId,
        channelId: 'slack',
        enabled: account.enabled,
        configured: account.configured,
        status: rt?.online ? 'connected' : rt?.connecting ? 'connecting' : 'disconnected',
        error: rt?.lastError,
      };
    },
    buildChannelSummary({ account }) {
      const rt = getRuntime(account.accountId);
      return {
        channel: 'slack',
        accountId: account.accountId,
        enabled: account.enabled,
        configured: account.configured,
        mode: account.mode,
        postAs: account.postAs,
        status: rt?.online ? 'connected' : rt?.connecting ? 'connecting' : 'disconnected',
        teamId: rt?.identity?.teamId,
        teamName: rt?.identity?.teamName,
        isEnterpriseInstall: rt?.identity?.isEnterpriseInstall ?? false,
        tokenStatuses: account.tokenStatuses,
        tokenSources: account.tokenSources,
        ...(rt?.lastError ? { error: rt.lastError } : {}),
      };
    },
    resolveAccountState({ account, configured, enabled }) {
      if (!enabled) return 'disabled';
      if (!configured) return 'offline';
      const rt = getRuntime(account.accountId);
      if (rt?.online) return 'online';
      if (rt?.lastError) return 'error';
      return 'offline';
    },
  };
}
