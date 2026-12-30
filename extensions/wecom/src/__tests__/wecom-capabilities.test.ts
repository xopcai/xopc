import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Config } from '@xopcai/xopc/config/schema.js';
import { setChannelRealtimeEventPublisher } from '@xopcai/xopc/channels/channel-event-bridge.js';

import {
  WeComChannelPlugin,
  WeComWsClient,
  createWeComAgentTools,
  parseWeComCallbackBody,
  resolveWeComAccount,
  listWeComAccountIds,
} from '../index.js';
import { WeComRuntimeCaches } from '../state/caches.js';
import { createWeComStreamingAdapter } from '../streaming/streaming-adapter.js';

function makeCfg(wecom: Record<string, unknown>): Config {
  return { channels: { wecom } } as unknown as Config;
}

describe('WeCom channel capabilities', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    setChannelRealtimeEventPublisher(undefined);
  });

  it('parses text, mixed (text + image), voice, file, and quote payloads', () => {
    const mixed = parseWeComCallbackBody({
      chattype: 'group',
      chatid: 'grp-1',
      from: { userid: 'u-1' },
      msgid: 'msg-mixed',
      msgtype: 'mixed',
      mixed: {
        msg_item: [
          { msgtype: 'text', text: { content: '@Bot Please review this chart' } },
          { msgtype: 'image', image: { url: 'https://wecom.example.com/chart.png' } },
        ],
      },
      quote: {
        msgtype: 'text',
        text: { content: 'Q4 revenue targets' },
      },
    });
    expect(mixed).toMatchObject({
      senderId: 'u-1',
      groupId: 'grp-1',
      text: 'Please review this chart',
      quoteText: 'Q4 revenue targets',
      mediaItems: [{ url: 'https://wecom.example.com/chart.png', kind: 'image' }],
    });

    const voice = parseWeComCallbackBody({
      chattype: 'single',
      from: { userid: 'u-2' },
      msgid: 'msg-voice',
      msgtype: 'voice',
      voice: { content: 'Create a follow-up task', url: 'https://wecom.example.com/v.amr' },
    });
    expect(voice).toMatchObject({
      text: 'Create a follow-up task',
      mediaItems: [{ url: 'https://wecom.example.com/v.amr', kind: 'audio' }],
    });
  });

  it('resolves multi-account configs and redacts secret from configSurface', () => {
    const cfg = makeCfg({
      enabled: true,
      botId: 'bot-main',
      secret: 'sec-main',
      accounts: {
        support: {
          enabled: true,
          botId: 'bot-support',
          secret: 'sec-support',
          streaming: { enabled: true, throttleMs: 300 },
        },
      },
    });

    expect(listWeComAccountIds(cfg)).toEqual(['default', 'support']);
    const support = resolveWeComAccount(cfg, 'support');
    expect(support.streaming).toEqual({ enabled: true, throttleMs: 300 });

    const plugin = new WeComChannelPlugin();
    const surface = plugin.configSurface.buildConfigSurface(cfg) as Record<string, any>;
    expect(surface.secret).toBeUndefined();
    expect(surface.accounts.support.secret).toBeUndefined();
  });

  it('streams natively using msgtype=stream chunks (finish=false then finish=true) with active req_id', async () => {
    const sent: Array<{ reqId: string; streamId: string; content: string; finish: boolean }> = [];
    const fakeClient = {
      isConnected: () => true,
      sendStreamChunk: vi.fn(async (reqId: string, streamId: string, content: string, finish: boolean) => {
        sent.push({ reqId, streamId, content, finish });
        return reqId;
      }),
    } as unknown as WeComWsClient;

    const caches = new WeComRuntimeCaches();
    caches.rememberReplyId('default', 'group:grp-1', 'req-123');
    const cfg = makeCfg({
      enabled: true,
      botId: 'bot-main',
      secret: 'sec-main',
      streaming: { enabled: true, throttleMs: 200 },
    });

    const adapter = createWeComStreamingAdapter({
      getConfig: () => cfg,
      getClient: () => fakeClient,
      caches,
    });
    const handle = adapter.startStream({ chatId: 'group:grp-1' });
    expect(handle).not.toBeNull();
    handle!.update('Partial reply...');
    handle!.update('Complete final reply');
    await handle!.end();
    expect(handle!.skipFinalOutbound()).toBe(true);
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(sent[0]).toMatchObject({ reqId: 'req-123', content: 'Partial reply...', finish: false });
    expect(sent.at(-1)).toMatchObject({ reqId: 'req-123', content: 'Complete final reply', finish: true });
    expect(caches.getActiveReplyId('default', 'group:grp-1')).toBeUndefined();
  });

  it('executes WeCom AgentTools (send, observed messages, connection status)', async () => {
    const sendMarkdown = vi.fn(async () => 'wecom-msg-1');
    const fakeClient = {
      isConnected: () => true,
      sendMarkdown,
    } as unknown as WeComWsClient;

    const cfg = makeCfg({ enabled: true, botId: 'bot-main', secret: 'sec-main' });
    const caches = new WeComRuntimeCaches();
    caches.recordObserved({
      accountId: 'default',
      chatId: 'user:u-1',
      isGroup: false,
      messageId: 'm-1',
      senderId: 'u-1',
      msgtype: 'text',
      text: 'Hello WeCom',
      timestamp: Date.now(),
    });

    const tools = createWeComAgentTools({
      getConfig: () => cfg,
      getClient: () => fakeClient,
      caches,
    });
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.size).toBe(3);

    const sendRes = await byName
      .get('wecom_send_message')!
      .execute('w1', { to: 'user:u-1', text: 'Hi from tool' }, undefined, undefined);
    expect((sendRes.details as any).messageId).toBe('wecom-msg-1');

    const obsRes = await byName
      .get('wecom_read_observed_messages')!
      .execute('w2', { chatId: 'user:u-1' }, undefined, undefined);
    expect((obsRes.details as any).messages[0].text).toBe('Hello WeCom');

    const statusRes = await byName
      .get('wecom_connection_status')!
      .execute('w3', {}, undefined, undefined);
    expect((statusRes.details as any).accounts[0]).toMatchObject({
      accountId: 'default',
      connected: true,
      streamingEnabled: true,
    });
  });

  it('doctor skips unconfigured or disabled channel without warning', async () => {
    vi.stubEnv('WECOM_BOT_ID', '');
    vi.stubEnv('WECOM_SECRET', '');

    const plugin = new WeComChannelPlugin();
    const unconfigured = await plugin.doctor.check({ cfg: {} as Config });
    expect(unconfigured).toEqual([
      expect.objectContaining({
        id: 'wecom.config',
        status: 'skip',
      }),
    ]);

    const disabledRoot = await plugin.doctor.check({ cfg: makeCfg({ enabled: false }) });
    expect(disabledRoot).toEqual([
      expect.objectContaining({
        id: 'wecom.config',
        status: 'skip',
      }),
    ]);

    const disabledAccount = await plugin.doctor.check({
      cfg: makeCfg({ enabled: false, botId: 'bot-1', secret: 'sec-1' }),
    });
    expect(disabledAccount).toEqual([
      expect.objectContaining({
        id: 'wecom.account.default.enabled',
        status: 'skip',
      }),
    ]);
  });

  it('doctor reports missing credentials as unhealthy', async () => {
    const plugin = new WeComChannelPlugin();
    const results = await plugin.doctor.check({ cfg: makeCfg({ enabled: true }) });
    expect(results.some((r) => r.status === 'warn' || r.status === 'fail')).toBe(true);
  });
});
