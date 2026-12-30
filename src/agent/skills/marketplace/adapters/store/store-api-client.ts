/**
 * HTTP client for the public xopc-store-compatible REST API (packages list, detail, zip download).
 * Used by the store marketplace adapter and SSRF-safe download helpers.
 *
 * Facade: {@link ../../../skills-marketplace.js}.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';

import type { Config } from '../../../../../config/schema.js';
import { resolveConnectedPlatformEndpoint } from '../../../../../platform/resolution.js';
import { MAX_EXTENSION_STORE_ZIP_BYTES } from '../../../../../extensions/store-zip-limits.js';
import { isValidSkillId, MAX_SKILL_ZIP_BYTES } from '../../../managed-store.js';
import type { SkillMarkdownPreviewPayload } from '../../../types.js';

const DEFAULT_STORE_BASE = 'https://store.xopc.ai';

/**
 * Marketplace provider identifier. Dynamic — extensions can register additional providers
 * via `api.registerMarketplaceAdapter()`. Built-in values: 'store', 'skillhub', 'clawhub'.
 */
export type SkillsMarketplaceProvider = string;

export type MarketplaceSkillLocalizations = Partial<Record<
  'en' | 'zh-CN',
  { displayName: string; description: string }
>>;

export interface SkillsStoreListParams {
  q?: string;
  page?: number;
  pageSize?: number;
  sort?: 'downloads' | 'newest';
  /** Adapter-defined category id (exact match against package `categories`). */
  category?: string;
  /** Connector benefit filter (`understand` | `act` | `reach`). */
  benefit?: 'understand' | 'act' | 'reach';
}

/** Category option for marketplace filter chips (from adapter). */
export interface MarketplaceCategoryOption {
  id: string;
  label: string;
}

/** Mirrors xopc-store GET /api/v1/packages list response (subset used by UI). */
export interface SkillsStorePackageListItem {
  id: string;
  name: string;
  type: string;
  description: string;
  localizations?: MarketplaceSkillLocalizations;
  downloads: number;
  author: { username: string; avatarUrl: string | null };
  latestVersion?: string;
  updatedAt: string;
  /** Stable primary category id from XOPC Store. */
  category?: string | null;
  /** Taxonomy / tags from the marketplace (adapter-specific). */
  categories?: string[];
  tags?: string[];
  stars?: number;
  /** Short provenance label for the row (e.g. ClawHub). */
  sourceLabel?: string;
  branding?: { iconUrl: string; iconSha256: string };
  /** Published Connector V1 manifest, present for Store connector listings. */
  connectorManifest?: unknown;
  /** Connector source provenance metadata, present for Store connector listings. */
  sourceMeta?: {
    provider: 'official_mcp' | 'community_mcp' | 'composio' | 'cli';
    label?: string;
    official?: boolean;
    upstreamUrl?: string;
  };
  /** Connector user-value benefits (`understand` | `act` | `reach`). */
  benefits?: Array<'understand' | 'act' | 'reach'>;
  /** Published Agent metadata, present for Store agent listings. */
  agentMeta?: StoreAgentPackageMeta;
  /** Publisher trust metadata. */
  publisher?: { verification: 'community' | 'verified'; sourceRepository: string | null };
  origin?: 'community' | 'xopc_official' | 'catalog';
}

/** Unified marketplace package list item (works for all adapters). */
export type MarketplacePackageListItem = SkillsStorePackageListItem;

