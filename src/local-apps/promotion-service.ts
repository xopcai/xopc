import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  SpaceCaptureRequestSchema,
  SpacePromoteRequestSchema,
  type SpaceCaptureRequest,
  type SpaceCaptureResponse,
  type SpaceCollection,
  type SpacePromoteRequest,
  type SpacePromoteResponse,
  type SpaceRecord,
  type SpaceRecordSourceOrigin,
} from '@xopcai/gateway-contract';

import { createLogger } from '../utils/logger.js';
import type { SpacesLayoutStore } from './layout-store.js';
import { readCollectionsFromWorkspace, type SpaceRecordsStore } from './records-store.js';
import type { LocalApp } from './types.js';

const log = createLogger('LocalApps:PromotionService');

function mapSignalToCollectionData(
  signal: { title?: string; url?: string; summary?: string; date?: string; extra?: Record<string, unknown> },
  schema?: SpaceCollection,
): Record<string, unknown> {
  if (!schema) {
    return {
      ...(signal.title ? { title: signal.title } : {}),
      ...(signal.url ? { url: signal.url } : {}),
      ...(signal.summary ? { note: signal.summary } : {}),
      ...(signal.date ? { date: signal.date } : {}),
      ...(signal.extra ?? {}),
    };
  }
  const out: Record<string, unknown> = {};
  for (const field of schema.fields) {
    if (signal.extra && signal.extra[field.key] !== undefined) {
      out[field.key] = signal.extra[field.key];
      continue;
    }
    const lower = field.key.toLowerCase();
    if (field.type === 'string') {
      if ((lower.includes('title') || lower.includes('name') || lower.includes('merchant') || lower.includes('item')) && signal.title) {
        out[field.key] = signal.title;
      } else if ((lower.includes('url') || lower.includes('link') || lower.includes('source')) && signal.url) {
        out[field.key] = signal.url;
      } else if ((lower.includes('note') || lower.includes('summary') || lower.includes('excerpt') || lower.includes('body')) && signal.summary) {
        out[field.key] = signal.summary;
      } else if (field.default !== undefined) {
        out[field.key] = field.default;
      } else if (field.required) {
        out[field.key] = signal.title || signal.summary || signal.url || 'Untitled';
      }
    } else if (field.type === 'date') {
      if (signal.date) out[field.key] = signal.date;
      else if (field.required) out[field.key] = new Date().toISOString().slice(0, 10);
    } else if (field.type === 'boolean') {
      out[field.key] = typeof field.default === 'boolean' ? field.default : false;
    } else if (field.type === 'number') {
      if (typeof field.default === 'number') out[field.key] = field.default;
      else if (field.required) out[field.key] = 0;
    } else if (field.type === 'enum') {
      if (typeof field.default === 'string') out[field.key] = field.default;
      else if (field.required && field.values?.[0]) out[field.key] = field.values[0];
    }
  }
  return out;
}

export interface SpacePromotionLocalAppAdapter {
  list(): LocalApp[];
  get(appId: string): LocalApp | null;
  findByExtensionId(extensionId: string): LocalApp | null;
  create(input: { name: string; idea: string; description?: string }): LocalApp;
  install(appId: string): Promise<unknown>;
  installFromStore?(input: { packageName: string; remix?: boolean }): Promise<LocalApp>;
  listStoreCatalog?(params?: { q?: string; pageSize?: number }): Promise<{ items: Array<{ name: string; verified: boolean }> }>;
  records: SpaceRecordsStore;
  layout: SpacesLayoutStore;
}

export interface SpacePromotionDeps {
  localApps: SpacePromotionLocalAppAdapter;
  emit?: (event: string, payload: unknown) => void;
}

interface ExtractedPromotionSeed {
  name: string;
  idea: string;
  collection: SpaceCollection;
  records: Array<{ data: Record<string, unknown>; sourceOrigin: SpaceRecordSourceOrigin; dedupeKey: string }>;
  storeMatchHint?: string;
}

function cleanTitle(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim().replace(/\s+/g, ' ');
  if (!trimmed) return fallback;
  return trimmed.slice(0, 40);
}

