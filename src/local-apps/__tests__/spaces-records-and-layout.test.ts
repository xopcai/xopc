import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadExtensionStore, saveExtensionStore } from '../../gateway/hono/lib/extension-store.js';
import { getSqliteDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { buildLocalAppBundleManifest } from '../bundle-archive.js';
import { SpacesLayoutStore } from '../layout-store.js';
import {
  SpaceRecordQuotaExceededError,
  SpaceRecordsStore,
  SpaceRecordVersionConflictError,
} from '../records-store.js';
import { LocalAppStore } from '../store.js';

describe('Spaces records, layout, and bundle archive', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-spaces-test-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
  });

  afterEach(() => {
    resetXopcDatabaseSingletonForTest();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('supports structured CRUD, idempotent retries, and conflict detection without overwriting server state', () => {
    const store = new SpaceRecordsStore();
    const extId = 'local-water-tracker';
    const schema = {
      name: 'logs',
      title: 'Water Logs',
      fields: [
        { key: 'ml', type: 'number' as const, required: true },
        { key: 'note', type: 'string' as const },
      ],
    };

    const first = store.upsert(
      extId,
      'logs',
      { recordId: 'log-1', data: { ml: 250, note: 'morning' }, clientMutationId: 'mut-1' },
      'user',
      schema,
    );
    expect(first.deduplicated).toBe(false);
    expect(first.record.version).toBe(1);

    // Duplicate clientMutationId is strictly idempotent.
    const dup = store.upsert(
      extId,
      'logs',
      { recordId: 'log-1', data: { ml: 999 }, clientMutationId: 'mut-1' },
      'user',
      schema,
    );
    expect(dup.deduplicated).toBe(true);
    expect(dup.record.data).toEqual({ ml: 250, note: 'morning' });
    expect(dup.record.version).toBe(1);

    // Server/agent updates to v2.
    const serverUpdate = store.upsert(
      extId,
      'logs',
      { recordId: 'log-1', data: { ml: 500, note: 'agent updated' }, expectedVersion: 1 },
      'agent',
      schema,
    );
    expect(serverUpdate.record.version).toBe(2);

    // Stale offline sync mutation targeting v1 reports conflict and preserves v2.
    const sync = store.syncMutations(
      extId,
      [
        {
          clientMutationId: 'mut-offline-1',
          op: 'upsert',
          collection: 'logs',
          recordId: 'log-1',
          data: { ml: 300, note: 'offline edit' },
          expectedVersion: 1,
        },
        {
          clientMutationId: 'mut-offline-2',
          op: 'upsert',
          collection: 'logs',
          recordId: 'log-2',
          data: { ml: 400 },
        },
      ],
      'user',
      new Map([['logs', schema]]),
    );

    expect(sync.conflicts).toHaveLength(1);
    expect(sync.conflicts[0]?.serverRecord.version).toBe(2);
    expect(sync.conflicts[0]?.clientData).toEqual({ ml: 300, note: 'offline edit' });
    expect(sync.applied).toHaveLength(1);
    expect(sync.applied[0]?.record.recordId).toBe('log-2');

    // Direct stale expectedVersion throws SpaceRecordVersionConflictError.
    expect(() =>
      store.upsert(extId, 'logs', { recordId: 'log-1', data: { ml: 100 }, expectedVersion: 1 }, 'user', schema),
    ).toThrow(SpaceRecordVersionConflictError);

    // Soft delete hides from active list but keeps in includeDeleted / incremental sync.
    const deleted = store.delete(extId, 'logs', 'log-2', 'user');
    expect(deleted.record?.deletedAtMs).toBeTypeOf('number');
    expect(store.list(extId, 'logs').records.map((r) => r.recordId)).toEqual(['log-1']);
    expect(store.list(extId, 'logs', { includeDeleted: true }).records.map((r) => r.recordId).sort()).toEqual(['log-1', 'log-2']);
  });

  it('persists desktop pins, bounded mobile pin slots, replaced tabs, and visibility schedules', () => {
    const layoutStore = new SpacesLayoutStore();
    expect(layoutStore.getLayout().mobilePins).toEqual([]);

    const updated = layoutStore.patchLayout({
      desktopPins: ['local-a', 'local-b'],
      mobilePins: [
        { slot: 0, extensionId: 'local-a', mode: 'fixed' },
        { slot: 1, extensionId: 'local-b', mode: 'scheduled' },
      ],
      mobileTabOrder: ['pinnedSpace:local-a', 'conversations', 'pinnedSpace:local-b'],
      dynamicSlotIndex: 1,
      schedules: {
        'local-b': [
          {
            id: 'weekday-work',
            enabled: true,
            weekdays: [1, 2, 3, 4, 5],
            startMinute: 510,
            endMinute: 1110,
            priorityOnAttention: true,
          },
        ],
      },
    });

    expect(updated.desktopPins).toEqual(['local-a', 'local-b']);
    expect(updated.mobilePins).toHaveLength(2);
    expect(updated.replacedMobileTabs).toEqual(['library', 'notes']);
    expect(updated.mobileTabOrder).toEqual(['pinnedSpace:local-a', 'conversations', 'pinnedSpace:local-b']);
    expect(updated.dynamicSlotIndex).toBe(1);
    expect(updated.schedules['local-b']).toHaveLength(1);

    const afterRemove = layoutStore.removeExtension('local-a');
    expect(afterRemove.mobileTabOrder).toEqual(['conversations', 'pinnedSpace:local-b']);

    // Variable 2..5 bottom tabs: 0 pins with 3 removed native tabs leaves 2 visible tabs (Ada + 1 native)
    const compact = layoutStore.patchLayout({
      mobilePins: [],
      replacedMobileTabs: ['library', 'notes', 'automations'],
      mobileTabOrder: ['conversations'],
    });
    expect(compact.replacedMobileTabs).toEqual(['library', 'notes', 'automations']);
    expect(compact.mobileTabOrder).toEqual(['conversations']);

    // Clamping to min 2 visible tabs: 4 replaced native tabs with 0 pins clamps to 3
    const clamped = layoutStore.patchLayout({
      mobilePins: [],
      replacedMobileTabs: ['library', 'notes', 'automations', 'conversations'],
    });
    expect(clamped.replacedMobileTabs).toEqual(['library', 'notes', 'automations']);
  });

  it('keeps More in the saved mobile order after a shortcut replacement', () => {
    const layoutStore = new SpacesLayoutStore();
    const saved = layoutStore.patchLayout({
      replacedMobileTabs: ['library'],
      mobileTabOrder: ['conversations', 'notes', 'more'],
    });
    expect(saved.mobileTabOrder).toEqual(['conversations', 'notes', 'more']);
    expect(layoutStore.getLayout().mobileTabOrder).toEqual(saved.mobileTabOrder);
    expect(layoutStore.getLayout().replacedMobileTabs).toEqual(['library']);
  });

  it('normalizes legacy replacedMobileTabs on read when a mobile pin remains after workbench removal', () => {
    const db = getSqliteDatabase();
    db.prepare(`
      INSERT INTO local_app_presentation(extension_id, mobile_pin_slot, mobile_pin_mode, schedule_json, updated_at_ms)
      VALUES ('local-a', 0, 'fixed', '[]', 100)
    `).run();
    db.prepare(`
      INSERT INTO space_layout_settings(scope, replaced_mobile_tabs_json, mobile_tab_order_json, updated_at_ms)
      VALUES ('default', '[]', '["conversations","pinnedSpace:local-a","more"]', 100)
    `).run();

    const layout = new SpacesLayoutStore().getLayout();
    expect(layout.mobilePins).toHaveLength(1);
    expect(layout.replacedMobileTabs).toEqual(['library']);
  });

  it('builds a verified bundle manifest with SHA-256 hashes and deterministic ETag', () => {
    const artifactRoot = join(tempDir, 'release-v1');
    mkdirSync(join(artifactRoot, 'ui'), { recursive: true });
    writeFileSync(join(artifactRoot, 'ui', 'index.html'), '<!doctype html><h1>Hi</h1>');
    writeFileSync(join(artifactRoot, 'ui', 'app.js'), 'console.log(1);');
    writeFileSync(join(artifactRoot, 'ui', 'app.js.map'), 'ignored');
    writeFileSync(join(artifactRoot, 'ui', '.secret'), 'ignored');

    const manifestJson = JSON.stringify({
      id: 'local-demo',
      ui: {
        main: 'ui/index.html',
        permissions: ['theme', 'storage'],
        collections: [{ name: 'items', title: 'Items', fields: [{ key: 'title', type: 'string', required: true }] }],
      },
    });

    const bundle = buildLocalAppBundleManifest(
      {
        id: 'app-1',
        extensionId: 'local-demo',
        projectId: 'proj-1',
        name: 'Demo',
        idea: 'Demo',
        status: 'installed',
        workspaceRoot: artifactRoot,
        draftVersion: 1,
        activeVersion: 1,
        activeReleaseId: 'rel-1',
        installationState: 'installed',
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'rel-1',
        appId: 'app-1',
        version: 1,
        sourceHash: 'a'.repeat(64),
        artifactPath: artifactRoot,
        manifestJson,
        healthStatus: 'healthy',
        createdAt: 1,
        isActive: true,
      },
    );

    expect(bundle.files.map((f) => f.path)).toEqual(['ui/app.js', 'ui/index.html']);
    expect(bundle.collections).toHaveLength(1);
    expect(bundle.etag).toMatch(/^"sha256:[a-f0-9]{32}"$/);
    const htmlHash = createHash('sha256').update('<!doctype html><h1>Hi</h1>').digest('hex');
    expect(bundle.files.find((f) => f.path === 'ui/index.html')?.sha256).toBe(htmlHash);
  });

  it('paginates records with offset/total/hasMore/nextOffset and enforces per-app count and byte quotas', async () => {
    const store = new SpaceRecordsStore({ maxRecordsPerApp: 3, maxTotalBytesPerApp: 256 });
    const extId = 'local-quota-app';

    store.upsert(extId, 'items', { recordId: 'r1', data: { n: 1 } }, 'user');
    store.upsert(extId, 'items', { recordId: 'r2', data: { n: 2 } }, 'user');
    store.upsert(extId, 'items', { recordId: 'r3', data: { n: 3 } }, 'user');

    const p1 = store.list(extId, 'items', { limit: 2, offset: 0 });
    expect(p1.records).toHaveLength(2);
    expect(p1.total).toBe(3);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextOffset).toBe(2);

    const p2 = store.list(extId, 'items', { limit: 2, offset: 2 });
    expect(p2.records).toHaveLength(1);
    expect(p2.total).toBe(3);
    expect(p2.hasMore).toBe(false);
    expect(p2.nextOffset).toBeNull();

    // 4th active record exceeds maxRecordsPerApp = 3
    expect(() => store.upsert(extId, 'items', { recordId: 'r4', data: { n: 4 } }, 'user'))
      .toThrow(SpaceRecordQuotaExceededError);

    // Updating an existing record in-place is allowed while within byte quota
    expect(store.upsert(extId, 'items', { recordId: 'r1', data: { n: 10 } }, 'user').record.version).toBe(2);

    // Oversized payload exceeding total byte quota is rejected
    expect(() => store.upsert(extId, 'items', { recordId: 'r1', data: { blob: 'x'.repeat(300) } }, 'user'))
      .toThrow(SpaceRecordQuotaExceededError);

    // Deleting a record frees up an active count slot
    store.delete(extId, 'items', 'r3', 'user');
    expect(store.upsert(extId, 'items', { recordId: 'r4', data: { n: 4 } }, 'user').record.recordId).toBe('r4');

    // Deleting the app with deleteRecords=true wipes both records and extension-ui KV storage
    await saveExtensionStore(extId, { filter: 'active' });
    expect(await loadExtensionStore(extId)).toEqual({ filter: 'active' });
    const appStore = new LocalAppStore();
    appStore.deleteApp('app-quota', extId, { deleteRecords: true });
    expect(store.list(extId, 'items', { includeDeleted: true }).records).toHaveLength(0);
    expect(await loadExtensionStore(extId)).toEqual({});
  });
});