export interface SkillsStoreListResponse {
  items: SkillsStorePackageListItem[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
}

export function resolveSkillsStoreBaseUrl(config: Config): string {
  const env = process.env.XOPC_SKILLS_STORE_URL?.trim();
  if (env) {
    try {
      return normalizeBaseUrl(new URL(env).toString());
    } catch {
      // fall through
    }
  }
  const fromPlatform = resolveConnectedPlatformEndpoint('storeApi');
  if (fromPlatform) return normalizeBaseUrl(fromPlatform);
  const fromConfig = config.gateway?.skillsStoreBaseUrl?.trim();
  if (fromConfig) {
    try {
      return normalizeBaseUrl(new URL(fromConfig).toString());
    } catch {
      return DEFAULT_STORE_BASE;
    }
  }
  return DEFAULT_STORE_BASE;
}

export { MAX_EXTENSION_STORE_ZIP_BYTES };

/**
 * Base URL for extension downloads (defaults to skills store host — usually store.xopc.ai).
 * Override with `XOPC_EXTENSIONS_STORE_URL`.
 */
export function resolveExtensionsStoreBaseUrl(config: Config): string {
  const env = process.env.XOPC_EXTENSIONS_STORE_URL?.trim();
  if (env) {
    try {
      return normalizeBaseUrl(new URL(env).toString());
    } catch {
      // fall through
    }
  }
  return resolveSkillsStoreBaseUrl(config);
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/$/, '');
}

export function getStoreOrigin(baseUrl: string): string {
  const u = new URL(baseUrl);
  return `${u.protocol}//${u.host}`;
}

/**
 * Allow download URLs whose origin matches the configured store base (SSRF guard).
 * Production store is HTTPS-only; local dev (`http://localhost` / `127.0.0.1`) may use HTTP.
 */
export function assertDownloadUrlAllowed(downloadUrl: string, storeBaseUrl: string): URL {
  let u: URL;
  try {
    u = new URL(downloadUrl);
  } catch {
    throw new Error('Invalid download URL from store');
  }
  const allowed = new URL(storeBaseUrl);
  const localHttpDev =
    allowed.protocol === 'http:' &&
    (allowed.hostname === 'localhost' || allowed.hostname === '127.0.0.1');
  if (localHttpDev) {
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error('Download URL must use HTTP or HTTPS');
    }
  } else if (u.protocol !== 'https:') {
    throw new Error('Download URL must use HTTPS');
  }
  if (u.host !== allowed.host) {
    throw new Error('Download URL host does not match configured store host');
  }
  return u;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { Accept: 'application/json', ...init?.headers },
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = `Store request failed (${res.status})`;
    try {
      const j = JSON.parse(text) as { error?: { message?: string } };
      if (j.error?.message) msg = j.error.message;
    } catch {
      if (text) msg = text.slice(0, 200);
    }
    throw new Error(msg);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error('Store returned invalid JSON');
  }
}

export async function listSkillPackages(
  storeBaseUrl: string,
  params: SkillsStoreListParams,
): Promise<SkillsStoreListResponse> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const sp = new URLSearchParams();
  sp.set('type', 'skill');
  if (params.q?.trim()) sp.set('q', params.q.trim());
  if (params.page != null) sp.set('page', String(params.page));
  if (params.pageSize != null) sp.set('pageSize', String(params.pageSize));
  if (params.sort) sp.set('sort', params.sort);
  if (params.category?.trim()) sp.set('category', params.category.trim());

  const url = `${base}/api/v1/packages?${sp.toString()}`;
  return fetchJson<SkillsStoreListResponse>(url);
}

export async function listSkillCategories(
  storeBaseUrl: string,
  locale?: string,
): Promise<MarketplaceCategoryOption[]> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const sp = new URLSearchParams({ type: 'skill' });
  if (locale?.trim()) sp.set('locale', locale.trim());
  const response = await fetchJson<{ items: MarketplaceCategoryOption[] }>(
    `${base}/api/v1/packages/categories?${sp.toString()}`,
  );
  return response.items;
}

export const MAX_APP_STORE_ZIP_BYTES = 5 * 1024 * 1024;