function derivePromotionSeed(request: SpacePromoteRequest): ExtractedPromotionSeed {
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);

  if (request.payload.kind === 'browser_tabs') {
    const tabs = request.payload.tabs;
    const defaultName = cleanTitle(request.title ?? tabs[0]?.title, '网页专题空间');
    const combinedText = `${defaultName} ${request.userGoal ?? ''} ${tabs.map((t) => t.title).join(' ')}`;
    const isTravel = /旅行|旅游|行程|东京|京都|日本|机票|酒店|travel|trip|itinerary|flight|hotel/i.test(combinedText);
    const isPrice = /价格|降价|比价|购物|商品|优惠|price|shop|buy|deal/i.test(combinedText);

    const collection: SpaceCollection = {
      name: 'items',
      title: isTravel ? '行程与攻略收藏' : isPrice ? '比价与关注清单' : '专题收集',
      fields: [
        { key: 'title', type: 'string', label: '标题', required: true },
        { key: 'url', type: 'string', label: '来源链接' },
        { key: 'status', type: 'enum', label: '状态', values: ['待整理', '进行中', '已完成'], default: '待整理' },
        { key: 'note', type: 'string', label: '摘要笔记' },
        { key: 'date', type: 'date', label: '收集日期' },
      ],
    };

    const records = tabs.map((tab) => ({
      data: {
        title: tab.title.slice(0, 180),
        url: tab.url,
        status: '待整理',
        note: (tab.excerpt ?? '').slice(0, 500),
        date: today,
      },
      dedupeKey: `promo-tab:${createHash('sha256').update(tab.url).digest('hex').slice(0, 24)}`,
      sourceOrigin: {
        sourceKind: 'promotion' as const,
        title: tab.title.slice(0, 200),
        url: tab.url,
        excerpt: tab.excerpt?.slice(0, 240),
        capturedAtMs: now,
      },
    }));

    return {
      name: defaultName,
      idea: request.userGoal?.trim() || `由 ${tabs.length} 个浏览器标签页升格生成的「${defaultName}」专属活空间`,
      collection,
      records,
      storeMatchHint: isTravel ? 'travel-budget' : undefined,
    };
  }

  if (request.payload.kind === 'ui_surface') {
    const defaultName = cleanTitle(request.title ?? request.payload.title, '常驻交互空间');
    const collection: SpaceCollection = {
      name: 'entries',
      title: '核心条目',
      fields: [
        { key: 'title', type: 'string', label: '标题', required: true },
        { key: 'status', type: 'enum', label: '状态', values: ['待处理', '进行中', '已完成'], default: '待处理' },
        { key: 'note', type: 'string', label: '详情' },
        { key: 'date', type: 'date', label: '日期' },
      ],
    };

    const records: ExtractedPromotionSeed['records'] = [];
    const dataModel = request.payload.dataModel ?? {};
    for (const [key, value] of Object.entries(dataModel)) {
      if (Array.isArray(value)) {
        for (let idx = 0; idx < Math.min(value.length, 20); idx += 1) {
          const row = value[idx];
          if (row && typeof row === 'object' && !Array.isArray(row)) {
            const obj = row as Record<string, unknown>;
            const rowTitle = String(obj.title ?? obj.name ?? obj.label ?? `${key} #${idx + 1}`).slice(0, 180);
            const rowNote = String(obj.summary ?? obj.note ?? obj.description ?? '').slice(0, 500);
            records.push({
              data: { title: rowTitle, status: '待处理', note: rowNote, date: today },
              dedupeKey: `promo-surface:${request.payload.surfaceId}:${key}:${idx}`,
              sourceOrigin: {
                sourceKind: 'promotion',
                externalId: request.payload.surfaceId,
                title: defaultName,
                excerpt: rowNote.slice(0, 240) || rowTitle.slice(0, 240),
                capturedAtMs: now,
              },
            });
          }
        }
      }
    }
    if (records.length === 0 && request.payload.fallbackMarkdown?.trim()) {
      records.push({
        data: {
          title: defaultName,
          status: '待处理',
          note: request.payload.fallbackMarkdown.trim().slice(0, 1000),
          date: today,
        },
        dedupeKey: `promo-surface:${request.payload.surfaceId}:summary`,
        sourceOrigin: {
          sourceKind: 'promotion',
          externalId: request.payload.surfaceId,
          title: defaultName,
          excerpt: request.payload.fallbackMarkdown.trim().slice(0, 240),
          capturedAtMs: now,
        },
      });
    }

    return {
      name: defaultName,
      idea: request.userGoal?.trim() || `从对话交互卡片「${defaultName}」升格的常驻空间`,
      collection,
      records,
    };
  }

  const fallbackName = cleanTitle(request.title, '专属常驻空间');
  const summaryText =
    request.payload.kind === 'conversation'
      ? (request.payload.summary ?? '')
      : '';

  const collection: SpaceCollection = {
    name: 'items',
    title: '记录项',
    fields: [
      { key: 'title', type: 'string', label: '标题', required: true },
      { key: 'status', type: 'enum', label: '状态', values: ['待处理', '进行中', '已完成'], default: '待处理' },
      { key: 'note', type: 'string', label: '备注' },
      { key: 'date', type: 'date', label: '日期' },
    ],
  };

  const records: ExtractedPromotionSeed['records'] = summaryText.trim()
    ? [{
      data: { title: fallbackName, status: '待处理', note: summaryText.trim().slice(0, 1000), date: today },
      dedupeKey: `promo-ctx:${createHash('sha256').update(summaryText.trim()).digest('hex').slice(0, 24)}`,
      sourceOrigin: {
        sourceKind: 'promotion',
        title: fallbackName,
        excerpt: summaryText.trim().slice(0, 240),
        capturedAtMs: now,
      },
    }]
    : [];

  return {
    name: fallbackName,
    idea: request.userGoal?.trim() || summaryText.trim() || `由上下文升格创建的「${fallbackName}」空间`,
    collection,
    records,
  };
}

