import { searchHttpError } from '../errors.js';
import { applyDomainClausesToQuery, type SearchOptions, type SearchProvider, type SearchResult } from '../types.js';

const BRAVE_FRESHNESS: Record<NonNullable<SearchOptions['timeRange']>, string> = {
  day: 'pd',
  week: 'pw',
  month: 'pm',
  year: 'py',
};

export class BraveProvider implements SearchProvider {
  readonly name = 'brave';

  constructor(private readonly apiKey: string) {}

  isAvailable(): boolean {
    return this.apiKey.length > 0;
  }

  async search(query: string, count: number, signal?: AbortSignal, options?: SearchOptions): Promise<SearchResult[]> {
    if (!this.isAvailable()) {
      throw new Error('Brave Search API key not configured');
    }
    const effectiveQuery = applyDomainClausesToQuery(query, options);
    const params = new URLSearchParams({
      q: effectiveQuery,
      count: String(count),
    });
    if (options?.timeRange) {
      params.set('freshness', BRAVE_FRESHNESS[options.timeRange]);
    }
    const url = `https://api.search.brave.com/res/v1/web/search?${params.toString()}`;
    const response = await fetch(url, {
      headers: {
        'X-Subscription-Token': this.apiKey,
        Accept: 'application/json',
      },
      signal,
    });
    if (!response.ok) {
      throw searchHttpError(response);
    }
    const data = (await response.json()) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string; page_age?: string }> };
    };
    const raw = data.web?.results ?? [];
    return raw.map((r) => ({
      title: r.title ?? '',
      url: r.url ?? '',
      description: truncateDesc(r.description),
      source: this.name,
      ...(typeof r.page_age === 'string' && r.page_age.trim() ? { publishedAt: r.page_age.trim() } : {}),
    }));
  }
}

function truncateDesc(s: string | undefined): string {
  if (!s) return '';
  if (s.length <= 1000) return s;
  return `${s.slice(0, 1000)}…`;
}
