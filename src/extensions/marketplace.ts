/**
 * Extension marketplace catalog from xopc-store (portable `plugin` and native `extension` packages).
 * Base URL: `XOPC_SKILLS_STORE_URL` → `gateway.skillsStoreBaseUrl` → `https://store.xopc.ai`.
 */

import { loadConfig } from '../config/loader.js';
import { createLogger } from '../utils/logger.js';
import { resolveConnectedPlatformEndpoint } from '../platform/resolution.js';

const log = createLogger('ExtensionMarketplace');

const DEFAULT_STORE_BASE = 'https://store.xopc.ai';
const CACHE_TTL_MS = 5 * 60 * 1000;
const STORE_PAGE_SIZE = 50;
const STORE_PACKAGE_TYPES = ['plugin', 'extension'] as const;
type StorePackageType = typeof STORE_PACKAGE_TYPES[number];

export interface RegistryEntry {
  id: string;
  name: string;
  description?: string;
  npmPackage: string;
  version?: string;
  categories?: string[];
  tags?: string[];
  verified?: boolean;
  homepage?: string;
  author?: string;
  branding?: { iconUrl: string; iconSha256: string };
  localizations?: Partial<Record<'en' | 'zh-CN', { displayName: string; description?: string }>>;
  packageType?: 'plugin' | 'extension';
}

export interface ExtensionRegistryFile {
  version: number;
  extensions: RegistryEntry[];
}

let cache: {
  storeBase: string;
  catalogs: Partial<Record<StorePackageType, { at: number; entries: RegistryEntry[] }>>;
} | undefined;

/** Resolved xopc-store base (same order as skills marketplace). */
export function getExtensionMarketplaceStoreBaseUrl(): string {
  return normalizeStoreBaseUrl();
}

function normalizeStoreBaseUrl(): string {
  const env = process.env.XOPC_SKILLS_STORE_URL?.trim();
  if (env) {
    try {
      return new URL(env).toString().replace(/\/$/, '');
    } catch {
      // fall through
    }
  }
  const fromPlatform = resolveConnectedPlatformEndpoint('storeApi');
  if (fromPlatform) return fromPlatform.replace(/\/+$/, '');
  try {
    const fromCfg = loadConfig().gateway?.skillsStoreBaseUrl?.trim();
    if (fromCfg) {
      try {
        return new URL(fromCfg).toString().replace(/\/$/, '');
      } catch {
        // fall through
      }
    }
  } catch {
    /* ignore config load edge cases */
  }
  return DEFAULT_STORE_BASE;
}

function titleCaseSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(' ');
}

interface StoreCatalogPage {
  items?: Array<{
    name?: string;
    description?: string | null;
    latestVersion?: string;
    author?: { username?: string | null };
    publisher?: { verification?: 'community' | 'verified' };
    branding?: { iconUrl?: string; iconSha256?: string };
    localizations?: Partial<Record<'en' | 'zh-CN', { displayName: string; description?: string }>>;
  }>;
  meta?: { totalPages?: number };
}

async function fetchPackageCatalogFromStore(
  storeBase: string,
  packageType: StorePackageType,
): Promise<RegistryEntry[] | undefined> {
  const listUrl = new URL(`${storeBase}/api/v1/packages`);
  listUrl.searchParams.set('type', packageType);
  listUrl.searchParams.set('pageSize', String(STORE_PAGE_SIZE));
  const signal = AbortSignal.timeout(20_000);
  const entries = new Map<string, RegistryEntry>();
  let totalPages = 1;
  try {
    for (let page = 1; page <= totalPages; page++) {
      listUrl.searchParams.set('page', String(page));
      const res = await fetch(listUrl, { signal });
      if (!res.ok) {
        log.warn({ status: res.status, url: listUrl.href }, 'Store extension catalog request failed');
        return undefined;
      }
      const raw = await res.json() as StoreCatalogPage;
      if (!Array.isArray(raw.items)) throw new Error('Store extension catalog is missing items');
      const pages = raw.meta?.totalPages;
      if (pages !== undefined && Number.isSafeInteger(pages) && pages >= 1) totalPages = pages;
      for (const it of raw.items) {
        const name = typeof it.name === 'string' ? it.name.trim() : '';
        if (!name) continue;
        const author = it.author?.username ?? undefined;
        const localizations = Object.fromEntries(
          (['en', 'zh-CN'] as const).flatMap(locale => {
            const value = it.localizations?.[locale];
            return typeof value?.displayName === 'string' && value.displayName.trim()
              ? [[locale, { displayName: value.displayName.trim(), ...(typeof value.description === 'string' && value.description.trim() ? { description: value.description.trim() } : {}) }]]
              : [];
          }),
        ) as RegistryEntry['localizations'];
        entries.set(name, {
          id: name,
          name: localizations?.en?.displayName ?? titleCaseSlug(name),
          description: typeof it.description === 'string' ? it.description : undefined,
          npmPackage: name,
          version: typeof it.latestVersion === 'string' ? it.latestVersion : undefined,
          author,
          ...(typeof it.branding?.iconUrl === 'string' && typeof it.branding.iconSha256 === 'string'
            ? { branding: { iconUrl: it.branding.iconUrl, iconSha256: it.branding.iconSha256 } }
            : {}),
          ...(localizations && Object.keys(localizations).length ? { localizations } : {}),
          verified: it.publisher?.verification === 'verified' || author === 'xopcai',
          packageType,
        });
      }
    }
    return [...entries.values()];
  } catch (err) {
    log.warn({ err, url: listUrl.href }, 'Store extension catalog fetch failed');
    return undefined;
  }
}

export async function fetchRegistry(forceRefresh = false): Promise<ExtensionRegistryFile> {
  const now = Date.now();
  const storeBase = normalizeStoreBaseUrl();
  if (cache?.storeBase !== storeBase) cache = { storeBase, catalogs: {} };
  const { catalogs } = cache;

  const results = await Promise.all(STORE_PACKAGE_TYPES.map(async (packageType) => {
    const previous = catalogs[packageType];
    if (!forceRefresh && previous && now - previous.at < CACHE_TTL_MS) return previous.entries;
    const entries = await fetchPackageCatalogFromStore(storeBase, packageType);
    if (!entries) return catalogs[packageType]?.entries ?? [];
    catalogs[packageType] = { at: Date.now(), entries };
    return entries;
  }));
  return { version: 1, extensions: results.flat() };
}

function matchesKeyword(entry: RegistryEntry, keyword: string): boolean {
  const k = keyword.toLowerCase();
  const hay = [
    entry.id,
    entry.name,
    entry.description ?? '',
    ...Object.values(entry.localizations ?? {}).flatMap(value => [value.displayName, value.description ?? '']),
    ...(entry.categories ?? []),
    ...(entry.tags ?? []),
    entry.npmPackage,
  ]
    .join(' ')
    .toLowerCase();
  return hay.includes(k);
}

export async function searchExtensions(keyword: string): Promise<RegistryEntry[]> {
  const reg = await fetchRegistry();
  const k = keyword.trim();
  if (!k) return reg.extensions;
  return reg.extensions.filter((e) => matchesKeyword(e, k));
}

export async function findExtension(id: string): Promise<RegistryEntry | undefined> {
  const reg = await fetchRegistry();
  return reg.extensions.find((e) => e.id === id);
}

export async function listExtensions(category?: string): Promise<RegistryEntry[]> {
  const reg = await fetchRegistry();
  if (!category?.trim()) return reg.extensions;
  const c = category.trim().toLowerCase();
  return reg.extensions.filter((e) =>
    (e.categories ?? []).some((x) => x.toLowerCase() === c),
  );
}
