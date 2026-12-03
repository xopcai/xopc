import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../config/schema.js';
import { ManifestRegistry } from '../../../extensions/manifest-registry.js';
import type { ExtensionMetadataSnapshot } from '../../../extensions/extension-metadata-snapshot.js';
import { normalizeExtensionManifest } from '../../../extensions/normalize-manifest.js';

import {
  buildChannelCatalogFromSnapshot,
  getChannelSetupStatus,
  isChannelConfigured,
} from '../channel-catalog-service.js';

describe('channel catalog service', () => {
  function snapshotWithManifest(manifest: ReturnType<typeof normalizeExtensionManifest>): ExtensionMetadataSnapshot {
    const registry = new ManifestRegistry();
    registry.addEntry({
      id: manifest.id,
      manifest,
      source: 'workspace',
      path: '/tmp/demo',
    });
    return {
      discovered: [],
      manifestRegistry: registry,
    };
  }

  it('builds channel catalog entries from extension manifest contributions', () => {
    const manifest = normalizeExtensionManifest({
      id: 'demo-channel-extension',
      name: 'Demo Channel Extension',
      kind: 'channel',
      channels: ['demo'],
      channelContributions: {
        demo: {
          label: 'Demo',
          description: 'Demo channel',
          docsPath: '/channels/demo',
          order: 42,
          configPath: 'channels.demo',
          capabilities: { pairing: true },
          configSchema: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
            },
          },
          uiHints: {
            token: { sensitive: true },
          },
          actions: {
            'doctor.run': { label: 'Run doctor', result: 'diagnostics' },
          },
        },
      },
    });
    const catalog = buildChannelCatalogFromSnapshot(snapshotWithManifest(manifest));

    expect(catalog.entries).toHaveLength(1);
    expect(catalog.byId.get('demo')).toMatchObject({
      id: 'demo',
      extensionId: 'demo-channel-extension',
      label: 'Demo',
      configPath: 'channels.demo',
      capabilities: { pairing: true },
    });
  });

  it('requires Feishu app credentials to mark the channel configured', () => {
    expect(isChannelConfigured({ channels: { feishu: { enabled: true } } } as any, 'feishu')).toBe(false);
    expect(isChannelConfigured({ channels: { feishu: { enabled: true, appId: 'app', appSecret: 'secret' } } } as any, 'feishu')).toBe(true);
    expect(isChannelConfigured({ channels: { feishu: { enabled: true, accounts: { default: { appId: 'app', appSecret: 'secret' } } } } } as any, 'feishu')).toBe(true);
  });

  it('uses contribution configPath when checking Feishu/Lark setup', () => {
    const manifest = normalizeExtensionManifest({
      id: 'feishu-channel-extension',
      name: 'Feishu Channel Extension',
      kind: 'channel',
      channels: ['lark'],
      channelContributions: {
        lark: {
          label: 'Feishu/Lark',
          configPath: 'channels.feishu',
          configSchema: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
              appId: { type: 'string' },
              appSecret: { type: 'string' },
            },
          },
        },
      },
    });
    const entry = buildChannelCatalogFromSnapshot(snapshotWithManifest(manifest)).byId.get('lark');

    expect(getChannelSetupStatus({
      channels: { feishu: { enabled: false, appId: 'app', appSecret: 'secret' } },
    } as any, 'lark', entry)).toMatchObject({
      enabled: false,
      ready: true,
      state: 'disabled',
      issues: [],
    });
  });

  it('reports enabled channels with missing setup as not ready', () => {
    const telegram = getChannelSetupStatus({ channels: { telegram: { enabled: true } } } as any, 'telegram');
    expect(telegram).toMatchObject({
      enabled: true,
      ready: false,
      state: 'needs_setup',
      issues: [{ code: 'telegram.missing_credential', fieldPath: 'accounts.default.botToken' }],
    });

    const prevStateDir = process.env.XOPC_STATE_DIR;
    const stateDir = mkdtempSync(join(tmpdir(), 'xopc-empty-weixin-state-'));
    try {
      process.env.XOPC_STATE_DIR = stateDir;
      const weixin = getChannelSetupStatus({ channels: { weixin: { enabled: true } } } as any, 'weixin');
      expect(weixin).toMatchObject({
        enabled: true,
        ready: false,
        state: 'needs_setup',
        issues: [{ code: 'weixin.missing_account', fieldPath: 'accounts' }],
      });
    } finally {
      if (prevStateDir === undefined) {
        delete process.env.XOPC_STATE_DIR;
      } else {
        process.env.XOPC_STATE_DIR = prevStateDir;
      }
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('marks Weixin ready when login state exists on disk', () => {
    const prevStateDir = process.env.XOPC_STATE_DIR;
    const stateDir = mkdtempSync(join(tmpdir(), 'xopc-weixin-state-'));
    try {
      process.env.XOPC_STATE_DIR = stateDir;
      const weixinDir = join(stateDir, 'weixin');
      const accountsDir = join(weixinDir, 'accounts');
      mkdirSync(accountsDir, { recursive: true });
      writeFileSync(join(weixinDir, 'accounts.json'), JSON.stringify(['default'], null, 2));
      writeFileSync(join(accountsDir, 'default.json'), JSON.stringify({ token: 'token' }, null, 2));

      expect(getChannelSetupStatus({ channels: { weixin: { enabled: true } } } as any, 'weixin')).toMatchObject({
        enabled: true,
        ready: true,
        state: 'ready',
        issues: [],
      });
      expect(getChannelSetupStatus({ channels: { weixin: { enabled: false } } } as any, 'weixin')).toMatchObject({
        enabled: false,
        ready: true,
        state: 'disabled',
        issues: [],
      });
      expect(getChannelSetupStatus({ channels: {} } as any, 'weixin')).toMatchObject({
        enabled: false,
        ready: true,
        state: 'disabled',
        issues: [],
      });
    } finally {
      if (prevStateDir === undefined) {
        delete process.env.XOPC_STATE_DIR;
      } else {
        process.env.XOPC_STATE_DIR = prevStateDir;
      }
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('validates Telegram token files like the runtime loader', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'xopc-telegram-token-'));
    try {
      const tokenFile = join(tempDir, 'bot-token.txt');
      writeFileSync(tokenFile, '123:abc\n');

      expect(getChannelSetupStatus({
        channels: {
          telegram: {
            enabled: true,
            accounts: { default: { tokenFile } },
          },
        },
      } as any, 'telegram')).toMatchObject({
        enabled: true,
        ready: true,
        state: 'ready',
        issues: [],
      });

      expect(getChannelSetupStatus({
        channels: {
          telegram: {
            enabled: true,
            accounts: { default: { tokenFile: join(tempDir, 'missing.txt') } },
          },
        },
      } as any, 'telegram')).toMatchObject({
        enabled: true,
        ready: false,
        state: 'needs_setup',
        issues: [{ code: 'telegram.missing_credential' }],
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('uses channel schema required fields for generic setup readiness', () => {
    const manifest = normalizeExtensionManifest({
      id: 'demo-channel-extension',
      name: 'Demo Channel Extension',
      kind: 'channel',
      channels: ['demo'],
      channelContributions: {
        demo: {
          label: 'Demo',
          configSchema: {
            type: 'object',
            required: ['apiKey'],
            properties: {
              enabled: { type: 'boolean' },
              apiKey: { type: 'string', title: 'API key' },
            },
          },
        },
      },
    });
    const entry = buildChannelCatalogFromSnapshot(snapshotWithManifest(manifest)).byId.get('demo');

    expect(getChannelSetupStatus({ channels: { demo: { enabled: true } } } as any, 'demo', entry)).toMatchObject({
      enabled: true,
      ready: false,
      state: 'needs_setup',
      issues: [{ code: 'config.missing_required', fieldPath: 'apiKey' }],
    });
    expect(getChannelSetupStatus({ channels: { demo: { enabled: true, apiKey: 'secret' } } } as any, 'demo', entry)).toMatchObject({
      enabled: true,
      ready: true,
      state: 'ready',
      issues: [],
    });
  });

  it('recognizes the credentials for a named Slack HTTP account', () => {
    const config = ConfigSchema.parse({ channels: { slack: { enabled: true, accounts: {
      work: { mode: 'http', botToken: 'xoxb-fixture', signingSecret: 'fixture-signing-secret' },
    } } } });
    expect(getChannelSetupStatus(config, 'slack')).toMatchObject({ enabled: true, ready: true });
  });

  it('recognizes environment credentials for the default WeCom account', () => {
    vi.stubEnv('WECOM_BOT_ID', 'fixture-bot');
    vi.stubEnv('WECOM_SECRET', 'fixture-secret');
    try {
      const config = ConfigSchema.parse({ channels: { wecom: { enabled: true } } });
      expect(getChannelSetupStatus(config, 'wecom')).toMatchObject({ enabled: true, ready: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('localizes channel contribution metadata from manifest i18n', () => {
    const manifest = normalizeExtensionManifest({
      id: 'demo-channel-extension',
      name: 'Demo Channel Extension',
      kind: 'channel',
      channels: ['demo'],
      channelContributions: {
        demo: {
          label: 'Demo',
          description: 'Demo channel',
          configSchema: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean', title: 'Enabled' },
              token: { type: 'string', title: 'Token', description: 'Bot token' },
            },
          },
          uiHints: {
            token: { help: 'Token help', sensitive: true },
          },
          actions: {
            'setup.start': { label: 'Set up', result: 'qr' },
          },
          i18n: {
            zh_CN: {
              label: '演示',
              description: '演示通道',
              configSchema: {
                properties: {
                  enabled: { title: '启用' },
                  token: { title: '令牌' },
                },
              },
              uiHints: {
                token: { help: '令牌说明' },
              },
              actions: {
                'setup.start': { label: '配置' },
              },
            },
          },
        },
      },
    });

    const entry = buildChannelCatalogFromSnapshot(snapshotWithManifest(manifest), { locale: 'zh-CN' }).entries[0];

    expect(entry).toMatchObject({ label: '演示', description: '演示通道' });
    expect(entry.configSchema).toMatchObject({
      properties: {
        enabled: { type: 'boolean', title: '启用' },
        token: { type: 'string', title: '令牌', description: 'Bot token' },
      },
    });
    expect(entry.uiHints.token).toMatchObject({ help: '令牌说明', sensitive: true });
    expect(entry.actions['setup.start']).toMatchObject({ label: '配置', result: 'qr' });
  });
});