/** Public local-app (`type=app`) catalog exposed by xopc-store. */
export async function listAppPackages(
  storeBaseUrl: string,
  params: SkillsStoreListParams,
  options?: { signal?: AbortSignal },
): Promise<SkillsStoreListResponse> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const sp = new URLSearchParams();
  sp.set('type', 'app');
  if (params.q?.trim()) sp.set('q', params.q.trim());
  if (params.page != null) sp.set('page', String(params.page));
  if (params.pageSize != null) sp.set('pageSize', String(params.pageSize));
  if (params.sort) sp.set('sort', params.sort);
  if (params.category?.trim()) sp.set('category', params.category.trim());
  return fetchJson<SkillsStoreListResponse>(`${base}/api/v1/packages?${sp.toString()}`, {
    signal: options?.signal ?? AbortSignal.timeout(15_000),
  });
}

export interface StoreAppPackageMeta {
  riskTier?: 'local-only' | 'device' | 'capabilities';
  permissions?: string[];
  collections?: string[];
  recommendedMobilePin?: boolean;
}

export interface StoreAppPackageDetail extends MarketplacePackageDetail {
  type: 'app';
  category?: string | null;
  categories?: string[];
  tags?: string[];
  appMeta?: StoreAppPackageMeta;
}

export async function fetchStoreAppPackageDetail(
  storeBaseUrl: string,
  packageName: string,
  signal?: AbortSignal,
): Promise<StoreAppPackageDetail> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const enc = encodeURIComponent(packageName.trim());
  const pkg = await fetchJson<StoreAppPackageDetail>(`${base}/api/v1/packages/${enc}`, {
    signal: signal ?? AbortSignal.timeout(15_000),
  });
  if (pkg.type !== 'app') {
    throw new Error(`Package "${packageName}" has type "${pkg.type}" (expected app).`);
  }
  return pkg;
}

export async function resolveAppZipDownloadUrl(
  storeBaseUrl: string,
  packageName: string,
  version?: string,
): Promise<{
  downloadUrl: string;
  version: string;
  sha256?: string;
  verified: boolean;
  pkg: StoreAppPackageDetail;
}> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const pkg = await fetchStoreAppPackageDetail(base, packageName);
  const verified = pkg.publisher?.verification === 'verified' || pkg.author?.username === 'xopcai';
  if (version?.trim() && version.trim() !== pkg.latestVersion.version) {
    const enc = encodeURIComponent(packageName.trim());
    const v = encodeURIComponent(version.trim());
    const detail = await fetchJson<{
      downloadUrl: string;
      version: string;
      sha256?: string | null;
    }>(`${base}/api/v1/packages/${enc}/versions/${v}`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!detail.downloadUrl) {
      throw new Error('Store app version has no download URL');
    }
    assertDownloadUrlAllowed(detail.downloadUrl, base);
    return {
      downloadUrl: detail.downloadUrl,
      version: detail.version,
      ...(detail.sha256 ? { sha256: detail.sha256 } : {}),
      verified,
      pkg,
    };
  }
  const lv = pkg.latestVersion;
  if (!lv?.downloadUrl) {
    throw new Error('Store app package has no published version');
  }
  assertDownloadUrlAllowed(lv.downloadUrl, base);
  return {
    downloadUrl: lv.downloadUrl,
    version: lv.version,
    ...(lv.sha256 ? { sha256: lv.sha256 } : {}),
    verified,
    pkg,
  };
}

