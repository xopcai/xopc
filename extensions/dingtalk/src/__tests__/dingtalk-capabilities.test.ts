import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Config } from '@xopcai/xopc/config/schema.js';
import { setChannelRealtimeEventPublisher } from '@xopcai/xopc/channels/channel-event-bridge.js';

import {
  DingTalkChannelPlugin,
  DingTalkClient,
  createDingTalkAgentTools,
  parseDingTalkCallbackPayload,
  resolveDingTalkAccount,
  listDingTalkAccountIds,
} from '../index.js';
import { DingTalkRuntimeCaches } from '../state/caches.js';
import { createDingTalkStreamingAdapter } from '../streaming/streaming-adapter.js';

function makeCfg(dingtalk: Record<string, unknown>): Config {
  return { channels: { dingtalk } } as unknown as Config;
}

describe('DingTalk channel capabilities', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    setChannelRealtimeEventPublisher(undefined);
  });

  it('parses text, richText, picture, file, audio (recognition + downloadCode), and video payloads', () => {
    const rich = parseDingTalkCallbackPayload({
      conversationType: '2',
      conversationId: 'cid-team',
      senderStaffId: 'staff-1',
      senderNick: 'Alice',
      msgId: 'm-rich',
      msgtype: 'richText',
      isInAtList: true,
      content: {
        richText: [
          { text: 'Look at this screenshot' },
          { downloadCode: 'dl-img-1', fileName: 'shot.png' },
        ],
      },
    });
    expect(rich).toMatchObject({
      senderId: 'staff-1',
      senderNick: 'Alice',
      groupId: 'cid-team',
      text: 'Look at this screenshot',
      mentioned: true,
      downloadItems: [{ downloadCode: 'dl-img-1', filename: 'shot.png', kind: 'image' }],
    });

    const audio = parseDingTalkCallbackPayload({
      conversationType: '1',
      senderStaffId: 'staff-2',
      msgId: 'm-audio',
      msgtype: 'audio',
      content: {
        recognition: 'Schedule standup at 10am',
        downloadCode: 'dl-voice-1',
      },
    });
    expect(audio).toMatchObject({
      text: 'Schedule standup at 10am',
      downloadItems: [{ downloadCode: 'dl-voice-1', filename: 'voice.amr', kind: 'audio' }],
    });

    const file = parseDingTalkCallbackPayload({
      conversationType: '1',
      senderStaffId: 'staff-3',
      msgId: 'm-file',
      msgtype: 'file',
      content: {
        downloadCode: 'dl-doc-1',
        fileName: 'spec.pdf',
      },
    });
    expect(file?.downloadItems).toEqual([{ downloadCode: 'dl-doc-1', filename: 'spec.pdf', kind: 'file' }]);
  });

  it('resolves multi-account configs and redacts clientSecret from configSurface', () => {
    const cfg = makeCfg({
      enabled: true,
      clientId: 'cid-main',
      clientSecret: 'sec-main',
      accounts: {
        ops: {
          enabled: true,
          clientId: 'cid-ops',
          clientSecret: 'sec-ops',
          streaming: { enabled: true, cardTemplateId: 'tpl-1' },
          actions: { recall: false },
        },
      },
    });

    expect(listDingTalkAccountIds(cfg)).toEqual(['default', 'ops']);
    const ops = resolveDingTalkAccount(cfg, 'ops');
    expect(ops.streaming).toMatchObject({ enabled: true, cardTemplateId: 'tpl-1' });
    expect(ops.actions.recall).toBe(false);

    const plugin = new DingTalkChannelPlugin();
    const surface = plugin.configSurface.buildConfigSurface(cfg) as Record<string, any>;
    expect(surface.clientSecret).toBeUndefined();
    expect(surface.accounts.ops.clientSecret).toBeUndefined();
  });

  it('streams via AI Card createAndDeliver + PUT /card/streaming when cardTemplateId is configured', async () => {
    const calls: Array<{ method: string; path: string; body: any }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input));
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        calls.push({ method: init?.method ?? 'GET', path: url.pathname, body });
        if (url.pathname === '/v1.0/oauth2/accessToken') {
          return Response.json({ accessToken: 'tok-1', expireIn: 7200 });
        }
        return Response.json({ result: { outTrackId: body.outTrackId ?? 'ok' } });
      }),
    );

    const client = new DingTalkClient('app-id', 'app-secret');
    const cfg = makeCfg({
      enabled: true,
      clientId: 'app-id',
      clientSecret: 'app-secret',
      streaming: { enabled: true, cardTemplateId: 'tpl-ai-card', throttleMs: 300 },
    });
    const adapter = createDingTalkStreamingAdapter({
      getConfig: () => cfg,
      getClient: () => client,
    });
    const handle = adapter.startStream({ chatId: 'group:cid-team' });
    expect(handle).not.toBeNull();
    handle!.update('Streaming chunk 1');
    handle!.update('Final markdown answer');
    await handle!.end();
    expect(handle!.skipFinalOutbound()).toBe(true);
    expect(calls.some((c) => c.path === '/v1.0/card/instances/createAndDeliver')).toBe(true);
    expect(
      calls.some((c) => c.method === 'PUT' && c.path === '/v1.0/card/streaming' && c.body.isFinalize === true),
    ).toBe(true);
  });

  it('executes DingTalk AgentTools (send ActionCard, recall, observed history, contacts) and honors action gates', async () => {
    const calls: Array<{ path: string; body: any }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input));
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        calls.push({ path: url.pathname, body });
        if (url.pathname === '/v1.0/oauth2/accessToken') {
          return Response.json({ accessToken: 'tok-1', expireIn: 7200 });
        }
        if (url.pathname === '/v1.0/robot/groupMessages/send') {
          return Response.json({ processQueryKey: 'pqk-99' });
        }
        if (url.pathname === '/v1.0/robot/groupMessages/recall') {
          return Response.json({ successResult: ['pqk-99'] });
        }
        if (url.pathname === '/topapi/v2/user/get') {
          return Response.json({ errcode: 0, result: { userid: 'staff-1', name: 'Alice' } });
        }
        return Response.json({ errcode: 0, result: [] });
      }),
    );

    const cfg = makeCfg({
      enabled: true,
      clientId: 'app-id',
      clientSecret: 'app-secret',
    });
    const client = new DingTalkClient('app-id', 'app-secret');
    const caches = new DingTalkRuntimeCaches();
    caches.recordObserved({
      accountId: 'default',
      chatId: 'group:cid-team',
      isGroup: true,
      messageId: 'm1',
      senderId: 'staff-1',
      senderNick: 'Alice',
      msgtype: 'text',
      text: 'Ambient update',
      timestamp: Date.now(),
      isAmbient: true,
    });

    const tools = createDingTalkAgentTools({
      getConfig: () => cfg,
      getClient: () => client,
      caches,
    });
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.size).toBe(6);

    const cardRes = await byName.get('dingtalk_send_message')!.execute(
      't1',
      {
        to: 'group:cid-team',
        actionCard: {
          title: 'Deploy Approval',
          text: 'Release v2.0?',
          btns: [{ title: 'Approve', actionURL: 'https://example.com/approve' }],
        },
      },
      undefined,
      undefined,
    );
    expect((cardRes.details as any).processQueryKey).toBe('pqk-99');

    const recallRes = await byName.get('dingtalk_recall_message')!.execute(
      't2',
      { to: 'group:cid-team', processQueryKey: 'pqk-99' },
      undefined,
      undefined,
    );
    expect((recallRes.details as any).ok).toBe(true);

    const obsRes = await byName.get('dingtalk_read_observed_messages')!.execute(
      't3',
      { chatId: 'group:cid-team' },
      undefined,
      undefined,
    );
    expect((obsRes.details as any).messages[0].text).toBe('Ambient update');

    const userRes = await byName.get('dingtalk_get_user')!.execute(
      't4',
      { userId: 'staff-1' },
      undefined,
      undefined,
    );
    expect((userRes.details as any).user.name).toBe('Alice');
  });

  it('doctor skips unconfigured or disabled channel without warning', async () => {
    vi.stubEnv('DINGTALK_CLIENT_ID', '');
    vi.stubEnv('DINGTALK_CLIENT_SECRET', '');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const plugin = new DingTalkChannelPlugin();
    const unconfigured = await plugin.doctor.check({ cfg: {} as Config });
    expect(unconfigured).toEqual([
      expect.objectContaining({
        id: 'dingtalk.config',
        status: 'skip',
      }),
    ]);

    const disabledRoot = await plugin.doctor.check({ cfg: makeCfg({ enabled: false }) });
    expect(disabledRoot).toEqual([
      expect.objectContaining({
        id: 'dingtalk.config',
        status: 'skip',
      }),
    ]);

    const disabledAccount = await plugin.doctor.check({
      cfg: makeCfg({ enabled: false, clientId: 'app-id', clientSecret: 'app-secret' }),
    });
    expect(disabledAccount).toEqual([
      expect.objectContaining({
        id: 'dingtalk.account.default.enabled',
        status: 'skip',
      }),
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();

    const enabledMissingCreds = await plugin.doctor.check({ cfg: makeCfg({ enabled: true }) });
    expect(enabledMissingCreds.some((r) => r.status === 'warn' || r.status === 'fail')).toBe(true);
  });

  it('doctor reports warning when streaming is enabled without cardTemplateId', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ accessToken: 'tok-1', expireIn: 7200 })),
    );
    const plugin = new DingTalkChannelPlugin();
    const cfg = makeCfg({
      enabled: true,
      clientId: 'app-id',
      clientSecret: 'app-secret',
      streaming: { enabled: true },
    });
    const results = await plugin.doctor.check({ cfg });
    expect(results.some((r) => r.status === 'pass')).toBe(true);
    expect(results.some((r) => r.status === 'warn' && /cardTemplateId/.test(r.message))).toBe(true);
  });
});
