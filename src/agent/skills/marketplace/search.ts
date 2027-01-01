import type { Config } from '../../../config/schema.js';

import { listMarketplacePackages } from '../skills-marketplace.js';

export const SKILL_MARKETPLACE_SEARCH_SOURCES = ['store'] as const;

export type SkillsMarketplaceSearchSource = (typeof SKILL_MARKETPLACE_SEARCH_SOURCES)[number];

export interface SkillsMarketplaceSearchResult {
  id: string;
  provider: 'store';
  source: SkillsMarketplaceSearchSource;
  name: string;
  description: string;
  category?: string;
  iconUrl?: string;
  author: string;
  downloads: number;
  stars: number;
  updatedAt: string | null;
  canonicalUrl: string | null;
  install: {
    kind: 'store';
    reference: string;
    version?: string;
    sourceUrl: string | null;
  };
  security: {
    status: 'pass' | 'warn' | 'fail' | 'unknown';
    scanners: Array<{
      name: string;
      status: 'pass' | 'warn' | 'fail' | 'unknown';
      checkedAt: string | null;
      url: string | null;
    }>;
  };
  valueScore: number;
}

export interface SkillMarketplaceSourceStatus {
  source: SkillsMarketplaceSearchSource;
  ok: boolean;
  count: number;
  error?: string;
}

function boundedNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function normalizeDate(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())
      ? Number(value)
      : null;
  const timestamp = numeric !== null && Number.isFinite(numeric)
    ? Math.abs(numeric) < 1_000_000_000_000 ? numeric * 1000 : numeric
    : value;
  const date = new Date(timestamp as string | number);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function relevanceScore(query: string, result: Pick<SkillsMarketplaceSearchResult, 'name' | 'description'>): number {
  const terms = query.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length > 1);
  if (terms.length === 0) return 0;
  const name = result.name.toLowerCase();
  const description = result.description.toLowerCase();
  const matched = terms.reduce((score, term) => {
    if (name === term) return score + 3;
    if (name.includes(term)) return score + 2;
    if (description.includes(term)) return score + 1;
    return score;
  }, 0);
  return Math.min(35, Math.round((matched / (terms.length * 3)) * 35));
}

function valueScore(query: string, result: SkillsMarketplaceSearchResult): number {
  const relevance = relevanceScore(query, result);
  const adoption = Math.min(30, Math.log10(result.downloads + 1) * 7);
  const endorsement = Math.min(15, Math.log10(result.stars + 1) * 6);
  const updatedMs = result.updatedAt ? Date.parse(result.updatedAt) : 0;
  const ageDays = updatedMs > 0 ? (Date.now() - updatedMs) / 86_400_000 : Number.POSITIVE_INFINITY;
  const freshness = ageDays <= 90 ? 15 : ageDays <= 365 ? 10 : ageDays <= 730 ? 5 : 0;
  const provenance = result.canonicalUrl && result.install.reference ? 5 : 0;
  const security = result.security.status === 'pass'
    ? 5
    : result.security.status === 'warn'
      ? -20
      : result.security.status === 'fail'
        ? -100
        : 0;
  return Math.round((relevance + adoption + endorsement + freshness + provenance + security) * 10) / 10;
}

function fromStorePackage(
  item: Awaited<ReturnType<typeof listMarketplacePackages>>['items'][number],
  locale?: 'zh-CN' | 'en',
): SkillsMarketplaceSearchResult {
  const labels = locale ? item.localizations?.[locale] : undefined;
  const category = item.category?.trim() || item.categories?.find((entry) => entry.trim())?.trim();
  const sourceRepo = item.publisher?.sourceRepository ?? null;
  const securityStatus = item.origin === 'xopc_official' || item.publisher?.verification === 'verified'
    ? 'pass' as const
    : 'unknown' as const;
  return {
    id: item.id,
    provider: 'store',
    source: 'store',
    name: labels?.displayName?.trim() || item.name,
    description: labels?.description?.trim() || item.description,
    ...(category ? { category } : {}),
    ...(item.branding?.iconUrl ? { iconUrl: item.branding.iconUrl } : {}),
    author: item.author.username,
    downloads: boundedNumber(item.downloads),
    stars: boundedNumber(item.stars),
    updatedAt: normalizeDate(item.updatedAt),
    canonicalUrl: sourceRepo,
    install: {
      kind: 'store',
      reference: item.name,
      ...(typeof item.latestVersion === 'string' && item.latestVersion.trim()
        ? { version: item.latestVersion.trim() } : {}),
      sourceUrl: sourceRepo,
    },
    security: { status: securityStatus, scanners: [] },
    valueScore: 0,
  };
}

function dedupeAndRank(query: string, rows: SkillsMarketplaceSearchResult[]): SkillsMarketplaceSearchResult[] {
  const unique = new Map<string, SkillsMarketplaceSearchResult>();
  for (const row of rows) {
    const key = `store:${row.install.reference || row.id}`.toLowerCase();
    const scored = { ...row, valueScore: valueScore(query, row) };
    const current = unique.get(key);
    if (!current || scored.valueScore > current.valueScore) unique.set(key, scored);
  }
  return [...unique.values()].sort((a, b) =>
    b.valueScore - a.valueScore
    || b.downloads - a.downloads
    || a.name.localeCompare(b.name),
  );
}

export async function searchSkillMarketplaces(params: {
  config: Config;
  query: string;
  limit?: number;
  category?: string;
  page?: number;
  locale?: 'zh-CN' | 'en';
}): Promise<{ results: SkillsMarketplaceSearchResult[]; sources: SkillMarketplaceSourceStatus[]; totalPages?: number }> {
  const fetchLimit = Math.min(100, Math.max(params.limit ?? 10, 20));
  let totalPages: number | undefined;
  const rows: SkillsMarketplaceSearchResult[] = [];
  const statuses: SkillMarketplaceSourceStatus[] = [];

  try {
    const response = await listMarketplacePackages(params.config, {
      q: params.query,
      page: params.page ?? 1,
      ...(params.category ? { category: params.category } : {}),
      pageSize: fetchLimit,
      sort: 'downloads',
    });
    totalPages = response.meta?.totalPages;
    for (const item of response.items) rows.push(fromStorePackage(item, params.locale));
    statuses.push({ source: 'store', ok: true, count: response.items.length });
  } catch (error) {
    statuses.push({ source: 'store', ok: false, count: 0, error: String(error) });
  }

  const limit = Math.max(1, Math.min(params.limit ?? 10, 50));
  return {
    results: dedupeAndRank(params.query, rows).slice(0, limit),
    sources: statuses,
    ...(params.page !== undefined ? { totalPages } : {}),
  };
}
