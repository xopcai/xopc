import { describe, expect, it, vi } from 'vitest';

import type { Config } from '../../config/schema.js';
import { MessageBus } from '../../infra/bus/index.js';
import type { ChannelPlugin } from '../plugin-types.js';
import { ChannelManager } from '../manager.js';

function minimalConfig(): Config {
  return {
    channels: {
      telegram: { enabled: true, accounts: { a: { accountId: 'a', enabled: true, botToken: 't' } } },
    },
  } as unknown as Config;
}

describe('ChannelManager deferred connect', () => {
  it('skips start for deferred ids then startDeferredConnects runs them', async () => {
    const bus = new MessageBus();
    const cfg = minimalConfig();
    const manager = new ChannelManager(cfg, bus);

    const startSpy = vi.fn().mockResolvedValue(undefined);
    const initSpy = vi.fn().mockResolvedValue(undefined);

    const plugin: ChannelPlugin = {
      id: 'telegram',
      meta: {
        id: 'telegram',
        label: 'T',
        selectionLabel: 'T',
        docsPath: '/x',
        blurb: 'x',
        deferConnectUntilAfterListen: true,
      },
      capabilities: {
        chatTypes: ['direct'],
        reactions: false,
        threads: false,
        media: false,
        nativeCommands: false,
        blockStreaming: false,
      },
      config: {
        listAccountIds: () => ['a'],
        resolveAccount: () => ({ accountId: 'a', enabled: true, botToken: 't' }),
      },
      init: initSpy,
      start: startSpy,
      stop: vi.fn().mockResolvedValue(undefined),
    };

    manager.registerPlugin(plugin);
    await manager.initialize();
    await manager.start({ deferConnectPluginIds: new Set(['telegram']) });

    expect(startSpy).not.toHaveBeenCalled();
    expect(manager.getConnectingChannels()).toContain('telegram');

    await manager.startDeferredConnects();
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(manager.getConnectingChannels()).not.toContain('telegram');
  });

  it('updateConfig isolates plugin errors and updates remaining plugins', async () => {
    const bus = new MessageBus();
    const cfg = {
      channels: {
        broken: { enabled: true },
        healthy: { enabled: true },
      },
    } as unknown as Config;
    const manager = new ChannelManager(cfg, bus);

    const healthyUpdated = vi.fn().mockResolvedValue(undefined);
    const makePlugin = (id: string, onConfigUpdated: ChannelPlugin['onConfigUpdated']): ChannelPlugin => ({
      id,
      meta: { id, label: id, selectionLabel: id, docsPath: `/${id}`, blurb: id },
      capabilities: {
        chatTypes: ['direct'],
        reactions: false,
        threads: false,
        media: false,
        nativeCommands: false,
        blockStreaming: false,
      },
      config: {
        listAccountIds: () => ['default'],
        resolveAccount: () => ({ accountId: 'default', enabled: true }),
      },
      init: vi.fn().mockResolvedValue(undefined),
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      onConfigUpdated,
    });

    manager.registerPlugin(makePlugin('broken', vi.fn().mockRejectedValue(new Error('boom'))));
    manager.registerPlugin(makePlugin('healthy', healthyUpdated));
    await manager.initialize();

    await expect(manager.updateConfig(cfg)).resolves.toBeUndefined();
    expect(healthyUpdated).toHaveBeenCalledTimes(1);
  });
});
