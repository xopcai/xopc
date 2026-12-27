import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import {
  SpaceBlueprintExportSchema,
  type SpaceBlueprintExport,
  type SpaceCollection,
  type SpaceRecord,
} from '@xopcai/gateway-contract';

import { CredentialResolver } from '../auth/credentials.js';
import { CapabilityError } from '../capabilities/runtime/errors.js';
import { extensionAssetMimeType } from '../gateway/hono/lib/extension-assets.js';
import {
  HostedPublicationPublisher,
  HostedShareBindingStore,
  type HostedLivingSpaceMeta,
  type HostedPublicationAssetSource,
  type HostedShareBinding,
  type HostedSpaceCollaboratorSummary,
} from '../share/hosted-session-share.js';
import { createLogger } from '../utils/logger.js';
import type { SpaceBlueprintService } from './blueprint-service.js';
import { readCollectionsFromWorkspace, type SpaceRecordsStore } from './records-store.js';
import type { LocalApp } from './types.js';

const log = createLogger('LocalApps:SpaceShare');

const MAX_SPACE_FILES = 150;
const MAX_SPACE_TOTAL_BYTES = 18 * 1024 * 1024;
const DEFAULT_TTL_MS = 90 * 86_400_000;
const MAX_TTL_MS = 365 * 86_400_000;

export interface PublishLivingSpaceOptions {
  spaceMode?: 'snapshot' | 'collaborative';
  accessPolicy?: 'public_ro' | 'link_edit' | 'invite_only';
  allowGuestSandboxPlay?: boolean;
  allowRemix?: boolean;
  includeRealRecords?: boolean;
  publicCollections?: string[];
  appSlug?: string;
  authorDisplayName?: string;
  ttlMs?: number;
  maxViews?: number | null;
}

export interface SpaceShareStatusResponse {
  active: boolean;
  hostedShareConnected: boolean;
  binding: HostedShareBinding | null;
  collections: SpaceCollection[];
  collaborators: HostedSpaceCollaboratorSummary[];
}

export interface SpaceCollabSyncResult {
  pulled: number;
  imported: number;
  skipped: number;
  pendingInboxCount: number;
  cursorMs: number;
}

function sha256Buffer(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

function collectSpaceUiFiles(rootDir: string): string[] {
  const uiDir = join(rootDir, 'ui');
  if (!existsSync(uiDir)) return [];
  if (lstatSync(uiDir).isSymbolicLink()) {
    throw new CapabilityError('FORBIDDEN', 'Symbolic links are not allowed for Space ui/ directory');
  }
  const realRoot = realpathSync(resolve(rootDir));
  const realUi = realpathSync(uiDir);
  const out: string[] = [];

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = join(dir, entry.name);
      const st = lstatSync(fullPath);
      if (st.isSymbolicLink()) {
        throw new CapabilityError('FORBIDDEN', `Symbolic links are not allowed in hosted Spaces: ${entry.name}`);
      }
      const realPath = realpathSync(fullPath);
      const relFromUi = relative(realUi, realPath).split('\\').join('/');
      if (!relFromUi || relFromUi.startsWith('..')) continue;
      const rel = relative(realRoot, realPath).split('\\').join('/');
      if (!rel.startsWith('ui/') || rel.includes('..')) continue;
      if (st.isDirectory()) {
        walk(realPath);
      } else if (st.isFile()) {
        if (/\.(?:map|env)$/i.test(rel)) continue;
        out.push(rel);
      }
    }
  };

  walk(realUi);
  return out.sort();
}

function extractSubdomainSlug(shareUrl: string): string | undefined {
  try {
    const hostname = new URL(shareUrl).hostname.toLowerCase();
    const parts = hostname.split('.');
    return parts.length >= 3 ? parts[0] : undefined;
  } catch {
    return undefined;
  }
}

export interface LivingSpaceShareDeps {
  records: SpaceRecordsStore;
  blueprints: SpaceBlueprintService;
  emit?: (event: string, payload: unknown) => void;
  publisherFactory?: () => HostedPublicationPublisher;
  bindings?: HostedShareBindingStore;
  fetchImpl?: typeof fetch;
}