export async function downloadAppStoreZipBuffer(
  storeBaseUrl: string,
  downloadUrl: string,
  expectedSha256?: string,
): Promise<Buffer> {
  const base = normalizeBaseUrl(storeBaseUrl);
  assertDownloadUrlAllowed(downloadUrl, base);
  const res = await fetch(downloadUrl, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
  if (!res.ok) {
    throw new Error(`Failed to download app archive (${res.status})`);
  }
  const len = res.headers.get('content-length');
  if (len) {
    const n = Number(len);
    if (Number.isFinite(n) && n > MAX_APP_STORE_ZIP_BYTES) {
      throw new Error(`App archive exceeds maximum size (${MAX_APP_STORE_ZIP_BYTES} bytes)`);
    }
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_APP_STORE_ZIP_BYTES) {
    throw new Error(`App archive exceeds maximum size (${MAX_APP_STORE_ZIP_BYTES} bytes)`);
  }
  if (expectedSha256 !== undefined) {
    verifyStoreArtifactSha256(buf, expectedSha256);
  }
  return buf;
}

export const MAX_AGENT_STORE_ZIP_BYTES = 2 * 1024 * 1024;

export interface StoreAgentPlaybookSummary {
  name: string;
  title: string;
  summary: string;
}

export interface StoreAgentRoutineSummary {
  id: string;
  name: string;
  scheduleSummary: string;
  defaultEnabled: false;
}

export interface StoreAgentDependencyRef {
  name: string;
  displayName?: string;
  required: boolean;
  reason?: string;
}

export interface StoreAgentDependencies {
  skills?: StoreAgentDependencyRef[];
  plugins?: StoreAgentDependencyRef[];
  apps?: StoreAgentDependencyRef[];
}

export interface StoreAgentPackageMeta {
  role?: string;
  emoji?: string;
  language?: string;
  oneJob?: string;
  antiJobs?: string[];
  playbooks?: StoreAgentPlaybookSummary[];
  routines?: StoreAgentRoutineSummary[];
  dependencies?: StoreAgentDependencies;
  specialties?: string[];
  starterPrompts?: string[];
  onboardingPrompt?: string;
  riskTier: 'prompt-only' | 'tools' | 'automations';
}

export interface StoreAgentPackageDetail extends MarketplacePackageDetail {
  type: 'agent';
  origin?: 'community' | 'xopc_official' | 'catalog';
  category?: string | null;
  categories?: string[];
  tags?: string[];
  agentMeta?: StoreAgentPackageMeta;
}

/** Public agent (`type=agent`) catalog exposed by xopc-store. */
export async function listAgentPackages(
  storeBaseUrl: string,
  params: SkillsStoreListParams,
  options?: { signal?: AbortSignal },
): Promise<SkillsStoreListResponse> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const sp = new URLSearchParams();
  sp.set('type', 'agent');
  if (params.q?.trim()) sp.set('q', params.q.trim());
  if (params.page != null) sp.set('page', String(params.page));
  if (params.pageSize != null) sp.set('pageSize', String(params.pageSize));
  if (params.sort) sp.set('sort', params.sort);
  if (params.category?.trim()) sp.set('category', params.category.trim());
  return fetchJson<SkillsStoreListResponse>(`${base}/api/v1/packages?${sp.toString()}`, {
    signal: options?.signal ?? AbortSignal.timeout(15_000),
  });
}

export async function listAgentCategories(
  storeBaseUrl: string,
  locale?: string,
  options?: { signal?: AbortSignal },
): Promise<MarketplaceCategoryOption[]> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const sp = new URLSearchParams({ type: 'agent' });
  if (locale?.trim()) sp.set('locale', locale.trim());
  const response = await fetchJson<{ items: MarketplaceCategoryOption[] }>(
    `${base}/api/v1/packages/categories?${sp.toString()}`,
    { signal: options?.signal ?? AbortSignal.timeout(15_000) },
  );
  return response.items;
}

export async function fetchStoreAgentPackageDetail(
  storeBaseUrl: string,
  packageName: string,
  signal?: AbortSignal,
): Promise<StoreAgentPackageDetail> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const enc = encodeURIComponent(packageName.trim());
  const pkg = await fetchJson<StoreAgentPackageDetail>(`${base}/api/v1/packages/${enc}`, {
    signal: signal ?? AbortSignal.timeout(15_000),
  });
  if (pkg.type !== 'agent') {
    throw new Error(`Package "${packageName}" has type "${pkg.type}" (expected agent).`);
  }
  return pkg;
}

