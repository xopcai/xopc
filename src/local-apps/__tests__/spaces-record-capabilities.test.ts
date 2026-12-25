import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SpaceRecord } from '@xopcai/gateway-contract';

import { createXopcUseTool } from '../../agent/tools/xopc-use-tool.js';
import { CapabilityError } from '../../capabilities/runtime/dispatcher.js';
import { createProductDispatcher } from '../../capabilities/runtime/product.js';
import { openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { SpaceRecordsStore } from '../records-store.js';

function parseToolOutput(result: Awaited<ReturnType<ReturnType<typeof createXopcUseTool>['execute']>>) {
  return JSON.parse((result.content[0] as { text: string }).text);
}

describe('local_app record capabilities and store commands through xopc_use', () => {
  let tempDir: string;
  let workspaceRoot: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-record-cap-'));
    workspaceRoot = join(tempDir, 'habit-app');
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(
      join(workspaceRoot, 'xopc.extension.json'),
      JSON.stringify({
        id: 'local-habit-1',
        name: 'Habit Streak',
        version: '1.0.0',
        ui: {
          main: 'ui/index.html',
          permissions: ['theme', 'storage'],
          collections: [
            {
              name: 'habits',
              title: 'Habits',
              fields: [{ key: 'name', type: 'string', required: true }],
            },
          ],
        },
      }),
      'utf8',
    );
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
  });

  afterEach(() => {
    resetXopcDatabaseSingletonForTest();
    rmSync(tempDir, { recursive: true, force: true });
  });

  function createFixture() {
    const recordsStore = new SpaceRecordsStore();
    const emittedDeltas: Array<{ appId: string; extensionId: string; collection: string; records: SpaceRecord[] }> = [];
    const app = {
      id: 'app-habit-1',
      extensionId: 'local-habit-1',
      name: 'Habit Streak',
      workspaceRoot,
      enabled: true,
      installationState: 'installed' as const,
    };

    const service = {
      get: (id: string) => (id === app.id ? app : null),
      findByExtensionId: (extId: string) => (extId === app.extensionId ? app : null),
      list: () => [app],
      records: recordsStore,
      emitRecordDelta: vi.fn((event: { appId: string; extensionId: string; collection: string; records: SpaceRecord[] }) => {
        emittedDeltas.push(event);
      }),
      listStoreApps: vi.fn(async () => ({
        items: [],
        source: 'local-catalog' as const,
        storeReachable: false,
        meta: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
      })),
      installFromStore: vi.fn(async () => ({ app, alreadyInstalled: false })),
    };

    const tool = createXopcUseTool({
      getLocalAppService: () => service as never,
      getCurrentAgentId: () => 'main',
    });

    return { app, recordsStore, emittedDeltas, service, tool };
  }

  it('registers records_collections on the product dispatcher alongside CRUD capabilities', () => {
    const { service } = createFixture();
    const dispatcher = createProductDispatcher(undefined, {
      getLocalApps: () => service as never,
    });
    const ctx = {
      principalId: 'agent:main',
      surface: 'agent' as const,
      scopes: ['gateway.admin'] as const,
      authorize: () => true,
    };
    expect(dispatcher.describe('xopc.local_apps.records_collections', ctx).effect).toBe('read');
    expect(dispatcher.describe('xopc.local_apps.records_list', ctx).effect).toBe('read');
    expect(dispatcher.describe('xopc.local_apps.records_upsert', ctx).effect).toBe('local-write');
    expect(dispatcher.describe('xopc.local_apps.records_delete', ctx).effect).toBe('local-write');
  });

  it('discovers declared and stored collections and supports dryRun, upsert, list, delete, and delta events via xopc_use', async () => {
    const { app, recordsStore, emittedDeltas, tool } = createFixture();

    // Seed an undeclared stored collection from the app UI side.
    recordsStore.upsert(app.extensionId, 'notes_extra', { recordId: 'n1', data: { text: 'hello' } }, 'user');

    // Discover collections using localAppId alias.
    const discovered = parseToolOutput(
      await tool.execute('call-cols', {
        mode: 'local_app',
        command: 'records_collections',
        args: { localAppId: app.id },
      }),
    );
    expect(discovered.appId).toBe(app.id);
    expect(discovered.extensionId).toBe(app.extensionId);
    expect(discovered.collections).toHaveLength(1);
    expect(discovered.collections[0].name).toBe('habits');
    expect(discovered.storedCollections).toEqual(['notes_extra']);
    expect(discovered.collectionNames).toEqual(['habits', 'notes_extra']);

    // dryRun validates without mutating SQLite or emitting deltas.
    const dryUpsert = parseToolOutput(
      await tool.execute('call-dry', {
        mode: 'local_app',
        command: 'records_upsert',
        dryRun: true,
        args: {
          localAppId: app.id,
          collection: 'habits',
          recordId: 'h1',
          data: { name: 'Read 15m' },
        },
      }),
    );
    expect(dryUpsert.dryRun).toBe(true);
    expect(recordsStore.list(app.extensionId, 'habits').records).toHaveLength(0);
    expect(emittedDeltas).toHaveLength(0);

    // Real upsert works with implicit toolCallId idempotencyKey and emits local_app.records.delta.
    const created = parseToolOutput(
      await tool.execute('call-upsert-1', {
        mode: 'local_app',
        command: 'records_upsert',
        args: {
          localAppId: app.id,
          collection: 'habits',
          recordId: 'h1',
          data: { name: 'Read 15m' },
        },
      }),
    );
    expect(created.record.recordId).toBe('h1');
    expect(created.record.version).toBe(1);
    expect(created.record.updatedBy).toBe('agent');
    expect(emittedDeltas).toHaveLength(1);
    expect(emittedDeltas[0]).toMatchObject({
      appId: app.id,
      extensionId: app.extensionId,
      collection: 'habits',
    });
    expect(emittedDeltas[0]?.records[0]?.recordId).toBe('h1');

    // Explicit idempotencyKey replays without emitting a duplicate delta.
    const firstKeyed = parseToolOutput(
      await tool.execute('call-upsert-2a', {
        mode: 'local_app',
        command: 'records_upsert',
        args: {
          appId: app.id,
          collection: 'habits',
          recordId: 'h1',
          data: { name: 'Read 20m' },
          expectedVersion: 1,
          idempotencyKey: 'habit-update-v2',
        },
      }),
    );
    expect(firstKeyed.record.version).toBe(2);
    expect(emittedDeltas).toHaveLength(2);

    const replayedKeyed = parseToolOutput(
      await tool.execute('call-upsert-2b', {
        mode: 'local_app',
        command: 'records_upsert',
        args: {
          appId: app.id,
          collection: 'habits',
          recordId: 'h1',
          data: { name: 'Read 20m' },
          expectedVersion: 1,
          idempotencyKey: 'habit-update-v2',
        },
      }),
    );
    expect(replayedKeyed.record.version).toBe(2);
    expect(emittedDeltas).toHaveLength(2);

    // Stale expectedVersion surfaces as CapabilityError REVISION_CONFLICT.
    await expect(
      tool.execute('call-conflict', {
        mode: 'local_app',
        command: 'records_upsert',
        args: {
          appId: app.id,
          collection: 'habits',
          recordId: 'h1',
          data: { name: 'Stale write' },
          expectedVersion: 1,
        },
      }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' } satisfies Partial<CapabilityError>);

    // List reads back the record cleanly using extensionId.
    const listed = parseToolOutput(
      await tool.execute('call-list', {
        mode: 'local_app',
        command: 'records_list',
        args: { extensionId: app.extensionId, collection: 'habits' },
      }),
    );
    expect(listed.records).toHaveLength(1);
    expect(listed.records[0].data).toEqual({ name: 'Read 20m' });

    // Soft delete works and emits delta.
    const deleted = parseToolOutput(
      await tool.execute('call-del', {
        mode: 'local_app',
        command: 'records_delete',
        args: {
          localAppId: app.id,
          collection: 'habits',
          recordId: 'h1',
          expectedVersion: 2,
        },
      }),
    );
    expect(deleted.record.version).toBe(3);
    expect(deleted.record.deletedAtMs).toBeTypeOf('number');
    expect(emittedDeltas).toHaveLength(3);
    expect(recordsStore.list(app.extensionId, 'habits').records).toHaveLength(0);
  });

  it('advertises records_collections, store_search, and store_install in the xopc_use command schema', () => {
    const { tool } = createFixture();
    const commandDescription = (tool.parameters as { properties: { command: { description: string } } }).properties.command.description;
    expect(commandDescription).toContain('records_collections');
    expect(commandDescription).toContain('store_search');
    expect(commandDescription).toContain('store_install');
  });
});