export class LivingSpaceShareService {
  private readonly bindings: HostedShareBindingStore;
  private readonly publisherFactory: () => HostedPublicationPublisher;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly deps: LivingSpaceShareDeps) {
    this.bindings = deps.bindings ?? new HostedShareBindingStore();
    this.publisherFactory = deps.publisherFactory ?? (() => new HostedPublicationPublisher());
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  private async findActiveBinding(appId: string): Promise<HostedShareBinding | null> {
    const list = await this.bindings.listBySource('living_space', appId);
    const active = list.find((item) => !item.revoked && Date.parse(item.expiresAt) > Date.now());
    return active ?? null;
  }

  private async findLatestUnrevokedBinding(appId: string): Promise<HostedShareBinding | null> {
    const list = await this.bindings.listBySource('living_space', appId);
    const latest = list.find((item) => !item.revoked);
    return latest ?? null;
  }

  async getStatus(app: LocalApp): Promise<SpaceShareStatusResponse> {
    const collections = readCollectionsFromWorkspace(app.workspaceRoot);
    const hostedShareConnected = Boolean(await new CredentialResolver().loadOAuthToken('xopc-share').catch(() => null));
    const binding = await this.findActiveBinding(app.id);
    if (!binding) {
      return { active: false, hostedShareConnected, binding: null, collections, collaborators: [] };
    }
    let collaborators: HostedSpaceCollaboratorSummary[] = [];
    if (hostedShareConnected && binding.spaceMeta?.spaceMode === 'collaborative') {
      try {
        collaborators = await this.publisherFactory().listLivingSpaceCollaborators(binding.id);
      } catch {
        collaborators = [];
      }
    }
    return { active: true, hostedShareConnected, binding, collections, collaborators };
  }

  async publishOrUpdate(
    app: LocalApp,
    options: PublishLivingSpaceOptions = {},
  ): Promise<HostedShareBinding> {
    const collections = readCollectionsFromWorkspace(app.workspaceRoot);
    const allCollectionNames = collections.map((c) => c.name);
    const existing = await this.findActiveBinding(app.id);

    const spaceMode = options.spaceMode ?? existing?.spaceMeta?.spaceMode ?? 'snapshot';
    const accessPolicy = options.accessPolicy ?? existing?.spaceMeta?.accessPolicy ?? (spaceMode === 'collaborative' ? 'link_edit' : 'public_ro');
    const allowGuestSandboxPlay = options.allowGuestSandboxPlay ?? existing?.spaceMeta?.allowGuestSandboxPlay ?? true;
    const allowRemix = options.allowRemix ?? existing?.spaceMeta?.allowRemix ?? true;
    const publicCollections = (options.publicCollections ?? existing?.spaceMeta?.allowedCollections ?? allCollectionNames)
      .filter((name) => allCollectionNames.includes(name));

    const relFiles = collectSpaceUiFiles(app.workspaceRoot);
    if (relFiles.length === 0) {
      throw new CapabilityError('INVALID_INPUT', 'Space contains no UI files under ui/');
    }
    if (relFiles.length > MAX_SPACE_FILES) {
      throw new CapabilityError('INVALID_INPUT', `Space exceeds maximum file count (${MAX_SPACE_FILES})`);
    }

    let entrypoint = 'ui/index.html';
    const manifestPath = join(app.workspaceRoot, 'xopc.extension.json');
    if (existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { ui?: { main?: unknown } };
        if (typeof parsed.ui?.main === 'string' && parsed.ui.main.startsWith('ui/')) {
          entrypoint = parsed.ui.main;
        }
      } catch {
        // Default entrypoint
      }
    }

    let totalBytes = 0;
    const manifestFiles: Array<{ id: string; path: string; mimeType: string; size: number; sha256: string }> = [];
    const assets: HostedPublicationAssetSource[] = [];

    for (let i = 0; i < relFiles.length; i += 1) {
      const rel = relFiles[i]!;
      const fullPath = join(app.workspaceRoot, rel);
      const stat = statSync(fullPath);
      totalBytes += stat.size;
      if (totalBytes > MAX_SPACE_TOTAL_BYTES) {
        throw new CapabilityError('INVALID_INPUT', 'Space assets exceed hosted share size limit');
      }
      const raw = readFileSync(fullPath);
      const assetId = `ui_${i + 1}`;
      manifestFiles.push({
        id: assetId,
        path: rel,
        mimeType: extensionAssetMimeType(rel),
        size: raw.byteLength,
        sha256: sha256Buffer(raw),
      });
      assets.push({ id: assetId, path: fullPath, size: raw.byteLength });
    }

    // Build sanitized blueprint asset (zero real user data) for 1-click Remix
    let blueprintAsset: { id: string; mimeType: 'application/json'; size: number; sha256: string } | undefined;
    let exportedBlueprint: SpaceBlueprintExport | null = null;
    if (allowRemix) {
      try {
        exportedBlueprint = this.deps.blueprints.exportBlueprint(app);
        const bpBytes = Buffer.from(JSON.stringify(exportedBlueprint), 'utf8');
        blueprintAsset = {
          id: 'space_blueprint',
          mimeType: 'application/json',
          size: bpBytes.byteLength,
          sha256: sha256Buffer(bpBytes),
        };
        assets.push({ id: blueprintAsset.id, buffer: bpBytes, size: bpBytes.byteLength });
      } catch {
        // Blueprint export optional if Space doesn't conform to standard uiFiles
      }
    }

    // Build snapshot records asset (either selected real accepted records or synthetic samples)
    const snapshotRecords: Record<string, Array<{
      extensionId: string;
      collection: string;
      recordId: string;
      data: Record<string, unknown>;
      version: number;
      updatedAtMs: number;
      updatedBy: string;
      deletedAtMs: null;
      reviewState: 'accepted';
    }>> = {};

    const includeReal = options.includeRealRecords ?? true;
    for (const col of publicCollections) {
      if (includeReal) {
        const listed = this.deps.records.list(app.extensionId, col, {
          includeDeleted: false,
          reviewState: 'accepted',
          limit: 500,
        });
        snapshotRecords[col] = listed.records.map((rec) => ({
          extensionId: `shared-${app.id}`,
          collection: rec.collection,
          recordId: rec.recordId,
          data: rec.data,
          version: rec.version,
          updatedAtMs: rec.updatedAtMs,
          updatedBy: 'user',
          deletedAtMs: null,
          reviewState: 'accepted',
        }));
      } else if (exportedBlueprint?.sampleRecords?.[col]) {
        snapshotRecords[col] = exportedBlueprint.sampleRecords[col]!.map((row, idx) => ({
          extensionId: `shared-${app.id}`,
          collection: col,
          recordId: `sample-${idx + 1}`,
          data: row,
          version: 1,
          updatedAtMs: Date.now(),
          updatedBy: 'user',
          deletedAtMs: null,
          reviewState: 'accepted',
        }));
      } else {
        snapshotRecords[col] = [];
      }
    }

    const recordsBytes = Buffer.from(JSON.stringify(snapshotRecords), 'utf8');
    const snapshotRecordsAsset = {
      id: 'space_snapshot_records',
      mimeType: 'application/json' as const,
      size: recordsBytes.byteLength,
      sha256: sha256Buffer(recordsBytes),
    };
    assets.push({ id: snapshotRecordsAsset.id, buffer: recordsBytes, size: recordsBytes.byteLength });

    const manifest = {
      schemaVersion: 1 as const,
      kind: 'living_space' as const,
      title: app.name.slice(0, 200),
      description: app.description?.trim() ? app.description.trim().slice(0, 1000) : undefined,
      authorDisplayName: options.authorDisplayName?.trim() || undefined,
      appSlug: options.appSlug?.trim() || app.extensionId.replace(/^local-/, ''),
      snapshotAt: new Date().toISOString(),
      entrypoint,
      spaceMode,
      accessPolicy,
      allowGuestSandboxPlay,
      allowRemix: Boolean(allowRemix && blueprintAsset),
      collections,
      publicCollections,
      files: manifestFiles,
      snapshotRecordsAsset,
      ...(blueprintAsset ? { blueprintAsset } : {}),
    };

    const publisher = this.publisherFactory();
    const nowIso = new Date().toISOString();
    const result = existing
      ? await publisher.refreshPublication(
        existing.id,
        existing.snapshotRevision,
        existing.shareUrl,
        { kind: 'living_space', manifest, assets },
      )
      : await publisher.createPublication(
        { kind: 'living_space', manifest, assets },
        {
          ttlMs: Math.min(MAX_TTL_MS, Math.max(60_000, options.ttlMs ?? DEFAULT_TTL_MS)),
          maxViews: options.maxViews ?? null,
        },
      );

    const spaceMeta: HostedLivingSpaceMeta = {
      subdomainSlug: existing?.spaceMeta?.subdomainSlug ?? extractSubdomainSlug(result.shareUrl),
      spaceMode,
      accessPolicy,
      allowGuestSandboxPlay,
      allowRemix: Boolean(allowRemix && blueprintAsset),
      allowedCollections: publicCollections,
      lastCollabCursorMs: existing?.spaceMeta?.lastCollabCursorMs ?? 0,
      lastSyncedAtMs: existing?.spaceMeta?.lastSyncedAtMs,
    };

    const binding: HostedShareBinding = {
      ...result,
      kind: 'living_space',
      source: { kind: 'living_space', id: app.id, version: nowIso },
      revisionSources: {
        ...(existing?.revisionSources ?? {}),
        [String(result.snapshotRevision)]: { kind: 'living_space', id: app.id, version: nowIso },
      },
      workspaceContext: { workspaceRoot: app.workspaceRoot },
      spaceMeta,
      title: app.name,
      description: app.description ?? null,
      attachmentCount: assets.length,
      attachmentIds: assets.map((a) => a.id),
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
      revoked: false,
    };

    await this.bindings.upsert(binding);
    return binding;
  }

  async updatePolicy(
    appId: string,
    patch: {
      spaceMode?: 'snapshot' | 'collaborative';
      accessPolicy?: 'public_ro' | 'link_edit' | 'invite_only';
      allowedCollections?: string[];
    },
  ): Promise<HostedShareBinding> {
    const existing = await this.findActiveBinding(appId);
    if (!existing) throw new CapabilityError('NOT_FOUND', 'No active hosted share for this Space');
    await this.publisherFactory().updateLivingSpacePolicy(existing.id, patch);
    const updated: HostedShareBinding = {
      ...existing,
      spaceMeta: {
        subdomainSlug: existing.spaceMeta?.subdomainSlug ?? extractSubdomainSlug(existing.shareUrl),
        spaceMode: patch.spaceMode ?? existing.spaceMeta?.spaceMode ?? 'snapshot',
        accessPolicy: patch.accessPolicy ?? existing.spaceMeta?.accessPolicy ?? 'public_ro',
        allowGuestSandboxPlay: existing.spaceMeta?.allowGuestSandboxPlay ?? true,
        allowRemix: existing.spaceMeta?.allowRemix ?? true,
        allowedCollections: patch.allowedCollections ?? existing.spaceMeta?.allowedCollections ?? [],
        lastCollabCursorMs: existing.spaceMeta?.lastCollabCursorMs ?? 0,
        lastSyncedAtMs: existing.spaceMeta?.lastSyncedAtMs,
      },
      updatedAt: new Date().toISOString(),
    };
    await this.bindings.upsert(updated);
    return updated;
  }

  async revoke(appId: string): Promise<{ revoked: boolean }> {
    const existing = await this.findActiveBinding(appId);
    if (!existing) return { revoked: false };
    await this.publisherFactory().revokePublication(existing.id);
    await this.bindings.markRevoked(existing.id);
    return { revoked: true };
  }

  async renew(appId: string, ttlMs?: number): Promise<HostedShareBinding> {
    const existing = await this.findLatestUnrevokedBinding(appId);
    if (!existing) throw new CapabilityError('NOT_FOUND', 'No hosted share found for this Space');
    const requestedTtlMs = ttlMs !== undefined
      ? Math.min(MAX_TTL_MS, Math.max(60_000, ttlMs))
      : DEFAULT_TTL_MS;
    const item = await this.publisherFactory().renewPublication(existing.id, requestedTtlMs);
    const updated: HostedShareBinding = {
      ...existing,
      expiresAt: item.expiresAt,
      updatedAt: item.updatedAt ?? new Date().toISOString(),
    };
    await this.bindings.upsert(updated);
    return updated;
  }

  async listCollaborators(appId: string): Promise<HostedSpaceCollaboratorSummary[]> {
    const existing = await this.findActiveBinding(appId);
    if (!existing) throw new CapabilityError('NOT_FOUND', 'No active hosted share for this Space');
    return this.publisherFactory().listLivingSpaceCollaborators(existing.id);
  }

  async inviteCollaborator(
    appId: string,
    input: { email: string; role: 'viewer' | 'editor' },
  ): Promise<{ collaborator: HostedSpaceCollaboratorSummary; inviteCode: string; inviteUrl: string | null }> {
    const existing = await this.findActiveBinding(appId);
    if (!existing) throw new CapabilityError('NOT_FOUND', 'No active hosted share for this Space');
    return this.publisherFactory().inviteLivingSpaceCollaborator(existing.id, input);
  }

  async revokeCollaborator(appId: string, email: string): Promise<void> {
    const existing = await this.findActiveBinding(appId);
    if (!existing) throw new CapabilityError('NOT_FOUND', 'No active hosted share for this Space');
    await this.publisherFactory().revokeLivingSpaceCollaborator(existing.id, email);
  }

  /**
   * Pulls external collaborator record mutations from `xopc-share` into this Space's
   * local `local_app_records` store, defaulting to `reviewState: 'pending'` (Inbox review).
   */
  async syncCollaborativeRecords(
    app: LocalApp,
    options: { reviewMode?: 'inbox' | 'auto_accept'; pushOwnerRecords?: boolean } = {},
  ): Promise<SpaceCollabSyncResult> {
    const existing = await this.findActiveBinding(app.id);
    if (!existing) throw new CapabilityError('NOT_FOUND', 'No active hosted share for this Space');
    const publisher = this.publisherFactory();
    const collections = readCollectionsFromWorkspace(app.workspaceRoot);
    const schemaByName = new Map(collections.map((c) => [c.name, c]));

    const sinceMs = existing.spaceMeta?.lastCollabCursorMs ?? 0;
    const pulled = await publisher.pullLivingSpaceCollabRecords(existing.id, sinceMs, 500);
    const reviewState = options.reviewMode === 'auto_accept' ? 'accepted' : 'pending';

    let imported = 0;
    let skipped = 0;
    let latestPendingCount = 0;
    const groupedDelta = new Map<string, SpaceRecord[]>();

    for (const remote of pulled.records) {
      if (remote.actorType === 'owner') {
        skipped += 1;
        continue;
      }
      const schema = schemaByName.get(remote.collection);
      if (remote.deletedAtMs) {
        try {
          const outcome = this.deps.records.delete(app.extensionId, remote.collection, remote.recordId, 'user', {
            clientMutationId: `collab-del:${existing.id}:${remote.collection}:${remote.recordId}:v${remote.version}`,
          });
          if (!outcome.deduplicated && outcome.record) {
            imported += 1;
            const list = groupedDelta.get(remote.collection) ?? [];
            list.push(outcome.record);
            groupedDelta.set(remote.collection, list);
          } else {
            skipped += 1;
          }
        } catch (err) {
          log.warn({ err, appId: app.id, collection: remote.collection, recordId: remote.recordId }, 'Skipped collaborative delete during Space sync');
          skipped += 1;
        }
        continue;
      }

      try {
        const outcome = this.deps.records.upsert(
          app.extensionId,
          remote.collection,
          {
            recordId: remote.recordId,
            data: remote.data as SpaceRecord['data'],
            clientMutationId: `collab-up:${existing.id}:${remote.collection}:${remote.recordId}:v${remote.version}`,
            reviewState,
            sourceOrigin: {
              sourceKind: 'guest_share',
              externalId: `${existing.id}:${remote.recordId}:v${remote.version}`,
              url: existing.shareUrl,
              guestName: remote.actorLabel?.slice(0, 80) || 'Collaborator',
              capturedAtMs: remote.updatedAtMs,
            },
          },
          'agent',
          schema,
        );
        if (!outcome.deduplicated) {
          imported += 1;
          const list = groupedDelta.get(remote.collection) ?? [];
          list.push(outcome.record);
          groupedDelta.set(remote.collection, list);
        } else {
          skipped += 1;
        }
      } catch (err) {
        log.warn({ err, appId: app.id, collection: remote.collection, recordId: remote.recordId }, 'Skipped collaborative upsert during Space sync');
        skipped += 1;
      }
    }

    for (const [collection, records] of groupedDelta) {
      this.deps.emit?.('local_app.records.delta', {
        appId: app.id,
        extensionId: app.extensionId,
        collection,
        records,
      });
    }

    const trackedCollections = existing.spaceMeta?.allowedCollections?.length
      ? existing.spaceMeta.allowedCollections
      : collections.map((c) => c.name);
    for (const col of trackedCollections) {
      latestPendingCount += this.deps.records.list(app.extensionId, col, { reviewState: 'pending', limit: 1 }).pendingInboxCount ?? 0;
    }

    if (options.pushOwnerRecords) {
      const allowedCols = existing.spaceMeta?.allowedCollections ?? collections.map((c) => c.name);
      const ownerRecords: Array<{ collection: string; recordId: string; data: Record<string, unknown> }> = [];
      for (const col of allowedCols) {
        const list = this.deps.records.list(app.extensionId, col, { includeDeleted: false, reviewState: 'accepted', limit: 200 });
        for (const rec of list.records) {
          ownerRecords.push({ collection: rec.collection, recordId: rec.recordId, data: rec.data });
        }
      }
      if (ownerRecords.length > 0) {
        await publisher.pushLivingSpaceCollabRecords(existing.id, ownerRecords.slice(0, 200));
      }
    }

    const nextCursor = Math.max(sinceMs, pulled.cursorMs);
    await this.bindings.upsert({
      ...existing,
      spaceMeta: {
        subdomainSlug: existing.spaceMeta?.subdomainSlug ?? extractSubdomainSlug(existing.shareUrl),
        spaceMode: existing.spaceMeta?.spaceMode ?? 'collaborative',
        accessPolicy: existing.spaceMeta?.accessPolicy ?? 'link_edit',
        allowGuestSandboxPlay: existing.spaceMeta?.allowGuestSandboxPlay ?? true,
        allowRemix: existing.spaceMeta?.allowRemix ?? true,
        allowedCollections: existing.spaceMeta?.allowedCollections ?? [],
        lastCollabCursorMs: nextCursor,
        lastSyncedAtMs: Date.now(),
      },
      updatedAt: new Date().toISOString(),
    });

    return {
      pulled: pulled.records.length,
      imported,
      skipped,
      pendingInboxCount: latestPendingCount,
      cursorMs: nextCursor,
    };
  }

  /**
   * SSRF-guarded fetch of a sanitized `.xopc-space.json` blueprint from a hosted
   * `*.xopc.space` Space for 1-click Remix import.
   */
  async fetchRemoteBlueprint(rawUrl: string): Promise<SpaceBlueprintExport> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      throw new CapabilityError('INVALID_INPUT', 'Invalid blueprint URL');
    }
    const allowedSuffix = (process.env.XOPC_SPACE_PUBLIC_HOST_SUFFIX ?? 'xopc.space').toLowerCase().replace(/^\.+/, '');
    const hostname = parsed.hostname.toLowerCase();
    const isAllowedLocalTest = process.env.NODE_ENV === 'test' && (hostname === '127.0.0.1' || hostname === 'localhost');
    if (
      !isAllowedLocalTest
      && (parsed.protocol !== 'https:' || (!hostname.endsWith(`.${allowedSuffix}`) && hostname !== allowedSuffix))
    ) {
      throw new CapabilityError('FORBIDDEN', `Remote Remix blueprints must be hosted on *.${allowedSuffix}`);
    }
    if (parsed.pathname !== '/__space_api__/blueprint') {
      throw new CapabilityError('FORBIDDEN', 'Invalid Space blueprint endpoint path');
    }

    const res = await this.fetchImpl(parsed.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new CapabilityError('UNAVAILABLE', `Failed to load remote Space blueprint (${res.status})`);
    }
    const json = await res.json().catch(() => null);
    const checked = SpaceBlueprintExportSchema.safeParse(json);
    if (!checked.success) {
      throw new CapabilityError('INVALID_INPUT', 'Remote blueprint payload is invalid');
    }
    return checked.data;
  }
}