export async function resolveAgentZipDownloadUrl(
  storeBaseUrl: string,
  packageName: string,
  version?: string,
): Promise<{
  downloadUrl: string;
  version: string;
  sha256?: string;
  verified: boolean;
  pkg: StoreAgentPackageDetail;
}> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const pkg = await fetchStoreAgentPackageDetail(base, packageName);
  const verified =
    pkg.origin === 'xopc_official' ||
    pkg.publisher?.verification === 'verified' ||
    pkg.author?.username === 'xopcai';
  if (version?.trim() && version.trim() !== pkg.latestVersion.version) {
    const enc = encodeURIComponent(packageName.trim());
    const v = encodeURIComponent(version.trim());
    const detail = await fetchJson<{
      downloadUrl: string;
      version: string;
      sha256?: string | null;
    }>(`${base}/api/v1/packages/${enc}/versions/${v}`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!detail.downloadUrl) {
      throw new Error('Store agent version has no download URL');
    }
    assertDownloadUrlAllowed(detail.downloadUrl, base);
    return {
      downloadUrl: detail.downloadUrl,
      version: detail.version,
      ...(detail.sha256 ? { sha256: detail.sha256 } : {}),
      verified,
      pkg,
    };
  }
  const lv = pkg.latestVersion;
  if (!lv?.downloadUrl) {
    throw new Error('Store agent package has no published version');
  }
  assertDownloadUrlAllowed(lv.downloadUrl, base);
  return {
    downloadUrl: lv.downloadUrl,
    version: lv.version,
    ...(lv.sha256 ? { sha256: lv.sha256 } : {}),
    verified,
    pkg,
  };
}

