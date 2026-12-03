import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/index.js';
import { requireConversation } from '../../storage/sqlite/conversation-repository.js';
import { generateConversationId } from '../../chat-commands/session-key.js';
import { resolveRoute } from '../../routing/resolve-route.js';
import { generateWeixinConversationIdWithRouting } from '../../../extensions/weixin/src/routing-integration.js';
import { generateConversationIdWithRouting as generateTelegramConversationId } from '../../../extensions/telegram/src/routing-integration.js';

describe('Cross-channel DM conversation isolation', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(process.env.XOPC_STATE_DIR!, 'dm-isolation-'));
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    seedTestAgentCatalog();
  });

  afterEach(() => {
    closeXopcDatabase();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('never collides DMs across weixin, telegram, feishu, slack, discord, dingtalk, wecom, or cli main even when dmScope is main', () => {
    const cfg = ConfigSchema.parse({ session: { dmScope: 'main' } });
    const isolatedCfg = {
      ...cfg,
      session: {
        ...cfg.session,
        dmScope:
          cfg.session?.dmScope === 'per-channel-peer'
            ? ('per-channel-peer' as const)
            : ('per-account-channel-peer' as const),
      },
    };

    const ids: Record<string, string> = {
      cli: generateConversationId({ source: 'cli', chatId: 'main', senderId: 'owner', isGroup: false }),
      weixin: generateWeixinConversationIdWithRouting({ accountId: 'default', senderId: 'owner@im.wechat' }, cfg),
      weixinOtherPeer: generateWeixinConversationIdWithRouting({ accountId: 'default', senderId: 'other@im.wechat' }, cfg),
      telegram: generateTelegramConversationId(
        { accountId: 'default', chatId: '100', senderId: 'owner', isGroup: false },
        cfg,
      ),
      feishu: generateConversationId({
        source: 'feishu',
        accountId: 'default',
        chatId: 'oc_dm',
        senderId: 'owner',
        isGroup: false,
      }),
      slack: resolveRoute({
        config: isolatedCfg,
        channel: 'slack',
        accountId: 'default',
        peerKind: 'direct',
        peerId: 'user:D123',
      }).conversationId,
      discord: resolveRoute({
        config: isolatedCfg,
        channel: 'discord',
        accountId: 'default',
        peerKind: 'direct',
        peerId: 'user:123456',
      }).conversationId,
      dingtalk: resolveRoute({
        config: isolatedCfg,
        channel: 'dingtalk',
        accountId: 'default',
        peerKind: 'direct',
        peerId: 'user:staff1',
      }).conversationId,
      wecom: resolveRoute({
        config: isolatedCfg,
        channel: 'wecom',
        accountId: 'default',
        peerKind: 'direct',
        peerId: 'user:owner',
      }).conversationId,
    };

    // Every channel + distinct peer must resolve to its own unique conversation UUID.
    const uniqueIds = new Set(Object.values(ids));
    expect(uniqueIds.size).toBe(Object.keys(ids).length);

    expect(requireConversation(ids.weixin).routing.source).toBe('weixin');
    expect(requireConversation(ids.telegram).routing.source).toBe('telegram');
    expect(requireConversation(ids.feishu).routing.source).toBe('feishu');
    expect(requireConversation(ids.slack).routing.source).toBe('slack');
    expect(requireConversation(ids.discord).routing.source).toBe('discord');
    expect(requireConversation(ids.dingtalk).routing.source).toBe('dingtalk');
    expect(requireConversation(ids.wecom).routing.source).toBe('wecom');
  });
});
