import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Config } from '@xopcai/xopc/config/schema.js';
import { setChannelRealtimeEventPublisher } from '@xopcai/xopc/channels/channel-event-bridge.js';

import {
  DiscordChannelPlugin,
  createDiscordAgentTools,
  resolveDiscordAccount,
  listDiscordAccountIds,
} from '../index.js';
import { createDiscordStreamingAdapter } from '../streaming/streaming-adapter.js';

function makeCfg(discord: Record<string, unknown>): Config {
  return { channels: { discord } } as unknown as Config;
}

describe('Discord channel capabilities', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setChannelRealtimeEventPublisher(undefined);
  });

  it('resolves multi-account configs and redacts botToken from configSurface', () => {
    const cfg = makeCfg({
      enabled: true,
      botToken: 'root-secret',
      dmPolicy: 'allowlist',
      allowFrom: ['111'],
      accounts: {
        work: {
          enabled: true,
          botToken: 'work-secret',
          streaming: { mode: 'chat', throttleMs: 600 },
          actions: { threads: false },
        },
      },
    });

    expect(listDiscordAccountIds(cfg)).toEqual(['default', 'work']);
    const def = resolveDiscordAccount(cfg, 'default');
    const work = resolveDiscordAccount(cfg, 'work');
    expect(def.configured).toBe(true);
    expect(def.dmPolicy).toBe('allowlist');
    expect(work.botToken).toBe('work-secret');
    expect(work.streaming.mode).toBe('chat');
    expect(work.actions.threads).toBe(false);
    expect(work.actions.messages).toBe(true);

    const plugin = new DiscordChannelPlugin();
    const surface = plugin.configSurface.buildConfigSurface(cfg) as Record<string, any>;
    expect(surface.botToken).toBeUndefined();
    expect(surface.accounts.work.botToken).toBeUndefined();
    expect(surface.accounts.work.enabled).toBe(true);
  });

  it('executes Discord AgentTools (list guilds, read messages, send, manage, threads) and respects action gates', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        if (url.pathname.endsWith('/users/@me/guilds')) {
          return Response.json([{ id: '100000000000000001', name: 'Acme', owner: true }]);
        }
        if (url.pathname.endsWith('/channels/200000000000000002/messages') && method === 'GET') {
          return Response.json([
            {
              id: '300000000000000003',
              content: 'hello world',
              timestamp: '2026-12-01T00:00:00Z',
              author: { id: '400000000000000004', username: 'alice' },
            },
          ]);
        }
        if (url.pathname.endsWith('/channels/200000000000000002/messages') && method === 'POST') {
          return Response.json({ id: '500000000000000005', content: body?.content ?? '' });
        }
        if (url.pathname.endsWith('/channels/200000000000000002/threads') && method === 'POST') {
          return Response.json({ id: '600000000000000006', name: body?.name });
        }
        return Response.json({ ok: true });
      }),
    );

    const cfg = makeCfg({
      enabled: true,
      botToken: 'test-token',
      actions: { pins: false },
    });
    const tools = createDiscordAgentTools(() => cfg);
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect(byName.size).toBe(9);

    const guildsRes = await byName.get('discord_list_guilds')!.execute('c1', {}, undefined, undefined);
    expect((guildsRes.details as any).guilds).toHaveLength(1);

    const msgsRes = await byName
      .get('discord_read_messages')!
      .execute('c2', { channelId: '200000000000000002', limit: 5 }, undefined, undefined);
    expect((msgsRes.details as any).messages[0].content).toBe('hello world');

    const sendRes = await byName
      .get('discord_send_message')!
      .execute('c3', { target: '200000000000000002', text: 'Hi from tool' }, undefined, undefined);
    expect((sendRes.details as any).messageId).toBe('500000000000000005');

    const threadRes = await byName
      .get('discord_manage_thread')!
      .execute('c4', { action: 'create', channelId: '200000000000000002', name: 'RFC Discussion' }, undefined, undefined);
    expect((threadRes.details as any).threadId).toBe('600000000000000006');

    await expect(
      byName
        .get('discord_manage_message')!
        .execute('c5', { action: 'pin', channelId: '200000000000000002', messageId: '300000000000000003' }, undefined, undefined),
    ).rejects.toThrow(/disabled/i);
  });

  it('streams draft replies in chat mode via POST then PATCH and skips final outbound', async () => {
    const calls: Array<{ method: string; path: string; body?: any }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        calls.push({ method, path: url.pathname, body });
        return Response.json({ id: '900000000000000009' });
      }),
    );

    const cfg = makeCfg({
      enabled: true,
      botToken: 'test-token',
      streaming: { mode: 'chat', throttleMs: 20 },
    });
    const adapter = createDiscordStreamingAdapter(() => cfg);
    const handle = adapter.startStream({
      chatId: 'group:200000000000000002',
    });
    expect(handle).not.toBeNull();
    handle!.update('Hello');
    await new Promise((r) => setTimeout(r, 40));
    handle!.update('Hello, world!');
    await handle!.end();
    expect(handle!.skipFinalOutbound()).toBe(true);
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/channels/200000000000000002/messages'))).toBe(true);
    expect(calls.some((c) => c.method === 'PATCH' && c.path.endsWith('/messages/900000000000000009'))).toBe(true);
  });

  it('runs doctor check against /users/@me and detects invalid token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Unauthorized', { status: 401 })),
    );
    const plugin = new DiscordChannelPlugin();
    const cfg = makeCfg({ enabled: true, botToken: 'bad-token' });
    const results = await plugin.doctor.check({ cfg });
    expect(results.some((r) => r.status === 'fail')).toBe(true);
  });
});