function patchPromotedManifestAndUi(
  workspaceRoot: string,
  seed: ExtractedPromotionSeed,
): void {
  const manifestPath = join(workspaceRoot, 'xopc.extension.json');
  if (!existsSync(manifestPath)) return;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      ui?: {
        permissions?: string[];
        collections?: unknown[];
      };
    };
    manifest.ui = manifest.ui ?? {};
    const perms = new Set(manifest.ui.permissions ?? ['theme', 'storage']);
    perms.add('theme');
    perms.add('storage');
    manifest.ui.permissions = [...perms];
    manifest.ui.collections = [seed.collection];
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  } catch (error) {
    log.warn({ err: error, workspaceRoot }, 'Failed to enrich promoted manifest with collections');
  }
}

export class SpacePromotionService {
  constructor(private readonly deps: SpacePromotionDeps) {}

  async promote(rawRequest: SpacePromoteRequest): Promise<SpacePromoteResponse> {
    const request = SpacePromoteRequestSchema.parse(rawRequest);
    const seed = derivePromotionSeed(request);

    let app: LocalApp | null = null;
    let mode: SpacePromoteResponse['mode'] = 'generated_scaffold';
    let targetCollectionName = seed.collection.name;
    let targetSchema: SpaceCollection | undefined = seed.collection;

    if (request.preferStoreMatch && seed.storeMatchHint && this.deps.localApps.installFromStore) {
      try {
        const installed = await this.deps.localApps.installFromStore({
          packageName: seed.storeMatchHint,
          remix: false,
        });
        app = installed;
        mode = 'store_installed';
        const storeCollections = readCollectionsFromWorkspace(installed.workspaceRoot);
        if (storeCollections[0]) {
          targetCollectionName = storeCollections[0].name;
          targetSchema = storeCollections[0];
        }
      } catch (error) {
        log.info(
          { err: error, storeMatchHint: seed.storeMatchHint },
          'Store match unavailable during Space promotion; falling back to generated scaffold',
        );
      }
    }

    if (!app) {
      app = this.deps.localApps.create({
        name: seed.name,
        idea: seed.idea,
        description: seed.idea,
      });
      patchPromotedManifestAndUi(app.workspaceRoot, seed);
      await this.deps.localApps.install(app.id);
    }

    let seededRecordCount = 0;
    for (const entry of seed.records) {
      try {
        const mappedData =
          mode === 'store_installed'
            ? mapSignalToCollectionData(
                {
                  title: String(entry.data.title ?? seed.name),
                  url: typeof entry.data.url === 'string' ? entry.data.url : undefined,
                  summary: typeof entry.data.note === 'string' ? entry.data.note : undefined,
                  date: typeof entry.data.date === 'string' ? entry.data.date : undefined,
                },
                targetSchema,
              )
            : entry.data;
        const outcome = this.deps.localApps.records.upsert(
          app.extensionId,
          targetCollectionName,
          {
            data: mappedData as SpaceRecord['data'],
            reviewState: 'accepted',
            sourceOrigin: entry.sourceOrigin,
            feedDedupeKey: entry.dedupeKey,
          },
          'agent',
          targetSchema,
        );
        if (!outcome.deduplicated) seededRecordCount += 1;
      } catch (error) {
        log.warn({ err: error, appId: app.id }, 'Skipped record while seeding promoted Space');
      }
    }

    const configuredFeedCount = 0;

    if (request.autoPinDesktop) {
      try {
        const currentLayout = this.deps.localApps.layout.getLayout();
        if (!currentLayout.desktopPins.includes(app.extensionId)) {
          const nextLayout = this.deps.localApps.layout.patchLayout({
            desktopPins: [app.extensionId, ...currentLayout.desktopPins].slice(0, 50),
          });
          this.deps.emit?.('spaces.layout.updated', nextLayout);
        }
      } catch (error) {
        log.warn({ err: error, appId: app.id }, 'Failed to auto-pin promoted Space to desktop sidebar');
      }
    }

    const openRoute = `/extensions/${encodeURIComponent(app.extensionId)}`;
    this.deps.emit?.('local_app.promoted', {
      appId: app.id,
      extensionId: app.extensionId,
      sourceKind: request.sourceKind,
      seededRecordCount,
      configuredFeedCount,
    });

    return {
      appId: app.id,
      extensionId: app.extensionId,
      name: app.name,
      mode,
      seededRecordCount,
      configuredFeedCount,
      openRoute,
    };
  }

