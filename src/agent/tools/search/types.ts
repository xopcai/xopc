import type { SearchFailureInfo } from './errors.js';

export type SearchTimeRange = 'day' | 'week' | 'month' | 'year';
export type SearchTopic = 'general' | 'news' | 'academic' | 'finance';
export type SearchDepth = 'basic' | 'advanced';

export interface SearchOptions {
  timeRange?: SearchTimeRange;
  topic?: SearchTopic;
  depth?: SearchDepth;
  includeDomains?: string[];
  excludeDomains?: string[];
}

export interface SearchResult {
  title: string;
  url: string;
  description: string;
  /** Source provider id for transparency */
  source?: string;
  /** Optional ISO or human publication timestamp reported by provider */
  publishedAt?: string;
  /** Optional provider relevance score */
  score?: number;
}

export interface SearchProvider {
  name: string;
  isAvailable(): boolean;
  cacheIdentity?(): string;
  search(query: string, count: number, signal?: AbortSignal, options?: SearchOptions): Promise<SearchResult[]>;
  searchWithMetadata?(query: string, count: number, signal?: AbortSignal, options?: SearchOptions): Promise<SearchExecution>;
  /** Optional host-implemented batch transport; ids must be echoed for partial results. */
  searchBatch?(requests: SearchRequest[], signal?: AbortSignal): Promise<SearchBatchItem[]>;
}

export interface ResolvedSearchProviderEntry {
  type: 'brave' | 'tavily' | 'bing' | 'searxng' | 'deepseek';
  apiKey?: string;
  url?: string;
  disabled?: boolean;
}

/** Normalized input for SearchProviderRegistry (after resolveConfigValue on keys) */
export interface ResolvedWebSearchConfig {
  region: 'cn' | 'global';
  maxResults: number;
  providers: ResolvedSearchProviderEntry[];
}

export interface SearchRequest { id: string; query: string; count: number; options?: SearchOptions }
export interface SearchBatchItem {
  id: string;
  results?: SearchResult[];
  error?: SearchFailureInfo;
  metadata?: SearchMetadata;
}
export interface SearchAttempt {
  provider: string;
  upstream?: string;
  outcome: 'success' | 'empty' | 'error' | 'skipped';
  reason?: string;
}
export interface SearchMetadata {
  upstream?: string;
  attemptCount?: number;
  attempts?: SearchAttempt[];
}
export interface SearchExecution {
  results: SearchResult[];
  metadata?: SearchMetadata;
}
export interface SearchResponse {
  results: SearchResult[];
  provider: string;
  cached?: boolean;
  capturedAt?: number;
  metadata?: SearchMetadata;
}
export interface SearchBatchResponse extends SearchRequest {
  response?: SearchResponse;
  error?: SearchFailureInfo;
  fallback?: 'individual';
}

/** Synthesize `site:` / `-site:` query clauses for providers without native domain filters. */
export function applyDomainClausesToQuery(query: string, options?: SearchOptions): string {
  const parts = [query.trim()];
  const include = (options?.includeDomains ?? []).map((d) => d.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')).filter(Boolean);
  const exclude = (options?.excludeDomains ?? []).map((d) => d.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')).filter(Boolean);
  if (include.length === 1) {
    parts.push(`site:${include[0]}`);
  } else if (include.length > 1) {
    parts.push(`(${include.map((d) => `site:${d}`).join(' OR ')})`);
  }
  for (const domain of exclude) {
    parts.push(`-site:${domain}`);
  }
  return parts.join(' ').trim();
}
