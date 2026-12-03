import type { Config } from '@xopcai/xopc/config/schema.js';
import { resolveRoute } from '@xopcai/xopc/routing/index.js';

export type WeixinRoutingContext = {
  accountId: string;
  senderId: string;
};

/** Resolve a direct-message session key through the shared channel binding rules. */
export function generateWeixinConversationIdWithRouting(
  context: WeixinRoutingContext,
  config: Config,
): string {
  // Always keep Weixin DMs isolated from other channels and from CLI 'main' sessions.
  const dmScope =
    config.session?.dmScope === 'per-channel-peer' ? 'per-channel-peer' : ('per-account-channel-peer' as const);
  return resolveRoute({
    config: { ...config, session: { ...config.session, dmScope } },
    channel: 'weixin',
    accountId: context.accountId,
    peerKind: 'dm',
    peerId: context.senderId,
  }).conversationId;
}
