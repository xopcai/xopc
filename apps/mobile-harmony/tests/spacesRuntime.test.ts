import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  validateExtensionNavigationPath,
  XopcSpaceBusinessArrivalStore,
} from '../entry/src/main/ets/common/spaceBridgeHelpers.ets';
import {
  pinnedSpaceTabId,
  XopcMobileTabNavState,
} from '../entry/src/main/ets/common/mobileTabNavigation.ets';
import {
  isSpaceRuleActive,
  resolveMobileTabLayout,
} from '../entry/src/main/ets/common/spaceScheduleResolver.ets';
import {
  sanitizeSpaceAssetPath,
  utf8ToBytes,
  XopcInMemorySpaceBundleStorage,
  XopcSpaceBundleCacheCore,
} from '../entry/src/main/ets/common/spaceBundleCacheCore.ets';
import { XopcSpaceOfflineRecordsStore } from '../entry/src/main/ets/common/spaceOfflineRecordsStore.ets';
import { createEmptySpacesLayout, XopcSpacesLayout } from '../entry/src/main/ets/common/spacesModels.ets';

async function nodeSha256Hex(bytes: Uint8Array): Promise<string> {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('HarmonyOS Spaces runtime', () => {
  it('uses the five-tab default after restoring an order from the old dock', () => {
    const layout = createEmptySpacesLayout();
    layout.mobileTabOrder = ['conversations', 'notes', 'library'];

    const resolved = resolveMobileTabLayout(layout, [], [], Date.now(), true);

    expect(resolved.visibleBottomTabs).toEqual(['conversations', 'ada', 'notes', 'automations', 'more']);
    expect(resolved.relocatedCoreTabs).toEqual(['library']);
  });

  it('resolves dynamic bottom tabs with Ada locked, max 2 pins, schedule & attention priority', () => {
    // 2026-09-30 09:30 Asia/Shanghai (Wednesday -> weekday 3)
    const wedMorningMs = Date.parse('2026-09-30T01:30:00Z');
    const layout: XopcSpacesLayout = {
      desktopPins: ['morning-brief'],
      mobilePins: [
        { slot: 0, extensionId: 'morning-brief', mode: 'pinned' },
        { slot: 1, extensionId: 'evening-journal', mode: 'scheduled' },
      ],
      replacedMobileTabs: ['library', 'notes'],
      dynamicSlotIndex: 1,
      schedules: {
        'work-focus': [
          {
            id: 'r1',
            enabled: true,
            weekdays: [1, 2, 3, 4, 5],
            startMinute: 9 * 60,
            endMinute: 12 * 60,
            timezone: 'Asia/Shanghai',
          },
        ],
        'evening-journal': [
          {
            id: 'r2',
            enabled: true,
            weekdays: [0, 1, 2, 3, 4, 5, 6],
            startMinute: 21 * 60,
            endMinute: 23 * 60 + 59,
            timezone: 'Asia/Shanghai',
          },
        ],
      },
    };

    const resolved = resolveMobileTabLayout(
      layout,
      ['morning-brief', 'work-focus', 'evening-journal'],
      [],
      wedMorningMs,
    );

    expect(resolved.visibleBottomTabs).toEqual([
      'ada',
      'conversations',
      'automations',
      pinnedSpaceTabId('morning-brief'),
      pinnedSpaceTabId('work-focus'),
    ]);
    expect(resolved.relocatedCoreTabs).toEqual(['library', 'notes']);
    expect(resolved.activeScheduledSpaceIds).toEqual(['work-focus']);

    const attentionResolved = resolveMobileTabLayout(
      layout,
      ['morning-brief', 'work-focus', 'evening-journal'],
      ['evening-journal'],
      wedMorningMs,
    );
    expect(attentionResolved.visibleBottomTabs[4]).toBe(pinnedSpaceTabId('evening-journal'));
  });

  it('matches cross-midnight schedule windows accurately', () => {
    const rule = {
      id: 'night',
      enabled: true,
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      startMinute: 22 * 60 + 30,
      endMinute: 1 * 60 + 30,
      timezone: 'UTC',
    };
    expect(isSpaceRuleActive(rule, Date.parse('2026-10-01T23:15:00Z'))).toBe(true);
    expect(isSpaceRuleActive(rule, Date.parse('2026-10-02T00:45:00Z'))).toBe(true);
    expect(isSpaceRuleActive(rule, Date.parse('2026-10-02T12:00:00Z'))).toBe(false);
  });

  it('verifies SHA-256 checksums, supports base64 assets, and blocks path traversal', async () => {
    const cache = new XopcSpaceBundleCacheCore(new XopcInMemorySpaceBundleStorage(nodeSha256Hex));
    const html = '<html><body>Harmony Space</body></html>';
    const htmlBytes = utf8ToBytes(html);
    const htmlHash = await nodeSha256Hex(htmlBytes);

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const pngBase64 = Buffer.from(pngBytes).toString('base64');
    const pngHash = await nodeSha256Hex(pngBytes);

    await cache.store(
      {
        appId: 'app-1',
        extensionId: 'demo-space',
        releaseId: 'rel-1',
        version: 1,
        sourceHash: htmlHash,
        entrypoint: 'ui/index.html',
        permissions: ['records.read', 'records.write'],
        etag: '"rel-1"',
        files: [
          {
            path: 'ui/index.html',
            mimeType: 'text/html; charset=utf-8',
            sha256: htmlHash,
            size: htmlBytes.length,
            encoding: 'utf8',
            content: html,
          },
          {
            path: 'ui/icon.png',
            mimeType: 'image/png',
            sha256: pngHash,
            size: pngBytes.length,
            encoding: 'base64',
            content: pngBase64,
          },
        ],
      },
      'gw1_dev1',
    );

    expect(await cache.hasBundle('gw1_dev1', 'demo-space', 'rel-1')).toBe(true);
    expect(await cache.readEntrypoint('gw1_dev1', 'demo-space', 'rel-1')).toBe('ui/index.html');
    const entry = await cache.readAsset('gw1_dev1', 'demo-space', 'rel-1', 'ui/index.html');
    expect(entry?.mimeType).toBe('text/html; charset=utf-8');
    expect(Buffer.from(entry!.bytes).toString('utf8')).toBe(html);

    // Custom entrypoint is persisted and restored cleanly.
    await cache.store(
      {
        appId: 'app-2',
        extensionId: 'custom-space',
        releaseId: 'rel-custom',
        version: 1,
        sourceHash: htmlHash,
        entrypoint: 'ui/app/entry.html',
        permissions: [],
        etag: '"rel-custom"',
        files: [
          {
            path: 'ui/app/entry.html',
            mimeType: 'text/html; charset=utf-8',
            sha256: htmlHash,
            size: htmlBytes.length,
            encoding: 'utf8',
            content: html,
          },
        ],
      },
      'gw1_dev1',
    );
    expect(await cache.readEntrypoint('gw1_dev1', 'custom-space', 'rel-custom')).toBe('ui/app/entry.html');

    const icon = await cache.readAsset('gw1_dev1', 'demo-space', 'rel-1', 'ui/icon.png');
    expect(Array.from(icon!.bytes)).toEqual(Array.from(pngBytes));

    expect(sanitizeSpaceAssetPath('../secret.txt')).toBeUndefined();
    expect(sanitizeSpaceAssetPath('ui/../secret.txt')).toBeUndefined();
    expect(sanitizeSpaceAssetPath('etc/passwd')).toBeUndefined();
    expect(await cache.readAsset('gw1_dev1', 'demo-space', 'rel-1', 'ui/../secret.txt')).toBeUndefined();

    await expect(
      cache.store(
        {
          appId: 'app-1',
          extensionId: 'demo-space',
          releaseId: 'rel-bad',
          version: 2,
          sourceHash: htmlHash,
          entrypoint: 'ui/index.html',
          permissions: [],
          etag: '"rel-bad"',
          files: [
            {
              path: 'ui/index.html',
              mimeType: 'text/html; charset=utf-8',
              sha256: '0'.repeat(64),
              size: htmlBytes.length,
              encoding: 'utf8',
              content: html,
            },
          ],
        },
        'gw1_dev1',
      ),
    ).rejects.toThrow(/CHECKSUM_MISMATCH/);
    expect(await cache.hasBundle('gw1_dev1', 'demo-space', 'rel-bad')).toBe(false);
  });

  it('queues offline mutations in FIFO order, resolves version conflicts, and round-trips snapshots', () => {
    const store = new XopcSpaceOfflineRecordsStore();
    const scope = 'gw1_dev1';
    const ext = 'habit-space';

    const r1 = store.enqueueUpsert(scope, ext, 'habits', 'h1', JSON.stringify({ done: true }), 'mut-1', 1000);
    const r2 = store.enqueueUpsert(scope, ext, 'habits', 'h2', JSON.stringify({ done: false }), 'mut-2', 2000);
    expect(store.listRecords(scope, ext, 'habits').map((r) => r.recordId)).toEqual(['h2', 'h1']);
    expect(store.pendingMutations(scope, ext).map((m) => m.clientMutationId)).toEqual(['mut-1', 'mut-2']);

    store.setKv(scope, ext, 'filter', 'today');

    store.applySyncResponse(scope, ext, {
      applied: [{ clientMutationId: 'mut-1', record: { ...r1, version: 1 }, deduplicated: false }],
      conflicts: [
        {
          clientMutationId: 'mut-2',
          collection: 'habits',
          recordId: 'h2',
          serverRecord: { ...r2, dataJson: JSON.stringify({ done: true, source: 'desktop' }), version: 4 },
          clientDataJson: JSON.stringify({ done: false }),
          clientOp: 'upsert',
        },
      ],
      cursorMs: 3000,
    });

    expect(store.pendingMutationCount(scope, ext)).toBe(0);
    expect(store.conflicts(scope, ext)).toHaveLength(1);

    const snapshot = store.exportSnapshotJson();
    const restored = new XopcSpaceOfflineRecordsStore();
    restored.importSnapshotJson(snapshot);
    expect(restored.conflicts(scope, ext)).toHaveLength(1);
    expect(restored.getKv(scope, ext, 'filter')).toBe('today');
    expect(restored.listKvKeys(scope, ext)).toEqual(['filter']);

    const conflict = restored.conflicts(scope, ext)[0];
    restored.resolveConflictKeepClient(scope, ext, conflict, 4000);
    expect(restored.conflicts(scope, ext)).toHaveLength(0);
    const requeued = restored.pendingMutations(scope, ext);
    expect(requeued).toHaveLength(1);
    expect(requeued[0].expectedVersion).toBe(4);
    expect(requeued[0].dataJson).toBe(JSON.stringify({ done: false }));

    // Purging an uninstalled extension wipes its records, mutations, conflicts, and KV without affecting other apps
    restored.saveServerRecords(scope, [
      { extensionId: 'local-other', collection: 'items', recordId: 'o1', dataJson: '{}', version: 1, updatedAtMs: 1, updatedBy: 'user' },
    ]);
    restored.purgeExtension(scope, ext);
    expect(restored.listRecords(scope, ext, 'todos', true)).toHaveLength(0);
    expect(restored.pendingMutations(scope, ext)).toHaveLength(0);
    expect(restored.getKv(scope, ext, 'filter')).toBeUndefined();
    expect(restored.listRecords(scope, 'local-other', 'items', true)).toHaveLength(1);
  });

  it('falls back to Ada when an active pinned space tab is unpinned and wires views cleanly', () => {
    const nav = new XopcMobileTabNavState();
    nav.setPinnedSpaceIds(['morning-brief']);
    nav.openSpace('morning-brief');
    expect(nav.selectedTab).toBe('pinnedSpace:morning-brief');
    nav.setPinnedSpaceIds([]);
    expect(nav.selectedTab).toBe('ada');

    const home = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');
    const tabBar = readFileSync(new URL('../entry/src/main/ets/view/FloatingTabBar.ets', import.meta.url), 'utf8');
    const sidebar = readFileSync(new URL('../entry/src/main/ets/view/ChatSidebar.ets', import.meta.url), 'utf8');
    const hub = readFileSync(new URL('../entry/src/main/ets/view/SpacesHubView.ets', import.meta.url), 'utf8');
    const editor = readFileSync(new URL('../entry/src/main/ets/common/bottomTabLayoutEditor.ets', import.meta.url), 'utf8');
    const container = readFileSync(new URL('../entry/src/main/ets/view/SpaceContainerView.ets', import.meta.url), 'utf8');
    expect(home).toContain('XopcSpaceContainerView');
    expect(home).toContain('XopcSpacesHubView');
    expect(home).toContain('XopcBottomTabEditorSheet');
    expect(tabBar).toContain('pinnedSpaceTab(');
    expect(tabBar).toContain('onLongPressTab');
    expect(sidebar).not.toContain('我的应用');
    const settings = readFileSync(new URL('../entry/src/main/ets/view/SettingsView.ets', import.meta.url), 'utf8');
    expect(home).toContain('app.media.more_workshop');
    expect(home).not.toContain("'edit-tabs', 'more-edit-tabs'");
    expect(settings).toContain(".id('settings-bottom-bar')");
    expect(hub).toContain('XopcPageHeader');
    expect(hub).toContain('XopcSpaceDragDropDock');
    expect(hub).not.toContain('systemTopInsetPx');
    expect(editor).toContain("mode: 'fixed'");
    expect(hub).toContain('onCreateViaChat');
    expect(hub).not.toContain('新建自定义应用');
    expect(hub).not.toContain("'状态：' + space.status");
    expect(hub).toContain('精选推荐');
    expect(hub).toContain('用对话打造专属应用');
    expect(container).not.toContain('systemTopInsetPx');

    // Verify HarmonyOS native bridge aligns with @xopcai/extension-ui-sdk protocol & supports capabilities/media/notifications
    const bridgeSource = readFileSync(new URL('../entry/src/main/ets/service/spaceNativeBridge.ets', import.meta.url), 'utf8');
    expect(bridgeSource).toContain("platform: 'harmony'");
    expect(bridgeSource).toContain("method === 'storage.keys'");
    expect(bridgeSource).toContain("method === 'capability.describe'");
    expect(bridgeSource).toContain("method === 'capability.call'");
    expect(bridgeSource).toContain("method === 'media.pickImage'");
    expect(bridgeSource).toContain("method === 'ui.notification'");
    expect(bridgeSource).toContain("method === 'ui.reviewPermissions'");
    expect(bridgeSource).toContain("permissions.changed");
    expect(bridgeSource).toContain('readCachedSpaceGrantSync');
    expect(container).toContain('cache.hasBundle(');
    expect(container.indexOf('cache.hasBundle(')).toBeLessThan(container.indexOf('spacesRepository.fetchBundle('));
    expect(container).toContain('readAsset: this.resolveSpaceAssetSync');
    expect(home).toContain('pinnedSpacesForKeepAlive');
    expect(home).toContain('prefetchPinnedSpaceBundles');
    expect(bridgeSource).toContain("method === 'automation.reviewProposal'");
    expect(bridgeSource).toContain("method === 'apps.reviewRequest'");
    expect(bridgeSource).toContain("method === 'records.review'");
    expect(bridgeSource).toContain("method === 'context.getMemorySlice'");
    expect(bridgeSource).toContain("method === 'business.handoff'");
    expect(bridgeSource).toContain("method === 'business.arrival'");
    expect(bridgeSource).toContain("method === 'ui.navigate'");
    expect(bridgeSource).not.toContain("method === 'approval.request'");
    expect(bridgeSource).toContain('pendingMutations:');

    expect(validateExtensionNavigationPath('meeting-notes', '/tasks?task=t-1')).toBe('/tasks?task=t-1');
    expect(validateExtensionNavigationPath('meeting-notes', 'apps/meeting-notes/detail')).toBe('/apps/meeting-notes/detail');
    expect(validateExtensionNavigationPath('meeting-notes', 'https://evil.example')).toBeNull();
    expect(validateExtensionNavigationPath('meeting-notes', '/tasks/../settings')).toBeNull();
    expect(validateExtensionNavigationPath('meeting-notes', '/tasks/%2e%2e/settings')).toBeNull();
    expect(validateExtensionNavigationPath('meeting-notes', '/tasks\\secret')).toBeNull();
    expect(validateExtensionNavigationPath('meeting-notes', '/tasks\n/evil')).toBeNull();
    expect(validateExtensionNavigationPath('meeting-notes', '/apps/other')).toBeNull();

    const arrivals = new XopcSpaceBusinessArrivalStore();
    arrivals.record('acct-1', 'invoice-tracker', 'rec-42', 1000);
    expect(arrivals.consume('acct-2', 'invoice-tracker', 2000)).toBeNull();
    expect(arrivals.consume('acct-1', 'invoice-tracker', 2000)).toBe('rec-42');
    expect(arrivals.consume('acct-1', 'invoice-tracker', 2000)).toBeNull();
    arrivals.record('acct-1', 'invoice-tracker', 'rec-99', 1000);
    expect(arrivals.consume('acct-1', 'invoice-tracker', 62000)).toBeNull();
    expect(container).toContain('onShowNotification');
    expect(container).toContain(".id('space-reload')");
    expect(container).toContain(".id('space-settings')");
    expect(container).not.toContain(".id('space-toggle-refine')");
    expect(container).not.toContain(".id('space-open-hub')");
    expect(container).not.toContain('spaceMoreMenu');
    expect(container).toContain('XopcSpaceQuickSettingsSheet');
    const settingsSheet = readFileSync(new URL('../entry/src/main/ets/view/SpaceQuickSettingsSheet.ets', import.meta.url), 'utf8');
    expect(settingsSheet).toContain('微调这个应用');
    expect(settingsSheet).toContain('固定到底部导航栏');
    expect(settingsSheet).toContain('编辑底部导航');
    expect(settingsSheet).toContain('管理全部应用');
  });

  it('backfills vacated shortcut slots when upgrading from a legacy workbench mobileTabOrder', () => {
    const resolved = resolveMobileTabLayout(
      {
        desktopPins: ['local-water'],
        mobilePins: [],
        replacedMobileTabs: ['conversations', 'notes', 'library'],
        mobileTabOrder: ['workbench', 'more'],
        dynamicSlotIndex: null,
        schedules: {},
        updatedAtMs: 42,
      },
      ['local-water'],
      [],
      Date.now(),
      true,
    );
    expect(resolved.relocatedCoreTabs).toEqual(['conversations', 'notes', 'library']);
    expect(resolved.visibleBottomTabs).toEqual(['automations', 'ada', 'more']);
  });
});
