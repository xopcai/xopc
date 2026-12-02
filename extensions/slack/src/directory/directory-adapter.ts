import type {
  ChannelDirectoryAdapter,
  ChannelResolverAdapter,
} from '@xopcai/xopc/channels/plugins/types.adapters.js';
import type { Config } from '@xopcai/xopc/config/schema.js';

import {
  DEFAULT_SLACK_ACCOUNT_ID,
  resolveSlackAccount,
  resolveSlackReadToken,
} from '../state/accounts.js';
import type { SlackRuntimeCaches } from '../state/caches.js';
import { isValidSlackId, parseSlackTarget } from '../state/targets.js';
import { slackJsonCall, type SlackAuthIdentity } from '../transport/client.js';
import {
  formatSlackProfileDisplayName,
  resolveSlackChannelMeta,
  resolveSlackUserProfile,
} from '../inbound/history-seeder.js';

export function createSlackDirectoryAdapter(params: {
  getIdentity: (accountId: string) => SlackAuthIdentity | undefined;
  caches: SlackRuntimeCaches;
}): ChannelDirectoryAdapter {
  return {
    async resolveDisplayName({ cfg, id }) {
      const account = resolveSlackAccount(cfg, DEFAULT_SLACK_ACCOUNT_ID);
      const token = resolveSlackReadToken(account);
      if (!token) return undefined;
      const parsed = parseSlackTarget(id);
      if (!parsed) return undefined;
      const teamId = parsed.teamId ?? params.getIdentity(account.accountId)?.teamId;

      if (parsed.kind === 'user' && !parsed.isDmChannelId) {
        const profile = await resolveSlackUserProfile({
          token,
          userId: parsed.id,
          accountId: account.accountId,
          teamId,
          proxyUrl: account.proxy,
          caches: params.caches,
        });
        return formatSlackProfileDisplayName(profile);
      }

      const meta = await resolveSlackChannelMeta({
        token,
        channelId: parsed.id,
        accountId: account.accountId,
        teamId,
        proxyUrl: account.proxy,
        caches: params.caches,
      });
      return meta?.name ? `#${meta.name}` : undefined;
    },
  };
}

export function createSlackResolverAdapter(_params: {
  caches: SlackRuntimeCaches;
}): ChannelResolverAdapter {
  return {
    async resolvePeer({ cfg, handle }) {
      const trimmed = handle.trim();
      const parsed = parseSlackTarget(trimmed);
      if (parsed && isValidSlackId(parsed.id)) {
        return { id: parsed.normalized };
      }

      const account = resolveSlackAccount(cfg as Config, DEFAULT_SLACK_ACCOUNT_ID);
      const token = resolveSlackReadToken(account);
      if (!token) return undefined;

      // Resolve `#channel-name` via conversations.list
      if (trimmed.startsWith('#')) {
        const wanted = trimmed.slice(1).toLowerCase();
        try {
          const res = await slackJsonCall(
            'conversations.list',
            token,
            { types: 'public_channel,private_channel', exclude_archived: true, limit: 500 },
            { proxyUrl: account.proxy },
          );
          const list = Array.isArray(res.channels) ? (res.channels as Array<Record<string, unknown>>) : [];
          const hit = list.find((c) => typeof c.name === 'string' && c.name.toLowerCase() === wanted);
          if (hit && typeof hit.id === 'string') {
            return { id: `channel:${hit.id}` };
          }
        } catch {
          // fall through
        }
      }

      // Resolve `@username` via users.list
      if (trimmed.startsWith('@')) {
        const wanted = trimmed.slice(1).toLowerCase();
        try {
          const res = await slackJsonCall('users.list', token, { limit: 500 }, { proxyUrl: account.proxy });
          const members = Array.isArray(res.members) ? (res.members as Array<Record<string, unknown>>) : [];
          const hit = members.find((u) => {
            const name = typeof u.name === 'string' ? u.name.toLowerCase() : '';
            const prof = (u.profile ?? {}) as Record<string, unknown>;
            const disp =
              typeof prof.display_name_normalized === 'string' ? prof.display_name_normalized.toLowerCase() : '';
            return name === wanted || disp === wanted;
          });
          if (hit && typeof hit.id === 'string') {
            return { id: `user:${hit.id}` };
          }
        } catch {
          // fall through
        }
      }

      return undefined;
    },
  };
}
