import { searchHttpError } from '../errors.js';
import type { SearchOptions, SearchProvider, SearchResult } from '../types.js';

export class TavilyProvider implements SearchProvider {
  readonly name = 'tavily';

  constructor(private readonly apiKey: string) {}

  isAvailable(): boolean {
    return this.apiKey.length > 0;
  }

  async search(query: string, count: number, signal?: AbortSignal, options?: SearchOptions): Promise<SearchResult[]> {
    if (!this.isAvailable()) {
      throw new Error('Tavily API key not configured');
    }
    const payload: Record<string, unknown> = {
      api_key: this.apiKey,
      query,
      max_results: count,
      search_depth: options?.depth ?? 'basic',
    };
    if (options?.topic === 'news' || options?.topic === 'finance') {
      payload.topic = options.topic;
    }
    if (options?.timeRange) {
      payload.time_range = options.timeRange;
    }
    if (options?.includeDomains?.length) {
      payload.include_domains = options.includeDomains;
    }
    if (options?.excludeDomains?.length) {
      payload.exclude_domains = options.excludeDomains;
    }

    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal,
    });
    if (!response.ok) {
      throw searchHttpError(response);
    }
    const data = (await response.json()) as {
      results?: Array<{
        title?: string;
        url?: string;
        content?: string;
        published_date?: string;
        score?: number;
      }>;
    };
    const raw = data.results ?? [];
    return raw.map((r) => ({
      title: r.title ?? '',
      url: r.url ?? '',
      description: truncateDesc(r.content),
      source: this.name,
      ...(typeof r.published_date === 'string' && r.published_date.trim() ? { publishedAt: r.published_date.trim() } : {}),
      ...(typeof r.score === 'number' && Number.isFinite(r.score) ? { score: r.score } : {}),
    }));
  }
}

function truncateDesc(s: string | undefined): string {
  if (!s) return '';
  if (s.length <= 1200) return s;
  return `${s.slice(0, 1200)}…`;
}
