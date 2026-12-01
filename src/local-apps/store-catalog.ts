import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type {
  StoreAppCatalogItem,
  StoreAppCatalogResponse,
  StoreAppDetail,
} from '@xopcai/gateway-contract';

import {
  downloadAppStoreZipBuffer,
  fetchStoreAppPackageDetail,
  listAppPackages,
  resolveExtensionsStoreBaseUrl,
  resolveAppZipDownloadUrl,
  type SkillsStorePackageListItem,
  type StoreAppPackageMeta,
} from '../agent/skills/marketplace/adapters/store/store-api-client.js';
import type { Config } from '../config/schema.js';
import { createLogger } from '../utils/logger.js';
import {
  packAppDirectoryToZip,
  verifyAppDirectory,
  type AppPackageManifest,
} from './app-pack.js';
import type { LocalApp } from './types.js';

const log = createLogger('LocalApps:StoreCatalog');

export interface StoreAppListParams {
  q?: string;
  category?: string;
  sort?: 'downloads' | 'newest';
  page?: number;
  pageSize?: number;
}

export interface ResolvedStoreAppDownload {
  packageName: string;
  version: string;
  sha256: string;
  verified: boolean;
  source: 'store' | 'local-catalog';
  displayName: string;
  description: string;
  buffer: Buffer;
}

interface LocalCatalogEntry {
  dir: string;
  name: string;
  manifest: AppPackageManifest;
  permissions: string[];
  collections: string[];
  riskTier: StoreAppCatalogItem['riskTier'];
  readme: string | null;
}

function resolveDefaultLocalCatalogDir(): string | null {
  const envDir = process.env.XOPC_APP_STORE_LOCAL_DIR?.trim();
  if (envDir) {
    const resolved = resolve(envDir);
    return existsSync(resolved) ? resolved : null;
  }
  // Auto-discover `<repoRoot>/catalog/apps` for local dev and offline bundled fallback.
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(currentDir, 'catalog/apps'),
    resolve(currentDir, '../../catalog/apps'),
    resolve(currentDir, '../../../catalog/apps'),
    resolve(process.cwd(), 'catalog/apps'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      return candidate;
    }
  }
  return null;
}

