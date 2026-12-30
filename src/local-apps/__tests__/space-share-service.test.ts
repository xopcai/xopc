import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetCloudCellModelAuthForTests,
  getCloudCellShareOAuthTokenRecord,
  getCloudCellShareUrl,
  ingestCloudCellShareToken,
} from '../../gateway/cloud-cell/cloud-cell-model-auth.js';
import type { HostedPublicationPublisher, HostedShareBinding, HostedShareBindingStore } from '../../share/hosted-session-share.js';
import { SpaceBlueprintService } from '../blueprint-service.js';
import { LivingSpaceShareService } from '../space-share-service.js';
import type { LocalApp } from '../types.js';

function createTempSpace(): { root: string; app: LocalApp } {
  const root = mkdtempSync(join(tmpdir(), 'xopc-space-share-test-'));
  mkdirSync(join(root, 'ui'), { recursive: true });
  writeFileSync(join(root, 'ui', 'index.html'), '<!doctype html><html><body><h1>Demo</h1></body></html>', 'utf8');
  writeFileSync(join(root, 'ui', 'styles.css'), 'body { margin: 0; }', 'utf8');
  writeFileSync(join(root, 'ui', 'app.js'), 'console.log("hi");', 'utf8');
  writeFileSync(
    join(root, 'xopc.extension.json'),
    JSON.stringify({
      id: 'local-tokyo-trip',
      name: 'Tokyo Trip',
      ui: {
        main: 'ui/index.html',
        collections: [{
          name: 'spots',
          title: 'Spots',
          fields: [{ key: 'title', type: 'string', required: true }],
        }],
      },
    }),
    'utf8',
  );
  const app: LocalApp = {
    id: 'app-tokyo',
    extensionId: 'local-tokyo-trip',
    projectId: 'proj-1',
    name: 'Tokyo Trip',
    description: 'Trip spots',
    idea: 'Plan Tokyo trip',
    status: 'installed',
    workspaceRoot: root,
    draftVersion: 1,
    activeVersion: 1,
    installationState: 'installed',
    enabled: true,
    createdAt: 1000,
    updatedAt: 1000,
  };
  return { root, app };
}

class MemoryBindingStore {
  private readonly map = new Map<string, HostedShareBinding>();
  async listBySource(kind: string, id: string) {
    return [...this.map.values()].filter((b) => b.source.kind === kind && b.source.id === id);
  }
  async upsert(binding: HostedShareBinding) {
    this.map.set(binding.id, binding);
  }
  async markRevoked(id: string) {
    const existing = this.map.get(id);
    if (existing) this.map.set(id, { ...existing, revoked: true });
  }
}

