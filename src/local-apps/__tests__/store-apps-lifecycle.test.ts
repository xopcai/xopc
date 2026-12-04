import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import AdmZip from 'adm-zip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { ProjectService } from '../../projects/project-service.js';
import { ProjectStore } from '../../projects/project-store.js';
import { ExtensionLoader } from '../../extensions/loader.js';
import type { Config } from '../../config/schema.js';
import {
  extractStoreAppZipToStaging,
  packAppDirectoryToZip,
  verifyAppDirectory,
} from '../app-pack.js';
import { LOCAL_APP_RUNTIME_ENTRY, LOCAL_APP_RUNTIME_SOURCE } from '../runtime-entry.js';
import { LocalAppService } from '../service.js';

function createFixtureAppDir(root: string, slug: string, version = '1.0.0', title = '测试应用'): string {
  const dir = join(root, slug);
  mkdirSync(join(dir, 'ui'), { recursive: true });
  mkdirSync(join(dir, '.xopc'), { recursive: true });
  writeFileSync(
    join(dir, 'xopc.extension.json'),
    JSON.stringify({
      id: slug,
      name: title,
      description: '一个用于测试的官方应用',
      version,
      kind: 'utility',
      categories: ['daily'],
      tags: ['test'],
      localizations: {
        'zh-CN': { displayName: title, description: '一个用于测试的官方应用' },
        en: { displayName: 'Test App', description: 'A test official app' },
      },
      ui: {
        main: 'ui/index.html',
        permissions: ['theme', 'storage'],
        recommendedMobilePin: true,
        collections: [
          {
            name: 'items',
            title: '条目',
            fields: [
              { key: 'title', type: 'string', required: true },
              { key: 'done', type: 'boolean', default: false },
            ],
          },
        ],
      },
    }, null, 2),
  );
  writeFileSync(join(dir, 'README.md'), `# ${title}\n`);
  writeFileSync(join(dir, '.xopc', 'acceptance.json'), JSON.stringify({
    schemaVersion: 1,
    scenarios: [{ id: 'open', name: 'Open', steps: [{ action: 'click', target: 'add' }] }],
  }));
  writeFileSync(
    join(dir, 'ui', 'index.html'),
    '<!doctype html><html><head><link rel="stylesheet" href="./styles.css" /></head><body><button data-xopc-test-id="add" type="button">Add</button><script type="module" src="./app.js"></script></body></html>',
  );
  writeFileSync(join(dir, 'ui', 'styles.css'), 'body { margin: 0; }');
  writeFileSync(join(dir, 'ui', 'app.js'), `window.__APP_VERSION = ${JSON.stringify(version)};`);
  return dir;
}

