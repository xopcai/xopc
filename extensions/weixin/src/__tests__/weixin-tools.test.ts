import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelOutboundAdapter } from '@xopcai/xopc/channels/plugin-types.js';

vi.mock('../outbound-targets.js', () => ({
  listDeliverableWeixinTargets: vi.fn(() => [{ accountId: 'default', chatId: 'peer1@im.wechat' }]),
  inspectWeixinChannelState: vi.fn(() => ({
    enabled: true,
    accountCount: 1,
    configuredAccountCount: 1,
    hasCredential: true,
    dmPolicy: 'pairing',
    deliverableRecipientCount: 1,
  })),
}));

import { createWeixinAgentTools } from '../tools/weixin-tools.js';
import { weixinObservedCache } from '../messaging/observed-cache.js';

describe('Weixin AgentTools', () => {
  afterEach(() => {
    weixinObservedCache.clear();
  });

  it('executes list targets, send message, read observed, and account status tools', async () => {
    const fakeOutbound: ChannelOutboundAdapter = {
      deliveryMode: 'direct',
      sendText: vi.fn(async (ctx) => ({
        channel: 'weixin',
        chatId: ctx.to,
        messageId: 'wx-1',
        success: true,
      })),
    };

    weixinObservedCache.record({
      accountId: 'default',
      chatId: 'peer1@im.wechat',
      senderId: 'peer1@im.wechat',
      messageId: 'in-1',
      text: 'Hello Weixin',
      timestamp: Date.now(),
    });

    const tools = createWeixinAgentTools({
      getConfig: () => ({}) as Config,
      getOutbound: () => fakeOutbound,
    });
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.size).toBe(4);

    const targetsRes = await byName.get('weixin_list_targets')!.execute('w1', {}, undefined, undefined);
    expect((targetsRes.details as any).targets).toEqual([{ accountId: 'default', chatId: 'peer1@im.wechat' }]);

    const sendRes = await byName
      .get('weixin_send_message')!
      .execute('w2', { to: 'peer1@im.wechat', text: 'Ping!' }, undefined, undefined);
    expect((sendRes.details as any).messageId).toBe('wx-1');

    const obsRes = await byName
      .get('weixin_read_observed_messages')!
      .execute('w3', { chatId: 'peer1@im.wechat' }, undefined, undefined);
    expect((obsRes.details as any).messages[0].text).toBe('Hello Weixin');

    const statusRes = await byName.get('weixin_account_status')!.execute('w4', {}, undefined, undefined);
    expect((statusRes.details as any)).toMatchObject({
      ok: true,
      enabled: true,
      deliverableRecipientCount: 1,
    });
  });
});