describe('LivingSpaceShareService', () => {
  let tempRoot = '';
  const prevCloudCell = process.env.XOPC_CLOUD_CELL;

  beforeEach(() => {
    __resetCloudCellModelAuthForTests();
  });

  afterEach(() => {
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = '';
    if (prevCloudCell === undefined) delete process.env.XOPC_CLOUD_CELL;
    else process.env.XOPC_CLOUD_CELL = prevCloudCell;
    __resetCloudCellModelAuthForTests();
  });

  it('publishes, updates, and syncs collaborative records into pending Inbox', async () => {
    const { root, app } = createTempSpace();
    tempRoot = root;

    const upsertedRecords: Array<{ collection: string; input: unknown; actor: string }> = [];
    const recordsMock = {
      list: vi.fn((_extId: string, collection: string) => ({
        collection,
        records: [{
          extensionId: app.extensionId,
          collection,
          recordId: 'r-1',
          data: { title: 'Shibuya' },
          version: 1,
          updatedAtMs: 1000,
          updatedBy: 'user',
          deletedAtMs: null,
          reviewState: 'accepted',
        }],
        cursorMs: 1000,
        total: 1,
        pendingInboxCount: 1,
        hasMore: false,
        nextOffset: null,
      })),
      upsert: vi.fn((_extId: string, collection: string, input: { recordId?: string; data: Record<string, unknown>; reviewState?: string }, actor: string) => {
        upsertedRecords.push({ collection, input, actor });
        return {
          record: {
            extensionId: app.extensionId,
            collection,
            recordId: input.recordId ?? 'gen-1',
            data: input.data,
            version: 1,
            updatedAtMs: 2000,
            updatedBy: actor,
            deletedAtMs: null,
            reviewState: input.reviewState ?? 'pending',
          },
          deduplicated: false,
        };
      }),
      delete: vi.fn(),
    };

    const publisherMock = {
      createPublication: vi.fn(async () => ({
        id: 'share-1',
        shareUrl: 'https://tokyo-trip-a1b2c.xopc.space',
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        maxViews: null,
        viewCount: 0,
        snapshotRevision: 1,
      })),
      refreshPublication: vi.fn(async () => ({
        id: 'share-1',
        shareUrl: 'https://tokyo-trip-a1b2c.xopc.space',
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        maxViews: null,
        viewCount: 2,
        snapshotRevision: 2,
      })),
      renewPublication: vi.fn(async () => ({
        id: 'share-1',
        title: 'Tokyo Trip',
        description: 'Trip spots',
        status: 'active' as const,
        revision: 2,
        expiresAt: new Date(Date.now() + 180 * 86_400_000).toISOString(),
        maxViews: null,
        viewCount: 2,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        kind: 'living_space' as const,
        deliveryMode: 'hosted_snapshot' as const,
        owner: { type: 'user' as const, id: 'u-1' },
        workspaceId: 'ws-1',
        createdByPrincipalId: 'pr-1',
      })),
      listLivingSpaceCollaborators: vi.fn(async () => []),
      pullLivingSpaceCollabRecords: vi.fn(async () => ({
        records: [{
          shareId: 'share-1',
          collection: 'spots',
          recordId: 'guest-rec-1',
          data: { title: 'Sensoji Temple' },
          version: 1,
          updatedAtMs: 2500,
          actorType: 'collaborator' as const,
          actorLabel: 'bob@example.com',
          deletedAtMs: null,
        }],
        cursorMs: 2500,
      })),
    };

    const blueprints = new SpaceBlueprintService({
      localApps: {
        create: vi.fn() as never,
        install: vi.fn() as never,
        records: recordsMock as never,
        layout: { getLayout: vi.fn(), patchLayout: vi.fn() } as never,
      },
    });
    const emit = vi.fn();
    const service = new LivingSpaceShareService({
      records: recordsMock as never,
      blueprints,
      emit,
      bindings: new MemoryBindingStore() as unknown as HostedShareBindingStore,
      publisherFactory: () => publisherMock as unknown as HostedPublicationPublisher,
    });

    const published = await service.publishOrUpdate(app, {
      spaceMode: 'collaborative',
      accessPolicy: 'link_edit',
      publicCollections: ['spots'],
    });
    expect(published.shareUrl).toBe('https://tokyo-trip-a1b2c.xopc.space');
    expect(published.spaceMeta?.subdomainSlug).toBe('tokyo-trip-a1b2c');
    expect(publisherMock.createPublication).toHaveBeenCalledTimes(1);

    const updated = await service.publishOrUpdate(app, { spaceMode: 'collaborative' });
    expect(updated.snapshotRevision).toBe(2);
    expect(publisherMock.refreshPublication).toHaveBeenCalledTimes(1);

    const renewed = await service.renew(app.id, 180 * 86_400_000);
    expect(publisherMock.renewPublication).toHaveBeenCalledWith('share-1', 180 * 86_400_000);
    expect(Date.parse(renewed.expiresAt)).toBeGreaterThan(Date.now() + 170 * 86_400_000);

    // Also supports renewing a recently-expired (but unrevoked) binding in place
    await (service as unknown as { bindings: MemoryBindingStore }).bindings.upsert({
      ...renewed,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const revived = await service.renew(app.id, 90 * 86_400_000);
    expect(Date.parse(revived.expiresAt)).toBeGreaterThan(Date.now() + 170 * 86_400_000);

    const synced = await service.syncCollaborativeRecords(app, { reviewMode: 'inbox' });
    expect(synced.imported).toBe(1);
    expect(upsertedRecords).toHaveLength(1);
    expect(upsertedRecords[0]?.input).toMatchObject({
      recordId: 'guest-rec-1',
      reviewState: 'pending',
      sourceOrigin: { sourceKind: 'guest_share', guestName: 'bob@example.com' },
    });
    expect(emit).toHaveBeenCalledWith('local_app.records.delta', expect.objectContaining({ collection: 'spots' }));
  });

  it('rejects non-xopc.space URLs in fetchRemoteBlueprint to prevent SSRF', async () => {
    const blueprints = new SpaceBlueprintService({ localApps: {} as never });
    const service = new LivingSpaceShareService({
      records: {} as never,
      blueprints,
      bindings: new MemoryBindingStore() as unknown as HostedShareBindingStore,
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });

    await expect(service.fetchRemoteBlueprint('https://evil.example/__space_api__/blueprint')).rejects.toThrow(/xopc\.space/);
    await expect(service.fetchRemoteBlueprint('https://demo.xopc.space/not-blueprint')).rejects.toThrow(/blueprint endpoint/);
  });

  it('rejects symbolic links inside ui/ during publish', async () => {
    const { root, app } = createTempSpace();
    tempRoot = root;
    const secretFile = join(root, 'secret.txt');
    writeFileSync(secretFile, 'top-secret', 'utf8');
    symlinkSync(secretFile, join(root, 'ui', 'leak.txt'));

    const blueprints = new SpaceBlueprintService({ localApps: {} as never });
    const service = new LivingSpaceShareService({
      records: {} as never,
      blueprints,
      bindings: new MemoryBindingStore() as unknown as HostedShareBindingStore,
      publisherFactory: () => ({} as unknown as HostedPublicationPublisher),
    });

    await expect(service.publishOrUpdate(app)).rejects.toThrow(/Symbolic links are not allowed/);
  });

  it('ingests Cloud Cell share token and URL only in Cloud Cell mode', () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    expect(ingestCloudCellShareToken('header.payload.sig', 'https://share.xopc.ai/')).toBe(true);
    expect(getCloudCellShareOAuthTokenRecord()?.provider).toBe('xopc-share');
    expect(getCloudCellShareOAuthTokenRecord()?.access).toBe('header.payload.sig');
    expect(getCloudCellShareUrl()).toBe('https://share.xopc.ai');
  });
});