  capture(rawRequest: SpaceCaptureRequest): SpaceCaptureResponse {
    const request = SpaceCaptureRequestSchema.parse(rawRequest);
    const targetApp = this.resolveTargetApp(request);
    if (!targetApp) {
      throw new Error('Target Space not found for quick capture');
    }

    const collections = readCollectionsFromWorkspace(targetApp.workspaceRoot);
    const targetCollection = request.collection
      ?? collections[0]?.name
      ?? this.deps.localApps.records.listCollectionNames(targetApp.extensionId)[0]
      ?? 'inbox';
    const schema = collections.find((item) => item.name === targetCollection);

    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const data = request.data
      ? { ...request.data }
      : mapSignalToCollectionData(
          {
            title: request.title ?? request.text?.slice(0, 80) ?? request.url ?? 'Quick Capture',
            url: request.url,
            summary: request.text,
            date: today,
          },
          schema,
        );

    const sourceOrigin: SpaceRecordSourceOrigin = request.sourceOrigin ?? {
      sourceKind: 'quick_capture',
      title: (request.title ?? request.url ?? 'Quick Capture').slice(0, 200),
      ...(request.url ? { url: request.url } : {}),
      ...(request.text ? { excerpt: request.text.slice(0, 240) } : {}),
      capturedAtMs: now,
    };

    const feedDedupeKey = request.dedupeKey
      ? `capture:${request.dedupeKey.slice(0, 120)}`
      : request.url
        ? `capture:${request.channel}:${createHash('sha256').update(request.url).digest('hex').slice(0, 24)}`
        : undefined;

    const outcome = this.deps.localApps.records.upsert(
      targetApp.extensionId,
      targetCollection,
      {
        data: data as SpaceRecord['data'],
        reviewState: request.reviewState,
        sourceOrigin,
        feedDedupeKey,
      },
      'user',
      schema,
    );

    const pendingInboxCount = this.deps.localApps.records.countPendingInbox(
      targetApp.extensionId,
      targetCollection,
    );

    if (!outcome.deduplicated) {
      this.deps.emit?.('local_app.records.delta', {
        appId: targetApp.id,
        extensionId: targetApp.extensionId,
        collection: targetCollection,
        recordId: outcome.record.recordId,
        version: outcome.record.version,
        reviewState: outcome.record.reviewState ?? 'accepted',
        pendingInboxCount,
        record: outcome.record,
      });
    }

    return {
      appId: targetApp.id,
      extensionId: targetApp.extensionId,
      collection: targetCollection,
      recordId: outcome.record.recordId,
      reviewState: outcome.record.reviewState ?? 'accepted',
      deduplicated: outcome.deduplicated,
      pendingInboxCount,
    };
  }

  private resolveTargetApp(request: SpaceCaptureRequest): LocalApp | null {
    if (request.appId) {
      return this.deps.localApps.get(request.appId) ?? this.deps.localApps.findByExtensionId(request.appId);
    }
    if (request.extensionId) {
      return this.deps.localApps.findByExtensionId(request.extensionId);
    }
    const installed = this.deps.localApps.list().filter((item) => item.enabled && item.installationState === 'installed');
    return installed[0] ?? null;
  }
}
