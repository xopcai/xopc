import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ExtensionApiImpl } from '../api.js';
import { ExtensionRegistryImpl } from '../extension-registry-impl.js';
import { normalizeExtensionManifest } from '../normalize-manifest.js';
import type { Config } from '../../config/config-surface.js';

const BUNDLED_CHANNELS = [
  { dir: 'telegram', importEntry: () => import('../../../extensions/telegram/src/index.js') },
  { dir: 'feishu', importEntry: () => import('../../../extensions/feishu/src/index.js') },
  { dir: 'weixin', importEntry: () => import('../../../extensions/weixin/src/index.js') },
  { dir: 'slack', importEntry: () => import('../../../extensions/slack/src/index.js') },
  { dir: 'discord', importEntry: () => import('../../../extensions/discord/src/index.js') },
  { dir: 'dingtalk', importEntry: () => import('../../../extensions/dingtalk/src/index.js') },
  { dir: 'wecom', importEntry: () => import('../../../extensions/wecom/src/index.js') },
] as const;

describe('Bundled channel extension manifest contracts', () => {
  it.each(BUNDLED_CHANNELS)(
    '$dir registers its channel and tools cleanly against xopc.extension.json contracts',
    async ({ dir, importEntry }) => {
      const extDir = join(process.cwd(), 'extensions', dir);
      const rawManifest = JSON.parse(readFileSync(join(extDir, 'xopc.extension.json'), 'utf8'));
      const manifest = normalizeExtensionManifest(rawManifest);

      const registry = new ExtensionRegistryImpl();
      const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
      const api = new ExtensionApiImpl(
        manifest.id,
        manifest.name,
        manifest.version,
        extDir,
        {} as Config,
        {},
        logger,
        (p) => p,
        registry,
        manifest.contracts ?? {},
      );

      const mod = await importEntry();
      await mod.default.register(api);

      const registeredTools = [...api._getTools().keys()];
      expect(registeredTools.length).toBeGreaterThan(0);
      expect(manifest.contracts?.tools).toBeDefined();
      for (const toolName of registeredTools) {
        expect(manifest.contracts?.tools).toContain(toolName);
      }

      for (const plugin of registry.channelPlugins) {
        if (!plugin.doctor?.check) continue;
        const emptyResults = await plugin.doctor.check({ cfg: {} as Config });
        expect(
          emptyResults.filter((r) => r.status === 'warn' || r.status === 'fail'),
          `${plugin.id} doctor should not warn or fail when unconfigured`,
        ).toEqual([]);

        const disabledResults = await plugin.doctor.check({
          cfg: { channels: { [plugin.id]: { enabled: false } } } as unknown as Config,
        });
        expect(
          disabledResults.filter((r) => r.status === 'warn' || r.status === 'fail'),
          `${plugin.id} doctor should not warn or fail when disabled`,
        ).toEqual([]);
      }

      api._cleanup();
    },
  );
});