export async function downloadAgentStoreZipBuffer(
  storeBaseUrl: string,
  downloadUrl: string,
  expectedSha256?: string,
): Promise<Buffer> {
  const base = normalizeBaseUrl(storeBaseUrl);
  assertDownloadUrlAllowed(downloadUrl, base);
  const res = await fetch(downloadUrl, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
  if (!res.ok) {
    throw new Error(`Failed to download agent archive (${res.status})`);
  }
  const len = res.headers.get('content-length');
  if (len) {
    const n = Number(len);
    if (Number.isFinite(n) && n > MAX_AGENT_STORE_ZIP_BYTES) {
      throw new Error(`Agent archive exceeds maximum size (${MAX_AGENT_STORE_ZIP_BYTES} bytes)`);
    }
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_AGENT_STORE_ZIP_BYTES) {
    throw new Error(`Agent archive exceeds maximum size (${MAX_AGENT_STORE_ZIP_BYTES} bytes)`);
  }
  if (expectedSha256 !== undefined) {
    verifyStoreArtifactSha256(buf, expectedSha256);
  }
  return buf;
}

const recommendedConnections = z.object({ items: z.array(z.object({
  name: z.string().regex(/^[a-z0-9.-]+$/),
  type: z.enum(['connector', 'plugin']),
  displayName: z.string(),
  description: z.string(),
  iconUrl: z.string().optional(),
})) });

export async function listRecommendedStoreConnections(config: Config, locale: string) {
  const base = resolveSkillsStoreBaseUrl(config);
  const query = new URLSearchParams({ locale: locale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en' });
  return recommendedConnections.parse(await fetchJson<unknown>(`${base}/api/v1/packages/recommended-connections?${query}`, {
    signal: AbortSignal.timeout(8000),
  }));
}

/** Public integration catalog exposed by xopc-store. */
export function listConnectorPackages(storeBaseUrl: string, params: SkillsStoreListParams) {
  return listIntegrationPackages(storeBaseUrl, params);
}

export async function listIntegrationPackages(
  storeBaseUrl: string,
  params: SkillsStoreListParams,
  options?: { type?: 'connector' | 'plugin'; signal?: AbortSignal },
): Promise<SkillsStoreListResponse> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const sp = new URLSearchParams();
  sp.set('type', options?.type ?? 'connector');
  if (params.q?.trim()) sp.set('q', params.q.trim());
  if (params.page != null) sp.set('page', String(params.page));
  if (params.pageSize != null) sp.set('pageSize', String(params.pageSize));
  if (params.sort) sp.set('sort', params.sort);
  if (params.category?.trim()) sp.set('category', params.category.trim());
  if (params.benefit?.trim()) sp.set('benefit', params.benefit.trim());
  return fetchJson<SkillsStoreListResponse>(`${base}/api/v1/packages?${sp.toString()}`, { signal: options?.signal });
}

/** GET /api/v1/packages/:name — published skill package (public). */
export interface MarketplacePackageDetail {
  id: string;
  name: string;
  type: string;
  description: string;
  branding?: { iconUrl: string; iconSha256: string };
  localizations?: Partial<Record<'en' | 'zh-CN', { displayName: string; description?: string }>>;
  readme: string | null;
  downloads: number;
  author: { username: string; avatarUrl: string | null };
  publisher?: { verification: 'community' | 'verified'; sourceRepository: string | null };
  latestVersion: {
    version: string;
    changelog: string | null;
    publishedAt: string;
    downloadUrl?: string;
    sha256?: string | null;
    sourceCommit?: string | null;
    artifactFormat?: string;
    riskTier?: 'content' | 'network' | 'local-exec';
    componentIndex?: { skills: string[]; mcpServers: Array<{ name: string; transport: string }> };
  };
}

export interface StoreConnectorPackageDetail {
  id: string;
  name: string;
  type: 'connector';
  description: string;
  branding?: { iconUrl: string; iconSha256: string };
  latestVersion: {
    version: string;
    manifest: unknown;
    downloadUrl: string;
    sha256: string | null;
  };
}

export async function fetchStoreConnectorPackageDetail(
  storeBaseUrl: string,
  packageName: string,
  version?: string,
): Promise<StoreConnectorPackageDetail> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const enc = encodeURIComponent(packageName.trim());
  const pkg = await fetchJson<StoreConnectorPackageDetail>(`${base}/api/v1/packages/${enc}`);
  if (pkg.type !== 'connector') {
    throw new Error(`Package "${packageName}" has type "${pkg.type}" (expected connector).`);
  }
  if (!version?.trim() || version.trim() === pkg.latestVersion.version) {
    assertDownloadUrlAllowed(pkg.latestVersion.downloadUrl, base);
    return pkg;
  }
  const resolvedVersion = encodeURIComponent(version.trim());
  const detail = await fetchJson<{
    version: string;
    manifest: unknown;
    downloadUrl: string;
    sha256: string | null;
  }>(`${base}/api/v1/packages/${enc}/versions/${resolvedVersion}`);
  assertDownloadUrlAllowed(detail.downloadUrl, base);
  return { ...pkg, latestVersion: detail };
}

export async function fetchMarketplacePackageDetail(
  storeBaseUrl: string,
  packageName: string,
  signal?: AbortSignal,
): Promise<MarketplacePackageDetail> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const enc = encodeURIComponent(packageName.trim());
  return fetchJson<MarketplacePackageDetail>(`${base}/api/v1/packages/${enc}`, { signal });
}

export async function resolveSkillZipDownloadUrl(
  storeBaseUrl: string,
  packageName: string,
  version?: string,
): Promise<{ downloadUrl: string; version: string; sha256?: string }> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const enc = encodeURIComponent(packageName);
  if (version?.trim()) {
    const v = encodeURIComponent(version.trim());
    const detail = await fetchJson<{
      downloadUrl: string;
      version: string;
      sha256?: string | null;
    }>(`${base}/api/v1/packages/${enc}/versions/${v}`);
    if (!detail.downloadUrl) {
      throw new Error('Store version has no download URL');
    }
    assertDownloadUrlAllowed(detail.downloadUrl, base);
    return {
      downloadUrl: detail.downloadUrl,
      version: detail.version,
      ...(detail.sha256 ? { sha256: detail.sha256 } : {}),
    };
  }

  const pkg = await fetchJson<{
    name: string;
    latestVersion: { downloadUrl: string; version: string; sha256?: string | null };
  }>(`${base}/api/v1/packages/${enc}`);
  if (!pkg.latestVersion?.downloadUrl) {
    throw new Error('Package has no published version');
  }
  assertDownloadUrlAllowed(pkg.latestVersion.downloadUrl, base);
  return {
    downloadUrl: pkg.latestVersion.downloadUrl,
    version: pkg.latestVersion.version,
    ...(pkg.latestVersion.sha256 ? { sha256: pkg.latestVersion.sha256 } : {}),
  };
}

