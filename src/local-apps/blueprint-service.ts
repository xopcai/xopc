import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  SpaceBlueprintExportSchema,
  SpaceBlueprintImportRequestSchema,
  SpaceCollectionSchema,
  type SpaceBlueprintExport,
  type SpaceBlueprintImportRequest,
  type SpaceBlueprintImportResponse,
  type SpaceBlueprintUiFile,
  type SpaceCollection,
  type SpaceRecord,
} from '@xopcai/gateway-contract';

import { CapabilityError } from '../capabilities/runtime/errors.js';
import { createLogger } from '../utils/logger.js';
import { readDeclaredFeedsFromWorkspace, type SpaceFeedStore } from './feed-store.js';
import type { SpacesLayoutStore } from './layout-store.js';
import { readCollectionsFromWorkspace, type SpaceRecordsStore } from './records-store.js';
import { readDeclaredRecipesFromWorkspace, type SpaceRecipeStore } from './recipe-store.js';
import type { LocalApp } from './types.js';

const log = createLogger('LocalApps:BlueprintService');

const UI_FILE_PATHS: ReadonlyArray<SpaceBlueprintUiFile['path']> = [
  'ui/index.html',
  'ui/styles.css',
  'ui/app.js',
];

const UNSAFE_HTML_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /<script[^>]*\bsrc\s*=\s*["']https?:\/\//i, reason: 'External remote scripts are forbidden in Space blueprints' },
  { re: /<script(?![^>]*\bsrc\s*=)[^>]*>[\s\S]*?\S/i, reason: 'Inline <script> blocks are forbidden in Space blueprints' },
  { re: /<iframe[^>]*\bsrc\s*=\s*["']https?:\/\//i, reason: 'External remote iframes are forbidden in Space blueprints' },
  { re: /\bon[a-z]+\s*=\s*["']/i, reason: 'Inline DOM event handlers (on*=) are forbidden in Space blueprints' },
];

export interface SpaceBlueprintLocalAppAdapter {
  create(input: { name: string; idea: string; description?: string }): LocalApp;
  install(appId: string): Promise<unknown>;
  records: SpaceRecordsStore;
  layout: SpacesLayoutStore;
  feeds: SpaceFeedStore;
  recipes: SpaceRecipeStore;
}

export interface SpaceBlueprintServiceDeps {
  localApps: SpaceBlueprintLocalAppAdapter;
  emit?: (event: string, payload: unknown) => void;
}

function toSafeSlug(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/^local-/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);
  return slug || 'custom-space';
}

function buildSyntheticSampleRow(collection: SpaceCollection): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  const today = new Date().toISOString().slice(0, 10);
  for (const field of collection.fields) {
    if (field.default !== undefined) {
      row[field.key] = field.default;
      continue;
    }
    switch (field.type) {
      case 'string':
        row[field.key] = `示例 ${field.label ?? field.key}`;
        break;
      case 'number':
        row[field.key] = 100;
        break;
      case 'boolean':
        row[field.key] = false;
        break;
      case 'date':
        row[field.key] = today;
        break;
      case 'enum':
        row[field.key] = field.values?.[0] ?? 'default';
        break;
      case 'json':
        row[field.key] = {};
        break;
    }
  }
  return row;
}

function assertSafeBlueprintUiFiles(files: readonly SpaceBlueprintUiFile[]): void {
  const htmlFile = files.find((f) => f.path === 'ui/index.html');
  if (!htmlFile) {
    throw new CapabilityError('INVALID_INPUT', 'Blueprint must include ui/index.html');
  }
  for (const { re, reason } of UNSAFE_HTML_PATTERNS) {
    if (re.test(htmlFile.content)) {
      throw new CapabilityError('FORBIDDEN', reason);
    }
  }
}

export class SpaceBlueprintService {
  constructor(private readonly deps: SpaceBlueprintServiceDeps) {}

  /**
   * Exports a strictly sanitized `.xopc-space.json` blueprint.
   * Zero real user records, zero connector account/connection IDs, zero secrets, and zero host paths.
   */
  exportBlueprint(app: Pick<LocalApp, 'id' | 'extensionId' | 'name' | 'description' | 'icon' | 'workspaceRoot'>): SpaceBlueprintExport {
    const collections = readCollectionsFromWorkspace(app.workspaceRoot);
    const feeds = readDeclaredFeedsFromWorkspace(app.workspaceRoot).map((feed) => ({
      ...feed,
      // Strip any concrete private defaultUrl that might carry user query params.
      ...(feed.defaultUrl ? { defaultUrl: stripQueryAndHash(feed.defaultUrl) } : {}),
    }));
    const recipes = readDeclaredRecipesFromWorkspace(app.workspaceRoot);

    const uiFiles: SpaceBlueprintUiFile[] = [];
    for (const relPath of UI_FILE_PATHS) {
      const fullPath = join(app.workspaceRoot, relPath);
      if (existsSync(fullPath)) {
        uiFiles.push({
          path: relPath,
          content: readFileSync(fullPath, 'utf8'),
        });
      }
    }
    if (uiFiles.length === 0) {
      throw new CapabilityError('NOT_FOUND', 'Space UI files are missing and cannot be exported');
    }

    // Generate synthetic sample records purely from schema definitions (never real local_app_records).
    const sampleRecords: Record<string, Array<Record<string, unknown>>> = {};
    for (const collection of collections) {
      sampleRecords[collection.name] = [buildSyntheticSampleRow(collection)];
    }

    return SpaceBlueprintExportSchema.parse({
      schemaVersion: 1,
      format: 'xopc-space-blueprint',
      slug: toSafeSlug(app.extensionId),
      name: app.name.slice(0, 80),
      description: (app.description ?? '').slice(0, 500),
      ...(app.icon ? { icon: app.icon } : {}),
      collections,
      feeds,
      recipes,
      uiFiles,
      sampleRecords,
      exportedAtMs: Date.now(),
    });
  }

  async importBlueprint(rawRequest: SpaceBlueprintImportRequest): Promise<SpaceBlueprintImportResponse> {
    const request = SpaceBlueprintImportRequestSchema.parse(rawRequest);
    const bp = request.blueprint;
    assertSafeBlueprintUiFiles(bp.uiFiles);

    const parsedCollections: SpaceCollection[] = [];
    for (const rawCol of bp.collections) {
      const checked = SpaceCollectionSchema.safeParse(rawCol);
      if (checked.success) parsedCollections.push(checked.data);
    }

    const appName = (request.name ?? bp.name).trim().slice(0, 60);
    const created = this.deps.localApps.create({
      name: appName,
      idea: bp.description || `Imported from blueprint ${bp.slug}`,
      description: bp.description || undefined,
    });

    // Write sanitized UI files and update manifest collections/feeds/recipes (preserving host-owned main entry).
    for (const file of bp.uiFiles) {
      const target = join(created.workspaceRoot, file.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.content, 'utf8');
    }

    const manifestPath = join(created.workspaceRoot, 'xopc.extension.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        ui?: Record<string, unknown>;
      };
      manifest.ui = {
        ...(manifest.ui ?? {}),
        permissions: ['theme', 'storage'],
        collections: parsedCollections,
        feeds: bp.feeds,
        recipes: bp.recipes,
      };
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    }

    await this.deps.localApps.install(created.id);

    // Register feeds and recipes strictly DISABLED by default so imported blueprints never auto-run external I/O.
    let registeredFeedCount = 0;
    for (const feed of bp.feeds) {
      this.deps.localApps.feeds.ensureFromDeclaration(created.id, created.extensionId, feed, {
        enabled: false,
        autoAccept: false,
      });
      registeredFeedCount += 1;
    }

    let registeredRecipeCount = 0;
    for (const recipe of bp.recipes) {
      this.deps.localApps.recipes.ensureFromDeclaration(created.id, created.extensionId, recipe, {
        enabled: false,
      });
      registeredRecipeCount += 1;
    }

    let seededSampleCount = 0;
    if (request.seedSampleRecords) {
      const byName = new Map(parsedCollections.map((c) => [c.name, c]));
      for (const [colName, rows] of Object.entries(bp.sampleRecords)) {
        const schema = byName.get(colName);
        for (const row of rows.slice(0, 10)) {
          try {
            const outcome = this.deps.localApps.records.upsert(
              created.extensionId,
              colName,
              { data: row as SpaceRecord['data'], reviewState: 'accepted' },
              'agent',
              schema,
            );
            if (!outcome.deduplicated) seededSampleCount += 1;
          } catch (error) {
            log.warn({ err: error, appId: created.id, colName }, 'Skipped malformed sample row during blueprint import');
          }
        }
      }
    }

    if (request.autoPinDesktop) {
      const currentLayout = this.deps.localApps.layout.getLayout();
      if (!currentLayout.desktopPins.includes(created.extensionId)) {
        const nextLayout = this.deps.localApps.layout.patchLayout({
          desktopPins: [created.extensionId, ...currentLayout.desktopPins].slice(0, 50),
        });
        this.deps.emit?.('spaces.layout.updated', nextLayout);
      }
    }

    return {
      appId: created.id,
      extensionId: created.extensionId,
      name: created.name,
      seededSampleCount,
      registeredFeedCount,
      registeredRecipeCount,
      openRoute: `/extensions/${encodeURIComponent(created.extensionId)}`,
    };
  }
}

function stripQueryAndHash(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.search = '';
    parsed.hash = '';
    return parsed.href;
  } catch {
    return rawUrl;
  }
}