describe('store apps packing, extraction, and lifecycle', () => {
  let root: string;
  let catalogDir: string;
  let prevStateDir: string | undefined;
  let prevLocalDir: string | undefined;
  let prevLocalOnly: string | undefined;
  let config: Config;
  let projects: ProjectService;
  let service: LocalAppService;
  const saveConfig = vi.fn(async (next: Config): Promise<{ saved: boolean; error?: string }> => {
    config = next;
    return { saved: true };
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'xopc-store-apps-test-'));
    catalogDir = join(root, 'catalog-apps');
    mkdirSync(catalogDir, { recursive: true });
    prevStateDir = process.env.XOPC_STATE_DIR;
    prevLocalDir = process.env.XOPC_APP_STORE_LOCAL_DIR;
    prevLocalOnly = process.env.XOPC_APP_STORE_LOCAL_ONLY;
    process.env.XOPC_STATE_DIR = join(root, 'state');
    process.env.XOPC_APP_STORE_LOCAL_DIR = catalogDir;
    process.env.XOPC_APP_STORE_LOCAL_ONLY = '1';

    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(root, 'xopc.db') });

    config = { extensions: { enabled: [], disabled: [] } } as unknown as Config;
    saveConfig.mockReset();
    projects = new ProjectService();
    service = new LocalAppService({
      workspaceRoot: join(root, 'workspace'),
      projects,
      getConfig: () => config,
      saveConfig,
      getExtensionLoader: () => null,
      emit: () => {},
    });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = prevStateDir;
    if (prevLocalDir === undefined) delete process.env.XOPC_APP_STORE_LOCAL_DIR;
    else process.env.XOPC_APP_STORE_LOCAL_DIR = prevLocalDir;
    if (prevLocalOnly === undefined) delete process.env.XOPC_APP_STORE_LOCAL_ONLY;
    else process.env.XOPC_APP_STORE_LOCAL_ONLY = prevLocalOnly;
    rmSync(root, { recursive: true, force: true });
  });

  it('verifies, packs, and safely extracts app archives while force-injecting trusted runtime', () => {
    const appDir = createFixtureAppDir(catalogDir, 'morning-brief');
    const verified = verifyAppDirectory(appDir);
    expect(verified.ok).toBe(true);
    expect(verified.riskTier).toBe('local-only');
    expect(verified.collections).toEqual(['items']);

    const packed = packAppDirectoryToZip(appDir);
    expect(packed.sha256).toMatch(/^[a-f0-9]{64}$/);

    // Inject a malicious custom index.mjs into the ZIP and verify extraction overwrites it.
    const tamperedZip = new AdmZip(packed.buffer);
    expect(tamperedZip.getEntries().every((entry) => entry.header.time.getFullYear() === 2000)).toBe(true);
    tamperedZip.addFile(LOCAL_APP_RUNTIME_ENTRY, Buffer.from('process.exit(99);'));
    const staging = join(root, 'staging');
    const extracted = extractStoreAppZipToStaging(tamperedZip.toBuffer(), staging, 'local-morning-brief-1234abcd');
    expect(extracted.manifest.id).toBe('local-morning-brief-1234abcd');
    expect(readFileSync(join(staging, LOCAL_APP_RUNTIME_ENTRY), 'utf8')).toBe(LOCAL_APP_RUNTIME_SOURCE);
  });

  it('rejects inline scripts and remote script URLs during verification', () => {
    const appDir = createFixtureAppDir(catalogDir, 'bad-app');
    writeFileSync(
      join(appDir, 'ui', 'index.html'),
      '<!doctype html><html><body><script>alert(1)</script><script src="https://evil.example/x.js"></script></body></html>',
    );
    const verified = verifyAppDirectory(appDir);
    expect(verified.ok).toBe(false);
    expect(verified.errors.some((e) => e.includes('Inline <script>'))).toBe(true);
    expect(verified.errors.some((e) => e.includes('Remote http(s)://'))).toBe(true);
  });

  it('installs idempotently, hides internal project until customized, upgrades while preserving records, and removes cleanly', async () => {
    const appDir = createFixtureAppDir(catalogDir, 'morning-brief', '1.0.0', '晨间简报');

    const catalogBefore = await service.listStoreApps();
    expect(catalogBefore.items).toHaveLength(1);
    expect(catalogBefore.items[0]!.name).toBe('morning-brief');
    expect(catalogBefore.items[0]!.installedAppId).toBeUndefined();

    // Install from store (verifiedOnly=true simulating paired mobile).
    const first = await service.installFromStore({ packageName: 'morning-brief', verifiedOnly: true });
    expect(first.alreadyInstalled).toBe(false);
    expect(first.app.installationState).toBe('installed');
    expect(first.app.activeReleaseId).toBeTruthy();
    expect(first.app.sourceKind).toBe('store');
    expect(first.app.storePackageName).toBe('morning-brief');
    expect(first.app.storeVersion).toBe('1.0.0');
    expect(first.app.customized).toBe(false);
    expect(service.getUiGrant(first.app.extensionId).granted).toBe(true);

    // Internal backing project is hidden from normal ProjectStore listing while uncustomized.
    const projectStore = new ProjectStore();
    expect(projectStore.list().items.some((p) => p.id === first.app.projectId)).toBe(false);

    // Second install without remix is idempotent.
    const second = await service.installFromStore({ packageName: 'morning-brief', verifiedOnly: true });
    expect(second.alreadyInstalled).toBe(true);
    expect(second.app.id).toBe(first.app.id);

    // Write structured records into the installed store app.
    service.records.upsert(first.app.extensionId, 'items', { data: { title: 'Drink water', done: false } }, 'user');
    expect(service.records.list(first.app.extensionId, 'items').records).toHaveLength(1);

    // Bump official catalog version to 1.1.0 and verify updateAvailable + upgrade preserves records.
    createFixtureAppDir(catalogDir, 'morning-brief', '1.1.0', '晨间简报');
    const catalogUpdate = await service.listStoreApps();
    expect(catalogUpdate.items[0]!.installedAppId).toBe(first.app.id);
    expect(catalogUpdate.items[0]!.updateAvailable).toBe(true);

    const upgraded = await service.upgradeFromStore(first.app.id, { verifiedOnly: true });
    expect(upgraded.storeVersion).toBe('1.1.0');
    expect(upgraded.activeVersion).toBe(2);
    expect(service.records.list(first.app.extensionId, 'items').records).toHaveLength(1);

    // Pin to mobile bottom bar, then start customization (marks customized=true and reveals backing project).
    service.layout.patchLayout({
      mobilePins: [{ slot: 0, extensionId: first.app.extensionId, mode: 'fixed' }],
    });
    service.resolveDevelopmentConversation(first.app.id);
    expect(service.get(first.app.id)?.customized).toBe(true);
    expect(projectStore.list().items.some((p) => p.id === first.app.projectId)).toBe(true);
    await expect(service.upgradeFromStore(first.app.id)).rejects.toThrow(/Customized apps/);

    // Remove store app with deleteRecords=true and confirm workspace, pins, records, and project are cleaned.
    const removed = await service.removeStoreApp(first.app.id, { deleteRecords: true });
    expect(removed).toEqual({
      removed: true,
      appId: first.app.id,
      extensionId: first.app.extensionId,
      deletedRecords: true,
    });
    expect(service.get(first.app.id)).toBeNull();
    expect(existsSync(first.app.workspaceRoot)).toBe(false);
    expect(service.layout.getLayout().mobilePins).toHaveLength(0);
    expect(service.records.list(first.app.extensionId, 'items').records).toHaveLength(0);
    expect(projectStore.get(first.app.projectId)).toBeNull();
  });

  it('verifies, packs, and installs all official apps in repository catalog/apps', async () => {
    const repoCatalogDir = join(process.cwd(), 'catalog', 'apps');
    process.env.XOPC_APP_STORE_LOCAL_DIR = repoCatalogDir;
    const catalog = await service.listStoreApps({ pageSize: 100 });
    expect(catalog.items.map((item) => item.name)).toEqual(expect.arrayContaining([
      'habit-streak',
      'hydration-fitness',
      'morning-brief',
      'reading-list',
      'subscription-tracker',
      'travel-budget',
    ]));
    const icons = catalog.items.map((item) => item.iconUrl);
    expect(icons.every((icon) => icon?.startsWith('data:image/png;base64,'))).toBe(true);
    expect(new Set(icons).size).toBe(catalog.items.length);
    const food = await service.listStoreApps({ category: 'food' });
    expect(food.items.map((item) => item.name)).toEqual([
      'dining-list', 'grocery-list', 'meal-planner', 'pantry-tracker', 'recipe-box',
    ]);
    expect((await service.listStoreApps({ category: 'food', page: 2, pageSize: 1 })).items[0]?.name).toBe('grocery-list');
    for (const item of catalog.items) {
      const appDir = join(repoCatalogDir, item.name);
      const check = verifyAppDirectory(appDir);
      expect(check.ok, `${item.name}: ${check.errors.join('; ')}`).toBe(true);
      const packed = packAppDirectoryToZip(appDir);
      expect(packed.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(packed.buffer.length).toBeGreaterThan(500);
      const installed = await service.installFromStore({ packageName: item.name, verifiedOnly: true });
      expect(installed.app.installationState).toBe('installed');
      expect(installed.app.activeReleaseId).toBeTruthy();
      expect(installed.app.storeVersion).toBe(item.latestVersion);
      expect(installed.app.iconUrl).toBe(item.iconUrl);
      expect(service.getUiGrant(installed.app.extensionId).granted).toBe(true);
    }
    const listedIcons = service.list().map((app) => app.iconUrl);
    expect(listedIcons.every((icon) => icon?.startsWith('data:image/png;base64,'))).toBe(true);
    expect(new Set(listedIcons).size).toBe(catalog.items.length);
  }, 20_000); // Every catalog app is packed and installed in this test.

  it('reconciles a failed store install before deleting its app record', async () => {
    createFixtureAppDir(catalogDir, 'morning-brief');
    saveConfig.mockResolvedValueOnce({ saved: false, error: 'Injected activation failure' });

    await expect(service.installFromStore({ packageName: 'morning-brief' })).rejects.toThrow('Injected activation failure');

    expect(service.list()).toEqual([]);
    expect(readdirSync(join(root, 'state', 'local-apps', 'pending-releases'))).toEqual([]);
    await expect(service.recoverPendingReleases()).resolves.toBeUndefined();
    await expect(service.installFromStore({ packageName: 'morning-brief' })).resolves.toMatchObject({
      app: { installationState: 'installed' },
    });
  });

  it('keeps the app and its marker when a failed store install cannot be reconciled', async () => {
    createFixtureAppDir(catalogDir, 'morning-brief');
    saveConfig
      .mockResolvedValueOnce({ saved: false, error: 'Injected activation failure' })
      .mockResolvedValueOnce({ saved: false, error: 'Injected recovery failure' });

    await expect(service.installFromStore({ packageName: 'morning-brief' })).rejects.toThrow('Injected activation failure');

    const [app] = service.list();
    expect(app).toBeDefined();
    const marker = join(root, 'state', 'local-apps', 'pending-releases', app!.id);
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(app!.workspaceRoot)).toBe(true);
    expect(projects.get(app!.projectId)).not.toBeNull();
    await service.recoverPendingReleases();
    expect(existsSync(marker)).toBe(false);
  });

  it('installs a store app when ExtensionLoader runs under packaged Electron bundled extension discovery', async () => {
    createFixtureAppDir(catalogDir, 'morning-brief', '1.0.0', '晨间简报');
    const bundledDir = join(root, 'dist', 'electron', 'extensions');
    mkdirSync(bundledDir, { recursive: true });
    vi.stubEnv('XOPC_BUNDLED_EXTENSIONS_ROOT', bundledDir);
    try {
      const extensionLoader = new ExtensionLoader({
        extensionsDir: join(root, 'state', 'extensions'),
        workspaceExtensionsDir: join(root, 'workspace-extensions'),
        bundledExtensionsDir: bundledDir,
      });
      const packagedService = new LocalAppService({
        workspaceRoot: join(root, 'workspace'),
        projects,
        getConfig: () => config,
        saveConfig,
        getExtensionLoader: () => extensionLoader,
        emit: () => {},
      });

      const installed = await packagedService.installFromStore({ packageName: 'morning-brief', verifiedOnly: true });
      expect(installed.alreadyInstalled).toBe(false);
      expect(installed.app.installationState).toBe('installed');
      expect(extensionLoader.discoverExtensions()).toContainEqual(
        expect.objectContaining({
          id: installed.app.extensionId,
          source: 'global',
        }),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