/** Verify Store-provided immutable artifact digest before any local installation. */
export function verifyStoreArtifactSha256(buffer: Buffer, expected: string | null | undefined): void {
  if (!expected || !/^[a-f0-9]{64}$/i.test(expected)) {
    throw new Error('Store version is missing a valid SHA-256 checksum');
  }
  const actual = createHash('sha256').update(buffer).digest('hex');
  if (actual !== expected.toLowerCase()) {
    throw new Error('Store artifact checksum verification failed');
  }
}

export async function downloadSkillZipBuffer(
  storeBaseUrl: string,
  downloadUrl: string,
  expectedSha256?: string,
): Promise<Buffer> {
  const base = normalizeBaseUrl(storeBaseUrl);
  assertDownloadUrlAllowed(downloadUrl, base);

  const res = await fetch(downloadUrl, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Failed to download skill archive (${res.status})`);
  }
  const len = res.headers.get('content-length');
  if (len) {
    const n = Number(len);
    if (Number.isFinite(n) && n > MAX_SKILL_ZIP_BYTES) {
      throw new Error(`Zip exceeds maximum size (${MAX_SKILL_ZIP_BYTES} bytes)`);
    }
  }
  const ab = await res.arrayBuffer();
  const buf = Buffer.from(ab);
  if (buf.length > MAX_SKILL_ZIP_BYTES) {
    throw new Error(`Zip exceeds maximum size (${MAX_SKILL_ZIP_BYTES} bytes)`);
  }
  if (expectedSha256 !== undefined) verifyStoreArtifactSha256(buf, expectedSha256);
  return buf;
}

/** GET /api/v1/packages/:name — subset used for extension installs. */
export interface StorePublishedPackageHead {
  name: string;
  type: string;
  latestVersion: {
    version: string;
    downloadUrl: string;
    checksum?: string;
    integrity?: string;
    sha256?: string;
    sourceCommit?: string | null;
    artifactFormat?: string;
    riskTier?: 'content' | 'network' | 'local-exec';
  };
}

export type ResolvedExtensionStoreArtifact = {
  downloadUrl: string;
  version: string;
  integrity?: string;
  sha256?: string;
  sourceCommit?: string;
  artifactFormat?: string;
  riskTier?: 'content' | 'network' | 'local-exec';
};

export async function resolveExtensionZipDownloadUrl(
  storeBaseUrl: string,
  packageName: string,
  version?: string,
): Promise<ResolvedExtensionStoreArtifact> {
  const base = normalizeBaseUrl(storeBaseUrl);
  const enc = encodeURIComponent(packageName.trim());
  const meta = await fetchJson<StorePublishedPackageHead>(`${base}/api/v1/packages/${enc}`);
  if (meta.type !== 'extension' && meta.type !== 'plugin') {
    throw new Error(
      `Package "${packageName}" has type "${meta.type}" (expected plugin or extension). ` +
        'Use `xopc skills install` for skills.',
    );
  }
  if (version?.trim()) {
    const v = encodeURIComponent(version.trim());
    const detail = await fetchJson<{
      downloadUrl: string;
      version: string;
      checksum?: string;
      integrity?: string;
      sha256?: string;
      sourceCommit?: string | null;
      artifactFormat?: string;
      riskTier?: 'content' | 'network' | 'local-exec';
    }>(`${base}/api/v1/packages/${enc}/versions/${v}`);
    if (!detail.downloadUrl) {
      throw new Error('Store version has no download URL');
    }
    assertDownloadUrlAllowed(detail.downloadUrl, base);
    return {
      downloadUrl: detail.downloadUrl,
      version: detail.version,
      integrity: detail.integrity ?? detail.checksum ?? detail.sha256,
      ...(detail.sha256 ? { sha256: detail.sha256 } : {}),
      ...(detail.sourceCommit ? { sourceCommit: detail.sourceCommit } : {}),
      ...(detail.artifactFormat ? { artifactFormat: detail.artifactFormat } : {}),
      ...(detail.riskTier ? { riskTier: detail.riskTier } : {}),
    };
  }
  const lv = meta.latestVersion;
  if (!lv?.downloadUrl) {
    throw new Error('Package has no published version');
  }
  assertDownloadUrlAllowed(lv.downloadUrl, base);
  return {
    downloadUrl: lv.downloadUrl,
    version: lv.version,
    integrity: lv.integrity ?? lv.checksum ?? lv.sha256,
    ...(lv.sha256 ? { sha256: lv.sha256 } : {}),
    ...(lv.sourceCommit ? { sourceCommit: lv.sourceCommit } : {}),
    ...(lv.artifactFormat ? { artifactFormat: lv.artifactFormat } : {}),
    ...(lv.riskTier ? { riskTier: lv.riskTier } : {}),
  };
}

export async function downloadExtensionStoreZipBuffer(
  storeBaseUrl: string,
  downloadUrl: string,
): Promise<Buffer> {
  const base = normalizeBaseUrl(storeBaseUrl);
  assertDownloadUrlAllowed(downloadUrl, base);
  const res = await fetch(downloadUrl, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Failed to download extension archive (${res.status})`);
  }
  const len = res.headers.get('content-length');
  if (len) {
    const n = Number(len);
    if (Number.isFinite(n) && n > MAX_EXTENSION_STORE_ZIP_BYTES) {
      throw new Error(`Zip exceeds maximum size (${MAX_EXTENSION_STORE_ZIP_BYTES} bytes)`);
    }
  }
  const ab = await res.arrayBuffer();
  const buf = Buffer.from(ab);
  if (buf.length > MAX_EXTENSION_STORE_ZIP_BYTES) {
    throw new Error(`Zip exceeds maximum size (${MAX_EXTENSION_STORE_ZIP_BYTES} bytes)`);
  }
  return buf;
}