function readLocalCatalogEntries(): LocalCatalogEntry[] {
  const dir = resolveDefaultLocalCatalogDir();
  if (!dir) return [];
  const entries: LocalCatalogEntry[] = [];
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (!item.isDirectory() || item.name.startsWith('.')) continue;
    const appDir = join(dir, item.name);
    const verified = verifyAppDirectory(appDir);
    if (!verified.ok || !verified.manifest) {
      log.warn({ dir: appDir, errors: verified.errors }, 'Skipping invalid local official app catalog entry');
      continue;
    }
    const readmePath = join(appDir, 'README.md');
    entries.push({
      dir: appDir,
      name: verified.manifest.id,
      manifest: verified.manifest,
      permissions: verified.permissions,
      collections: verified.collections,
      riskTier: verified.riskTier,
      readme: existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : null,
    });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

function compareSemver(a: string | undefined, b: string | undefined): number {
  if (!a || !b) return 0;
  const pa = a.split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a === b ? 0 : (a > b ? 1 : -1);
}

function attachInstalledState(
  item: Omit<StoreAppCatalogItem, 'installedAppId' | 'installedVersion' | 'installedCustomized' | 'updateAvailable'>,
  installedApps: readonly LocalApp[],
): StoreAppCatalogItem {
  const matches = installedApps.filter(
    (app) => app.sourceKind === 'store' && app.storePackageName === item.name,
  );
  const managed = matches.find((app) => !app.customized) ?? matches[0];
  if (!managed) {
    return {
      ...item,
      updateAvailable: false,
    };
  }
  const updateAvailable = !managed.customized
    && Boolean(managed.storeVersion)
    && compareSemver(item.latestVersion, managed.storeVersion) > 0;
  return {
    ...item,
    installedAppId: managed.id,
    installedVersion: managed.storeVersion,
    installedCustomized: Boolean(managed.customized),
    updateAvailable,
  };
}

function readLocalIconDataUrl(appDir: string, iconRel: string | undefined): string | undefined {
  if (!iconRel) return undefined;
  const norm = iconRel.replace(/\\/g, '/').trim();
  if (!norm || norm.startsWith('/') || norm.includes('..')) return undefined;
  const fullPath = resolve(appDir, norm);
  if (!existsSync(fullPath)) return undefined;
  const ext = norm.toLowerCase().split('.').pop();
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'svg' ? 'image/svg+xml' : null;
  if (!mime) return undefined;
  try {
    const bytes = readFileSync(fullPath);
    if (bytes.length === 0 || bytes.length > 128 * 1024) return undefined;
    return `data:${mime};base64,${bytes.toString('base64')}`;
  } catch {
    return undefined;
  }
}

function mapLocalCatalogEntryToItem(
  entry: LocalCatalogEntry,
  installedApps: readonly LocalApp[],
): StoreAppCatalogItem {
  const loc = entry.manifest.localizations;
  const zh = loc?.['zh-CN'];
  const en = loc?.en;
  const iconUrl = readLocalIconDataUrl(entry.dir, entry.manifest.branding?.icon);
  return attachInstalledState(
    {
      name: entry.name,
      displayName: zh?.displayName ?? en?.displayName ?? entry.manifest.name,
      description: zh?.description ?? en?.description ?? entry.manifest.description ?? '',
      ...(loc ? { localizations: loc } : {}),
      category: entry.manifest.categories?.[0],
      categories: entry.manifest.categories ?? [],
      tags: entry.manifest.tags ?? [],
      latestVersion: entry.manifest.version,
      downloads: 0,
      verified: true,
      author: 'xopcai',
      ...(iconUrl ? { iconUrl } : {}),
      source: 'local-catalog',
      riskTier: entry.riskTier,
      permissions: entry.permissions,
      collections: entry.collections,
      recommendedMobilePin: Boolean(entry.manifest.ui.recommendedMobilePin),
    },
    installedApps,
  );
}

function mapStorePackageToItem(
  raw: SkillsStorePackageListItem & {
    publisher?: { verification?: 'community' | 'verified' };
    appMeta?: StoreAppPackageMeta;
  },
  installedApps: readonly LocalApp[],
): StoreAppCatalogItem {
  const loc = raw.localizations;
  const displayName = loc?.['zh-CN']?.displayName ?? loc?.en?.displayName ?? raw.name;
  const description = loc?.['zh-CN']?.description ?? loc?.en?.description ?? raw.description ?? '';
  const verified = raw.publisher?.verification === 'verified' || raw.author?.username === 'xopcai';
  return attachInstalledState(
    {
      name: raw.name,
      displayName,
      description,
      ...(loc ? { localizations: loc } : {}),
      category: raw.category ?? raw.categories?.[0] ?? undefined,
      categories: raw.categories ?? (raw.category ? [raw.category] : []),
      tags: raw.tags ?? [],
      latestVersion: raw.latestVersion ?? '1.0.0',
      downloads: raw.downloads ?? 0,
      verified,
      author: raw.author?.username,
      iconUrl: raw.branding?.iconUrl,
      source: 'store',
      riskTier: raw.appMeta?.riskTier ?? 'local-only',
      permissions: raw.appMeta?.permissions ?? ['theme', 'storage'],
      collections: raw.appMeta?.collections ?? [],
      recommendedMobilePin: Boolean(raw.appMeta?.recommendedMobilePin),
    },
    installedApps,
  );
}

function matchesFilter(item: StoreAppCatalogItem, params: StoreAppListParams): boolean {
  if (params.category?.trim()) {
    const cat = params.category.trim().toLowerCase();
    const cats = [item.category, ...item.categories].filter(Boolean).map((c) => c!.toLowerCase());
    if (!cats.includes(cat)) return false;
  }
  if (params.q?.trim()) {
    const q = params.q.trim().toLowerCase();
    const hay = [
      item.name,
      item.displayName,
      item.description,
      ...Object.values(item.localizations ?? {}).flatMap((l) => [l?.displayName ?? '', l?.description ?? '']),
      ...item.categories,
      ...item.tags,
      ...item.collections,
    ].join(' ').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export async function listStoreAppCatalog(
  config: Config,
  installedApps: readonly LocalApp[],
  params: StoreAppListParams = {},
): Promise<StoreAppCatalogResponse> {
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.max(1, Math.min(100, Math.floor(params.pageSize ?? 50)));
  const storeBase = resolveExtensionsStoreBaseUrl(config);
  const localEntries = readLocalCatalogEntries();
  const localItems = localEntries.map((entry) => mapLocalCatalogEntryToItem(entry, installedApps));

  let storeReachable = false;
  let remoteItems: StoreAppCatalogItem[] = [];
  if (!process.env.XOPC_APP_STORE_LOCAL_ONLY) {
    try {
      const response = await listAppPackages(storeBase, {
        q: params.q,
        category: params.category,
        sort: params.sort,
        page,
        pageSize,
      });
      storeReachable = true;
      remoteItems = (response.items ?? []).map((item) =>
        mapStorePackageToItem(item as SkillsStorePackageListItem, installedApps),
      );
      if (remoteItems.length > 0) {
        // Merge any local catalog items not yet published to store so official apps stay discoverable.
        const remoteNames = new Set(remoteItems.map((item) => item.name));
        const extraLocal = localItems
          .filter((item) => !remoteNames.has(item.name) && matchesFilter(item, params));
        const merged = [...remoteItems, ...extraLocal];
        return {
          items: merged,
          source: extraLocal.length > 0 ? 'mixed' : 'store',
          storeReachable: true,
          meta: {
            page: response.meta?.page ?? page,
            pageSize: response.meta?.pageSize ?? pageSize,
            total: (response.meta?.total ?? remoteItems.length) + extraLocal.length,
            totalPages: Math.max(1, Math.ceil(((response.meta?.total ?? remoteItems.length) + extraLocal.length) / pageSize)),
          },
        };
      }
    } catch (err) {
      log.warn({ err, storeBase }, 'Failed to fetch type=app catalog from xopc-store; falling back to local catalog');
    }
  }

  const filteredLocal = localItems.filter((item) => matchesFilter(item, params));
  const start = (page - 1) * pageSize;
  const paged = filteredLocal.slice(start, start + pageSize);
  return {
    items: paged,
    source: 'local-catalog',
    storeReachable,
    meta: {
      page,
      pageSize,
      total: filteredLocal.length,
      totalPages: Math.max(1, Math.ceil(filteredLocal.length / pageSize)),
    },
  };
}

export async function getStoreAppCatalogDetail(
  config: Config,
  installedApps: readonly LocalApp[],
  packageName: string,
): Promise<StoreAppDetail | null> {
  const cleanName = packageName.trim();
  if (!cleanName) return null;
  const storeBase = resolveExtensionsStoreBaseUrl(config);

  if (!process.env.XOPC_APP_STORE_LOCAL_ONLY) {
    try {
      const pkg = await fetchStoreAppPackageDetail(storeBase, cleanName);
      const baseItem = mapStorePackageToItem(
        {
          id: pkg.id,
          name: pkg.name,
          type: pkg.type,
          description: pkg.description,
          localizations: pkg.localizations as SkillsStorePackageListItem['localizations'],
          downloads: pkg.downloads,
          author: pkg.author,
          latestVersion: pkg.latestVersion.version,
          updatedAt: pkg.latestVersion.publishedAt,
          category: pkg.category,
          categories: pkg.categories,
          tags: pkg.tags,
          branding: pkg.branding,
          publisher: pkg.publisher,
          appMeta: pkg.appMeta,
        } as SkillsStorePackageListItem & {
          publisher?: { verification?: 'community' | 'verified' };
          appMeta?: StoreAppPackageMeta;
        },
        installedApps,
      );
      return {
        ...baseItem,
        readme: pkg.readme,
        changelog: pkg.latestVersion.changelog,
        publishedAt: pkg.latestVersion.publishedAt,
        ...(pkg.latestVersion.sha256 ? { sha256: pkg.latestVersion.sha256 } : {}),
      };
    } catch {
      // Fall through to local catalog lookup.
    }
  }

  const localEntry = readLocalCatalogEntries().find((entry) => entry.name === cleanName);
  if (!localEntry) return null;
  const baseItem = mapLocalCatalogEntryToItem(localEntry, installedApps);
  return {
    ...baseItem,
    readme: localEntry.readme,
    changelog: null,
  };
}

export async function downloadOrPackStoreApp(
  config: Config,
  packageName: string,
  version?: string,
): Promise<ResolvedStoreAppDownload> {
  const cleanName = packageName.trim();
  if (!cleanName) throw new Error('Package name is required');
  const storeBase = resolveExtensionsStoreBaseUrl(config);

  if (!process.env.XOPC_APP_STORE_LOCAL_ONLY) {
    try {
      const resolved = await resolveAppZipDownloadUrl(storeBase, cleanName, version);
      const buffer = await downloadAppStoreZipBuffer(storeBase, resolved.downloadUrl, resolved.sha256);
      const loc = resolved.pkg.localizations;
      const displayName = loc?.['zh-CN']?.displayName ?? loc?.en?.displayName ?? resolved.pkg.name;
      const description = loc?.['zh-CN']?.description ?? loc?.en?.description ?? resolved.pkg.description ?? '';
      return {
        packageName: cleanName,
        version: resolved.version,
        sha256: resolved.sha256 ?? '',
        verified: resolved.verified,
        source: 'store',
        displayName,
        description,
        buffer,
      };
    } catch (err) {
      // Fall back to local official catalog only if the package exists locally.
      const localEntry = readLocalCatalogEntries().find((entry) => entry.name === cleanName);
      if (!localEntry) {
        throw err;
      }
      log.warn({ err, packageName: cleanName }, 'Falling back to local official catalog package');
    }
  }

  const localEntry = readLocalCatalogEntries().find((entry) => entry.name === cleanName);
  if (!localEntry) {
    throw new Error(`App package not found in store or local catalog: ${cleanName}`);
  }
  const packed = packAppDirectoryToZip(localEntry.dir);
  const loc = packed.manifest.localizations;
  return {
    packageName: cleanName,
    version: packed.manifest.version,
    sha256: packed.sha256,
    verified: true,
    source: 'local-catalog',
    displayName: loc?.['zh-CN']?.displayName ?? loc?.en?.displayName ?? packed.manifest.name,
    description: loc?.['zh-CN']?.description ?? loc?.en?.description ?? packed.manifest.description ?? '',
    buffer: packed.buffer,
  };
}
