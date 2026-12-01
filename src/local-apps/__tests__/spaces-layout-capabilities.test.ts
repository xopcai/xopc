import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assertProviderSchemaBudget,
  providerCatalogSchema,
  providerEndpointDescriptor,
} from '@xopcai/endpoint-tools-protocol';
import type { SpacesLayoutPatch } from '@xopcai/gateway-contract';

import { createXopcUseTool } from '../../agent/tools/xopc-use-tool.js';
import { createProductDispatcher } from '../../capabilities/runtime/product.js';
import { openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { SpacesLayoutStore } from '../layout-store.js';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

function createMockLocalAppService() {
  const layoutStore = new SpacesLayoutStore();
  const emitted: Array<{ event: string; payload: unknown }> = [];
  const apps = [
    {
      id: 'app-1',
      extensionId: 'ext-brief',
      name: 'Morning Brief',
      enabled: true,
      installationState: 'installed',
    },
    {
      id: 'app-2',
      extensionId: 'ext-draft',
      name: 'Draft App',
      enabled: true,
      installationState: 'not_installed',
    },
  ];

  const service = {
    list: () => apps,
    layout: layoutStore,
    patchSpacesLayout: vi.fn((patch: SpacesLayoutPatch) => {
      const updated = layoutStore.patchLayout(patch);
      emitted.push({ event: 'spaces.layout.updated', payload: updated });
      return updated;
    }),
  };

  return { service, emitted };
}

describe('local_apps layout capabilities & mobile_app provider catalog', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-layout-cap-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
  });

  afterEach(() => {
    resetXopcDatabaseSingletonForTest();
    rmSync(tempDir, { recursive: true, force: true });
  });
  it('reads and patches mobile bottom bar layout through xopc_use and emits spaces.layout.updated', async () => {
    const { service, emitted } = createMockLocalAppService();
    const tool = createXopcUseTool({
      getLocalAppService: () => service as never,
      getCurrentAgentId: () => 'main',
    });

    const initial = await tool.execute('call-1', { mode: 'local_app', command: 'layout_get' });
    const initialJson = JSON.parse((initial.content[0] as { text: string }).text);
    expect(initialJson.installedSpaces).toHaveLength(1);
    expect(initialJson.installedSpaces[0].extensionId).toBe('ext-brief');
    expect(initialJson.layout.mobilePins).toEqual([]);

    const dry = await tool.execute('call-2', {
      mode: 'local_app',
      command: 'layout_patch',
      dryRun: true,
      args: { mobilePins: [{ slot: 0, extensionId: 'ext-brief', mode: 'fixed' }] },
    });
    const dryJson = JSON.parse((dry.content[0] as { text: string }).text);
    expect(dryJson.dryRun).toBe(true);
    expect(emitted).toHaveLength(0);

    const patched = await tool.execute('call-3', {
      mode: 'local_app',
      command: 'layout_patch',
      args: {
        mobilePins: [{ slot: 0, extensionId: 'ext-brief', mode: 'fixed' }],
        replacedMobileTabs: ['workbench'],
      },
    });
    const patchedJson = JSON.parse((patched.content[0] as { text: string }).text);
    expect(patchedJson.layout.mobilePins).toEqual([{ slot: 0, extensionId: 'ext-brief', mode: 'fixed' }]);
    expect(patchedJson.layout.replacedMobileTabs).toEqual(['workbench']);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].event).toBe('spaces.layout.updated');

    const reset = await tool.execute('call-4', {
      mode: 'local_app',
      command: 'layout_patch',
      args: { resetMobile: true },
    });
    const resetJson = JSON.parse((reset.content[0] as { text: string }).text);
    expect(resetJson.layout.mobilePins).toEqual([]);
    expect(resetJson.layout.replacedMobileTabs).toEqual([]);
    expect(emitted).toHaveLength(2);
  });

  it('registers layout capabilities on the product dispatcher', () => {
    const { service } = createMockLocalAppService();
    const dispatcher = createProductDispatcher(undefined, {
      getLocalApps: () => service as never,
    });
    const ctx = {
      principalId: 'agent:main',
      surface: 'agent' as const,
      scopes: ['gateway.admin'] as const,
      authorize: () => true,
    };
    expect(dispatcher.describe('xopc.local_apps.layout_get', ctx).effect).toBe('read');
    expect(dispatcher.describe('xopc.local_apps.layout_patch', ctx).effect).toBe('local-write');
  });

  it('validates the generated mobile_app provider catalog against endpoint-tools-protocol', () => {
    const etsFile = readFileSync(
      join(REPO_ROOT, 'apps/mobile-harmony/entry/src/main/ets/common/deviceToolCatalog.ets'),
      'utf8',
    );
    const match = etsFile.match(/export const APP_PROVIDER_JSON: string = (".*?");/);
    expect(match).toBeTruthy();
    const rawCatalog = JSON.parse(JSON.parse(match![1]) as string);
    const parsed = providerCatalogSchema.parse(rawCatalog);
    expect(parsed.revision).toBe(1);
    expect(parsed.providers).toHaveLength(1);
    const provider = parsed.providers[0];
    expect(provider.localId).toBe('mobile_app');
    const names = provider.tools.map((t) => t.name);
    expect(names).toEqual([
      'check_interactive',
      'get_ui_state',
      'open_ui',
      'set_appearance',
      'clipboard_write',
      'share_content',
      'schedule_reminder',
      'scan_document',
    ]);
    for (const tool of provider.tools) {
      assertProviderSchemaBudget(tool.inputSchema);
      if (tool.outputSchema) assertProviderSchemaBudget(tool.outputSchema);
      const descriptor = providerEndpointDescriptor(provider.localId, tool);
      expect(descriptor.name).toBe(`provider_mobile_app.${tool.name}`);
      if (tool.effect !== 'read') {
        expect(tool.confirmation).toBe('always');
      }
    }
  });
});