export async function downloadConnectorStoreZipBuffer(
  storeBaseUrl: string,
  downloadUrl: string,
): Promise<Buffer> {
  const base = normalizeBaseUrl(storeBaseUrl);
  assertDownloadUrlAllowed(downloadUrl, base);
  const res = await fetch(downloadUrl, {
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`Failed to download connector archive (${res.status})`);
  }
  const maxBytes = 1024 * 1024;
  const len = res.headers.get('content-length');
  if (len && Number(len) > maxBytes) {
    throw new Error(`Connector archive exceeds maximum size (${maxBytes} bytes)`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) {
    throw new Error(`Connector archive exceeds maximum size (${maxBytes} bytes)`);
  }
  return buf;
}

export function skillIdForMarketplaceInstall(packageName: string): string | undefined {
  const trimmed = packageName.trim();
  if (!trimmed) return undefined;
  return isValidSkillId(trimmed) ? trimmed : undefined;
}

/**
 * Unified marketplace list response (adapter fills `provider`).
 */
export interface UnifiedMarketplaceListResponse {
  items: MarketplacePackageListItem[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  provider: string;
}

/**
 * Unified marketplace package detail response.
 */
export interface UnifiedMarketplacePackageDetail extends MarketplacePackageDetail {
  provider: string;
  /** Gateway-normalized structured meta + body rendered by the console. */
  skillDocPreview: SkillMarkdownPreviewPayload;
  /** SkillHub-specific fields */
  skillHubInfo?: {
    category: string;
    installs: number;
    stars: number;
    securityReports?: {
      keen?: { status: string; statusText: string; reportUrl?: string };
      sanbu?: { status: string; statusText: string; reportUrl?: string };
    };
  };
}
