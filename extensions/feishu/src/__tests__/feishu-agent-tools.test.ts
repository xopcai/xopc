import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelOutboundAdapter } from '@xopcai/xopc/channels/plugin-types.js';

const mockApi = vi.hoisted(() => ({
  auth: {
    tenantAccessToken: {
      internal: vi.fn(async () => ({ data: { tenant_access_token: 't-tok' } })),
    },
  },
  im: {
    message: {
      get: vi.fn(async () => ({ data: { message_id: 'om_1', content: '{"text":"hi"}' } })),
    },
    v1: {
      chat: {
        list: vi.fn(async () => ({ data: { items: [{ chat_id: 'oc_team', name: 'Engineering' }] } })),
      },
    },
  },
  contact: {
    user: {
      get: vi.fn(async () => ({ data: { user: { name: 'Bob', open_id: 'ou_bob' } } })),
    },
  },
  drive: {
    v1: {
      file: {
        list: vi.fn(async () => ({ data: { files: [{ token: 'doc1', name: 'RFC.docx' }] } })),
      },
    },
  },
  wiki: {
    v2: {
      space: {
        list: vi.fn(async () => ({ data: { items: [{ space_id: 'sp1', name: 'Handbook' }] } })),
      },
    },
  },
  bitable: {
    v1: {
      app: {
        list: vi.fn(async () => ({ data: { items: [{ app_token: 'bt1', name: 'Roadmap' }] } })),
      },
    },
  },
}));

vi.mock('../transport/client/client.js', () => ({
  createFeishuClient: () => ({ api: mockApi }),
}));

import { createFeishuAgentTools } from '../tools/feishu-agent-tools.js';
import { feishuObservedCache } from '../state/observed-cache.js';

describe('Feishu AgentTools', () => {
  afterEach(() => {
    feishuObservedCache.clear();
  });

  it('executes chat list, message read/send, user lookup, workspace resources, and whoami', async () => {
    const cfg = {
      channels: {
        feishu: {
          enabled: true,
          accounts: {
            default: {
              enabled: true,
              appId: 'cli_test',
              appSecret: 'sec_test',
            },
          },
        },
      },
    } as unknown as Config;

    const fakeOutbound: ChannelOutboundAdapter = {
      deliveryMode: 'direct',
      sendText: vi.fn(async (ctx) => ({
        channel: 'feishu',
        chatId: ctx.to,
        messageId: 'om_sent_1',
        success: true,
      })),
    };

    feishuObservedCache.record({
      accountId: 'default',
      chatId: 'oc_team',
      messageId: 'om_obs',
      senderId: 'ou_bob',
      text: 'Observed Feishu message',
      timestamp: Date.now(),
    });

    const tools = createFeishuAgentTools({
      getConfig: () => cfg,
      getOutbound: () => fakeOutbound,
    });
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.size).toBe(7);

    const chatsRes = await byName.get('feishu_list_chats')!.execute('f1', {}, undefined, undefined);
    expect((chatsRes.details as any).count).toBe(1);

    const obsRes = await byName
      .get('feishu_read_messages')!
      .execute('f2', { chatId: 'oc_team' }, undefined, undefined);
    expect((obsRes.details as any).messages[0].text).toBe('Observed Feishu message');

    const msgRes = await byName
      .get('feishu_read_messages')!
      .execute('f3', { messageId: 'om_1' }, undefined, undefined);
    expect((msgRes.details as any).message.message_id).toBe('om_1');

    const sendRes = await byName
      .get('feishu_send_message')!
      .execute('f4', { to: 'oc_team', text: 'Deploy complete' }, undefined, undefined);
    expect((sendRes.details as any).messageId).toBe('om_sent_1');

    const userRes = await byName
      .get('feishu_get_user')!
      .execute('f5', { userId: 'ou_bob' }, undefined, undefined);
    expect((userRes.details as any).user.name).toBe('Bob');

    const driveRes = await byName
      .get('feishu_list_workspace_resources')!
      .execute('f6', { kind: 'drive' }, undefined, undefined);
    expect((driveRes.details as any).items[0].name).toBe('RFC.docx');

    const whoRes = await byName.get('feishu_whoami')!.execute('f7', {}, undefined, undefined);
    expect((whoRes.details as any).tenantAccessToken).toBe(true);
  });
});
